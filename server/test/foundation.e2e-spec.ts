import { type NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { createTestApp } from './support/create-test-app';

describe('Foundation (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('health', () => {
    it('GET /api/v1/health/live returns ok with a request id', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/health/live').expect(200);
      expect(res.body).toEqual({ status: 'ok' });
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('GET /api/v1/health/ready reports database and redis up', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(200);
      expect(res.body.status).toBe('ok');
      expect(res.body.info).toEqual({ database: { status: 'up' }, redis: { status: 'up' } });
    });
  });

  describe('HTTP pipeline', () => {
    it('returns the error envelope for unknown routes', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/does-not-exist').expect(404);
      expect(res.body.error).toMatchObject({ code: 'NOT_FOUND' });
      expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
    });

    it('echoes a well-formed incoming X-Request-Id and replaces a malformed one', async () => {
      const ok = await request(app.getHttpServer())
        .get('/api/v1/health/live')
        .set('X-Request-Id', 'gateway-abc-12345');
      expect(ok.headers['x-request-id']).toBe('gateway-abc-12345');

      const bad = await request(app.getHttpServer())
        .get('/api/v1/health/live')
        .set('X-Request-Id', 'bad id with spaces<script>');
      expect(bad.headers['x-request-id']).not.toContain('script');
    });

    it('rejects malformed JSON with a clean 400', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/health/live')
        .set('Content-Type', 'application/json')
        .send('{"broken": ')
        .expect(400);
      expect(res.body.error).toMatchObject({ code: 'BAD_REQUEST', message: 'Malformed JSON body' });
    });

    it('rejects bodies over the size limit with 413', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/health/live')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ blob: 'x'.repeat(1_100_000) }))
        .expect(413);
      expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    });

    it('sets security headers and hides the framework', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/health/live');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('allows CORS only for configured origins', async () => {
      const allowed = await request(app.getHttpServer())
        .get('/api/v1/health/live')
        .set('Origin', 'http://localhost:3001');
      expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3001');

      const denied = await request(app.getHttpServer())
        .get('/api/v1/health/live')
        .set('Origin', 'https://evil.example');
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('serves the OpenAPI document', async () => {
      const res = await request(app.getHttpServer()).get('/docs-json').expect(200);
      expect(res.body.openapi).toMatch(/^3\./);
      expect(Object.keys(res.body.paths)).toEqual(
        expect.arrayContaining(['/api/v1/health/live', '/api/v1/health/ready']),
      );
    });
  });

  describe('database constraints', () => {
    async function createState(code: string) {
      return prisma.state.create({
        data: {
          code,
          name: { en: `Test state ${code}`, gu: `રાજ્ય ${code}` },
          country: { connect: { code: 'IN' } },
        },
      });
    }

    it('makes audit_logs append-only', async () => {
      const entry = await prisma.auditLog.create({ data: { action: 'TEST', entityType: 'Test' } });
      await expect(
        prisma.auditLog.update({ where: { id: entry.id }, data: { action: 'TAMPERED' } }),
      ).rejects.toThrow(/append-only/);
      await expect(prisma.auditLog.delete({ where: { id: entry.id } })).rejects.toThrow(/append-only/);
      await expect(prisma.$executeRawUnsafe('TRUNCATE audit_logs')).rejects.toThrow(/append-only/);
    });

    it('requires role assignments to match their scope level', async () => {
      const state = await createState('T1');
      const user = await prisma.user.create({ data: { phone: '+919000000001' } });
      const admin = await prisma.user.create({ data: { phone: '+919000000002' } });
      const scopeKey = `STATE:${state.id}`;

      await expect(
        prisma.roleAssignment.create({
          data: {
            userId: user.id,
            role: 'STATE_ADMIN',
            scopeLevel: 'STATE',
            scopeKey,
            grantedById: admin.id,
          },
        }),
      ).rejects.toThrow(/role_assignments_scope_check/);

      await expect(
        prisma.roleAssignment.create({
          data: { userId: user.id, role: 'STATE_ADMIN', scopeLevel: 'STATE', stateId: state.id, scopeKey },
        }),
      ).rejects.toThrow(/granted by an administrator/);

      await expect(
        prisma.roleAssignment.create({
          data: {
            userId: user.id,
            role: 'STATE_ADMIN',
            scopeLevel: 'STATE',
            stateId: state.id,
            scopeKey,
            grantedById: admin.id,
          },
        }),
      ).resolves.toMatchObject({ role: 'STATE_ADMIN' });
    });

    it('validates the Indian financial-year format', async () => {
      const state = await createState('T2');
      const district = await prisma.district.create({ data: { stateId: state.id, name: { en: 'D' } } });
      const taluka = await prisma.taluka.create({
        data: { stateId: state.id, districtId: district.id, name: { en: 'T' } },
      });
      const gp = await prisma.gramPanchayat.create({
        data: {
          stateId: state.id,
          districtId: district.id,
          talukaId: taluka.id,
          name: { en: 'GP', gu: 'ગ્રામ પંચાયત' },
          slug: 'test-gp',
        },
      });

      for (const bad of ['2026-28', '2026', '26-27']) {
        await expect(
          prisma.budget.create({ data: { gramPanchayatId: gp.id, financialYear: bad } }),
        ).rejects.toThrow(/budgets_fy_check/);
      }
      await expect(
        prisma.budget.create({ data: { gramPanchayatId: gp.id, financialYear: '2099-00' } }),
      ).resolves.toBeDefined();
      await expect(
        prisma.budget.create({ data: { gramPanchayatId: gp.id, financialYear: '2026-27' } }),
      ).resolves.toBeDefined();
    });

    it('stores and returns Gujarati text unchanged', async () => {
      const state = await prisma.state.create({
        data: { code: 'T5', name: { en: 'Gujarat', gu: 'ગુજરાત' }, country: { connect: { code: 'IN' } } },
      });
      const found = await prisma.state.findUniqueOrThrow({ where: { id: state.id } });
      expect(found.name).toEqual({ en: 'Gujarat', gu: 'ગુજરાત' });
      const rows = await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM states WHERE name ->> 'gu' = ${'ગુજરાત'}`;
      expect(rows.map((r) => r.id)).toContain(state.id);
    });

    it('generates time-ordered UUID v7 primary keys', async () => {
      const a = await createState('T3');
      const b = await createState('T4');
      expect(a.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
      expect(a.id < b.id).toBe(true);
    });
  });
});
