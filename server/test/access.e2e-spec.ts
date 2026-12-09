import { type NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { createTestApp } from './support/create-test-app';
import {
  auth,
  createGeography,
  type Geography,
  makeSuperAdmin,
  useStaffSession,
  signIn,
  type SignedIn,
} from './support/identity';

describe('Access control (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let geo: Geography;
  let superAdmin: SignedIn;
  let stateAdmin: SignedIn;
  let panchayatAdmin: SignedIn;
  let talati: SignedIn;
  let sarpanch: SignedIn;
  let citizen: SignedIn;
  let talatiAssignmentId: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    geo = await createGeography(app);
    [superAdmin, stateAdmin, panchayatAdmin, talati, sarpanch, citizen] = await Promise.all(
      Array.from({ length: 6 }, () => signIn(app)),
    );
    await makeSuperAdmin(app, superAdmin.userId);
    // Administration accepts only sessions from the official sign-in; each appointee below switches to
    // one (useStaffSession) once appointed, as they would by signing in to the administration website.
    await useStaffSession(app, superAdmin);
  });

  afterAll(async () => {
    await app.close();
  });

  const assign = (who: SignedIn, body: object) =>
    request(server).post('/api/v1/admin/role-assignments').set(auth(who)).send(body);
  const access = async (who: SignedIn) =>
    (await request(server).get('/api/v1/me/access').set(auth(who)).expect(200)).body.data as {
      roles: { role: string }[];
      permissions: Record<string, { level: string; id: string | null }[]>;
    };

  describe('role assignment', () => {
    it('SUPER_ADMIN appoints a STATE_ADMIN (recorded in the audit log with the administrator)', async () => {
      const res = await assign(superAdmin, {
        userId: stateAdmin.userId,
        role: 'STATE_ADMIN',
        scopeLevel: 'STATE',
        scopeId: geo.stateId,
      }).expect(201);
      await useStaffSession(app, stateAdmin);
      expect(res.body.data).toMatchObject({
        role: 'STATE_ADMIN',
        scopeKey: `STATE:${geo.stateId}`,
        grantedById: superAdmin.userId,
      });

      const audit = await prisma.auditLog.findFirst({
        where: { action: 'role_assignments.insert', entityId: res.body.data.id },
      });
      expect(audit?.actorId).toBe(superAdmin.userId);
    });

    it('STATE_ADMIN appoints a PANCHAYAT_ADMIN inside the state', async () => {
      await assign(stateAdmin, {
        userId: panchayatAdmin.userId,
        role: 'PANCHAYAT_ADMIN',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
      await useStaffSession(app, panchayatAdmin);
    });

    it('STATE_ADMIN cannot appoint a peer or act in another state', async () => {
      const peer = await assign(stateAdmin, {
        userId: citizen.userId,
        role: 'STATE_ADMIN',
        scopeLevel: 'STATE',
        scopeId: geo.stateId,
      }).expect(403);
      expect(peer.body.error.code).toBe('ROLE_NOT_ASSIGNABLE');
      const elsewhere = await assign(stateAdmin, {
        userId: citizen.userId,
        role: 'PANCHAYAT_ADMIN',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.otherStateGpId,
      }).expect(403);
      expect(elsewhere.body.error.code).toBe('OUT_OF_SCOPE');
    });

    it('PANCHAYAT_ADMIN appoints officials of their own Panchayat only, and no other PANCHAYAT_ADMIN', async () => {
      const t = await assign(panchayatAdmin, {
        userId: talati.userId,
        role: 'TALATI',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
      talatiAssignmentId = t.body.data.id;
      await assign(panchayatAdmin, {
        userId: sarpanch.userId,
        role: 'SARPANCH',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
      for (const official of [talati, sarpanch]) await useStaffSession(app, official);

      const admin = await assign(panchayatAdmin, {
        userId: citizen.userId,
        role: 'PANCHAYAT_ADMIN',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(403);
      expect(admin.body.error.code).toBe('ROLE_NOT_ASSIGNABLE');
      const neighbour = await assign(panchayatAdmin, {
        userId: citizen.userId,
        role: 'TALATI',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.otherGpId,
      }).expect(403);
      expect(neighbour.body.error.code).toBe('OUT_OF_SCOPE');
    });

    it('a designation never implies administration', async () => {
      const sarpanchAccess = await access(sarpanch);
      expect(sarpanchAccess.roles.map((r) => r.role)).toEqual(['SARPANCH']);
      expect(sarpanchAccess.permissions['content.approve']).toEqual([{ level: 'PANCHAYAT', id: geo.gpId }]);
      expect(sarpanchAccess.permissions['users.manage']).toBeUndefined();
      expect(sarpanchAccess.permissions['roles.assign']).toBeUndefined();

      const res = await assign(sarpanch, {
        userId: citizen.userId,
        role: 'OPERATOR',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(403);
      expect(res.body.error).toMatchObject({
        code: 'FORBIDDEN',
        message: 'Missing permission: roles.assign',
      });
    });

    it('checks the role’s scope and department rules', async () => {
      const wrongScope = await assign(superAdmin, {
        userId: citizen.userId,
        role: 'FINANCE_MANAGER',
        scopeLevel: 'DISTRICT',
        scopeId: geo.districtId,
      }).expect(400);
      expect(wrongScope.body.error.message).toContain('STATE, PANCHAYAT');
      await assign(superAdmin, {
        userId: citizen.userId,
        role: 'VILLAGER',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(400);
      await assign(superAdmin, {
        userId: citizen.userId,
        role: 'DEPARTMENT_OFFICER',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(400);
      await assign(superAdmin, {
        userId: superAdmin.userId,
        role: 'AUDITOR',
        scopeLevel: 'STATE',
        scopeId: geo.stateId,
      }).expect(403);
    });

    it('appoints the new roles: DEPARTMENT_OFFICER, FINANCE_MANAGER, CONTENT_MANAGER, AUDITOR', async () => {
      const department = await prisma.department.create({
        data: {
          code: `RDD-${geo.stateId.slice(0, 8).toUpperCase()}`,
          level: 'STATE',
          stateId: geo.stateId,
          name: { en: 'Rural Development', gu: 'ગ્રામ વિકાસ' },
        },
      });
      const officer = await signIn(app);
      await assign(stateAdmin, {
        userId: officer.userId,
        role: 'DEPARTMENT_OFFICER',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
        departmentId: department.id,
      }).expect(201);
      const officerAccess = await access(officer);
      expect(officerAccess.permissions['grievances.act']).toEqual([
        { level: 'PANCHAYAT', id: geo.gpId, departmentId: department.id },
      ]);

      const staff = await signIn(app);
      await assign(stateAdmin, {
        userId: staff.userId,
        role: 'FINANCE_MANAGER',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
      await assign(stateAdmin, {
        userId: staff.userId,
        role: 'CONTENT_MANAGER',
        scopeLevel: 'STATE',
        scopeId: geo.stateId,
      }).expect(201);
      await assign(stateAdmin, {
        userId: staff.userId,
        role: 'AUDITOR',
        scopeLevel: 'DISTRICT',
        scopeId: geo.districtId,
      }).expect(201);
      const staffAccess = await access(staff);
      expect(staffAccess.roles.map((r) => r.role).sort()).toEqual([
        'AUDITOR',
        'CONTENT_MANAGER',
        'FINANCE_MANAGER',
      ]);
      expect(staffAccess.permissions['finance.create']).toEqual([{ level: 'PANCHAYAT', id: geo.gpId }]);
      expect(staffAccess.permissions['audit.read']).toEqual([{ level: 'DISTRICT', id: geo.districtId }]);
      expect(staffAccess.permissions['finance.approve']).toBeUndefined();
    });

    it('revokes a role with a reason; its permissions go at once', async () => {
      expect((await access(talati)).permissions['finance.create']).toBeDefined();
      await request(server)
        .post(`/api/v1/admin/role-assignments/${talatiAssignmentId}/revoke`)
        .set(auth(panchayatAdmin))
        .send({ reason: 'Transferred' })
        .expect(200);
      expect((await access(talati)).permissions['finance.create']).toBeUndefined();
      await assign(panchayatAdmin, {
        userId: talati.userId,
        role: 'TALATI',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(201);
    });
  });

  describe('explicit permission grants', () => {
    it('an administrator authorises one official explicitly; it still does not make them an administrator', async () => {
      const grant = await request(server)
        .post('/api/v1/admin/permission-grants')
        .set(auth(stateAdmin))
        .send({
          userId: talati.userId,
          permission: 'roles.assign',
          scopeLevel: 'PANCHAYAT',
          scopeId: geo.gpId,
          reason: 'TDO order 7/2026',
        })
        .expect(201);
      expect((await access(talati)).permissions['roles.assign']).toEqual([
        { level: 'PANCHAYAT', id: geo.gpId },
      ]);

      const res = await assign(talati, {
        userId: citizen.userId,
        role: 'OPERATOR',
        scopeLevel: 'PANCHAYAT',
        scopeId: geo.gpId,
      }).expect(403);
      expect(res.body.error.code).toBe('ROLE_NOT_ASSIGNABLE');

      await request(server)
        .post(`/api/v1/admin/permission-grants/${grant.body.data.id}/revoke`)
        .set(auth(stateAdmin))
        .expect(200);
      expect((await access(talati)).permissions['roles.assign']).toBeUndefined();
    });

    it('nobody grants a permission they do not hold there', async () => {
      const res = await request(server)
        .post('/api/v1/admin/permission-grants')
        .set(auth(stateAdmin))
        .send({
          userId: talati.userId,
          permission: 'localization.languages.manage',
          scopeLevel: 'STATE',
          scopeId: geo.stateId,
          reason: 'test',
        })
        .expect(403);
      expect(res.body.error.code).toBe('PERMISSION_NOT_GRANTABLE');
      await request(server)
        .post('/api/v1/admin/permission-grants')
        .set(auth(panchayatAdmin))
        .send({
          userId: talati.userId,
          permission: 'reports.read',
          scopeLevel: 'PANCHAYAT',
          scopeId: geo.gpId,
          reason: 'test',
        })
        .expect(403);
    });
  });

  describe('configurable role permissions', () => {
    it('a state withdraws a default from a role in that state only', async () => {
      expect((await access(talati)).permissions['finance.publish']).toBeDefined();
      const res = await request(server)
        .put('/api/v1/admin/role-permissions')
        .set(auth(stateAdmin))
        .send({ role: 'TALATI', permissionKey: 'finance.publish', stateId: geo.stateId, effect: 'REVOKE' })
        .expect(200);
      expect(res.body.data).toMatchObject({
        effect: 'REVOKE',
        stateId: geo.stateId,
        updatedById: stateAdmin.userId,
      });
      expect((await access(talati)).permissions['finance.publish']).toBeUndefined();

      const audit = await prisma.auditLog.findFirst({
        where: { action: 'role_permissions.insert', entityId: res.body.data.id },
      });
      expect(audit?.actorId).toBe(stateAdmin.userId);

      await request(server)
        .delete(`/api/v1/admin/role-permissions/${res.body.data.id}`)
        .set(auth(stateAdmin))
        .expect(204);
      expect((await access(talati)).permissions['finance.publish']).toBeDefined();
    });

    it('only the platform level changes platform defaults', async () => {
      const res = await request(server)
        .put('/api/v1/admin/role-permissions')
        .set(auth(stateAdmin))
        .send({ role: 'TALATI', permissionKey: 'reports.read', effect: 'GRANT' })
        .expect(403);
      expect(res.body.error.code).toBe('OUT_OF_SCOPE');
    });

    it('the database refuses an administrative permission for a designation', async () => {
      const res = await request(server)
        .put('/api/v1/admin/role-permissions')
        .set(auth(stateAdmin))
        .send({ role: 'SARPANCH', permissionKey: 'users.manage', stateId: geo.stateId, effect: 'GRANT' })
        .expect(422);
      expect(res.body.error.code).toBe('CONSTRAINT_VIOLATION');
      expect(res.body.error.details.rule).toContain('Administrative permission users.manage');
    });

    it('lists the catalogue in Gujarati and English', async () => {
      const gu = await request(server)
        .get('/api/v1/admin/permissions')
        .set(auth(sarpanch))
        .set('Accept-Language', 'gu')
        .expect(200);
      const en = await request(server)
        .get('/api/v1/admin/permissions')
        .set(auth(sarpanch))
        .set('Accept-Language', 'en')
        .expect(200);
      const find = (rows: { key: string; description: string }[]) =>
        rows.find((r) => r.key === 'finance.publish')?.description;
      expect(find(gu.body.data)).toBe('નાણાકીય નોંધો પ્રકાશિત કરો');
      expect(find(en.body.data)).toBe('Publish financial records');
    });

    it('shows the catalogue to officials only', async () => {
      const res = await request(server).get('/api/v1/admin/permissions').set(auth(citizen)).expect(403);
      // A citizen session is refused for administration before any permission is looked at.
      expect(res.body.error.code).toBe('STAFF_SESSION_REQUIRED');
    });
  });

  describe('user administration', () => {
    it('finds a user by exact number', async () => {
      const res = await request(server)
        .get('/api/v1/admin/users')
        .query({ phone: talati.phone })
        .set(auth(stateAdmin))
        .expect(200);
      expect(res.body.data.id).toBe(talati.userId);
      expect(
        (res.body.data.roleAssignments as { role: string }[]).map((r: { role: string }) => r.role),
      ).toEqual(['TALATI']);
    });

    it('finds only people inside the caller’s scope; anyone else looks like an unknown number', async () => {
      const lookup = (who: SignedIn, phone: string) =>
        request(server).get('/api/v1/admin/users').query({ phone }).set(auth(who));
      const [local, elsewhere, homeless] = await Promise.all([signIn(app), signIn(app), signIn(app)]);
      await prisma.user.update({ where: { id: local.userId }, data: { homePanchayatId: geo.gpId } });
      await prisma.user.update({
        where: { id: elsewhere.userId },
        data: { homePanchayatId: geo.otherStateGpId },
      });

      // Home Panchayat inside the scope, or a role there (the TALATI has no home Panchayat).
      expect((await lookup(panchayatAdmin, local.phone).expect(200)).body.data.id).toBe(local.userId);
      expect((await lookup(panchayatAdmin, talati.phone).expect(200)).body.data.id).toBe(talati.userId);
      expect((await lookup(stateAdmin, local.phone).expect(200)).body.data.id).toBe(local.userId);

      // Outside the scope: the same answer as a number nobody registered.
      const unknown = await lookup(stateAdmin, '+919999999999').expect(404);
      for (const [who, phone] of [
        [panchayatAdmin, elsewhere.phone],
        [stateAdmin, elsewhere.phone],
        [panchayatAdmin, homeless.phone],
        [panchayatAdmin, stateAdmin.phone], // a state official is above a Panchayat's scope
      ] as const) {
        const res = await lookup(who, phone).expect(404);
        expect({ ...res.body.error, requestId: undefined }).toEqual({
          ...unknown.body.error,
          requestId: undefined,
        });
      }

      // National scope sees everyone.
      expect((await lookup(superAdmin, elsewhere.phone).expect(200)).body.data.id).toBe(elsewhere.userId);
      expect((await lookup(superAdmin, homeless.phone).expect(200)).body.data.id).toBe(homeless.userId);
      // Without users.read at all: refused outright.
      await lookup(sarpanch, local.phone).expect(403);
    });

    it('PANCHAYAT_ADMIN suspends a resident of their Panchayat, but not an official above them', async () => {
      await prisma.user.update({ where: { id: citizen.userId }, data: { homePanchayatId: geo.gpId } });
      await request(server)
        .patch(`/api/v1/admin/users/${citizen.userId}/status`)
        .set(auth(panchayatAdmin))
        .send({ status: 'SUSPENDED', reason: 'Abusive complaints' })
        .expect(200);
      const blocked = await request(server).get('/api/v1/citizen/me').set(auth(citizen)).expect(401);
      expect(blocked.body.error.code).toBe('SESSION_INVALID');

      await prisma.user.update({ where: { id: stateAdmin.userId }, data: { homePanchayatId: geo.gpId } });
      await request(server)
        .patch(`/api/v1/admin/users/${stateAdmin.userId}/status`)
        .set(auth(panchayatAdmin))
        .send({ status: 'SUSPENDED', reason: 'test' })
        .expect(403);
    });
  });
});
