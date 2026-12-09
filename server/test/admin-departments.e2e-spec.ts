import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { type NestExpressApplication } from '@nestjs/platform-express';
import sharp from 'sharp';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { PermissionService } from '../src/modules/access/permission.service';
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

/**
 * Department Management (/admin/departments): add, edit, move with a reason, (de)activate, search,
 * logo, history, officer counts; scope rules and duplicates; options for staff forms.
 */
describe('Department Management (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let geo: Geography;
  let superAdmin: SignedIn;
  let stateAdmin: SignedIn;
  let gpAdmin: SignedIn;
  let citizen: SignedIn;
  const storageDir = mkdtempSync(join(tmpdir(), 'gp-department-storage-'));
  const tag = () => randomUUID().slice(0, 6).toUpperCase();

  async function grant(
    user: SignedIn,
    role: string,
    level: string,
    column: string | null,
    id: string | null,
  ) {
    await prisma.roleAssignment.create({
      data: {
        userId: user.userId,
        role: role as never,
        scopeLevel: level as never,
        scopeKey: `${level}:${id ?? 'ALL'}`,
        ...(column ? { [column]: id } : {}),
        grantedById: superAdmin.userId,
      },
    });
  }

  beforeAll(async () => {
    app = await createTestApp({ STORAGE_LOCAL_DIR: storageDir });
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    geo = await createGeography(app);
    superAdmin = await signIn(app);
    await makeSuperAdmin(app, superAdmin.userId);
    stateAdmin = await signIn(app);
    await grant(stateAdmin, 'STATE_ADMIN', 'STATE', 'stateId', geo.stateId);
    gpAdmin = await signIn(app);
    await grant(gpAdmin, 'PANCHAYAT_ADMIN', 'PANCHAYAT', 'gramPanchayatId', geo.gpId);
    citizen = await signIn(app);
    await app.get(PermissionService).invalidate();
    // Administration accepts only sessions from the official sign-in.
    for (const official of [superAdmin, stateAdmin, gpAdmin]) await useStaffSession(app, official);
  });

  afterAll(async () => {
    await app.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  const base = '/api/v1/admin/departments';
  const post = (who: SignedIn, body: object) => request(server).post(base).set(auth(who)).send(body);
  const patch = (who: SignedIn, id: string, body: object) =>
    request(server).patch(`${base}/${id}`).set(auth(who)).send(body);
  const list = (who: SignedIn, query: object = {}) => request(server).get(base).query(query).set(auth(who));

  it('a state administrator adds, edits and deactivates departments of their own state only', async () => {
    const t = tag();
    const res = await post(stateAdmin, {
      code: `water-${t}`,
      level: 'STATE',
      scopeId: geo.stateId,
      name: { en: `Water Supply ${t}`, gu: `પાણી પુરવઠા ${t}` },
      description: { en: 'Drinking water schemes' },
      phone: '+91 2762 222222',
      email: 'water@example.gov.in',
      website: 'https://water.example.gov.in',
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      code: `WATER-${t}`,
      level: 'STATE',
      area: { id: geo.stateId },
      isActive: true,
      reviewStatus: 'CONFIRMED',
      hasLogo: false,
      counts: { officers: 0, officerAccounts: 0 },
      createdBy: { id: stateAdmin.userId },
      canManage: true,
    });
    const id = res.body.data.id as string;

    // Elsewhere, at national level, or with a bad area: refused.
    const other = await post(stateAdmin, {
      code: `X${t}`,
      level: 'STATE',
      scopeId: geo.otherStateId,
      name: { en: 'X' },
    });
    expect(other.body.error.code).toBe('OUT_OF_SCOPE');
    const national = await post(stateAdmin, {
      code: `N${t}`,
      level: 'NATIONAL',
      name: { en: `National ${t}` },
    });
    expect(national.body.error.code).toBe('OUT_OF_SCOPE');
    const missing = await post(stateAdmin, {
      code: `M${t}`,
      level: 'DISTRICT',
      scopeId: randomUUID(),
      name: { en: 'M' },
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('INVALID_REFERENCE');
    // A district department in their state is theirs.
    expect(
      (
        await post(stateAdmin, {
          code: `D${t}`,
          level: 'DISTRICT',
          scopeId: geo.districtId,
          name: { en: `District ${t}` },
        })
      ).status,
    ).toBe(201);

    // Same name in the same area (any case), or the same code: 409. Same name in another state: fine.
    expect(
      (
        await post(stateAdmin, {
          code: `W2${t}`,
          level: 'STATE',
          scopeId: geo.stateId,
          name: { en: ` water supply ${t.toLowerCase()} ` },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await post(stateAdmin, {
          code: `WATER-${t}`,
          level: 'STATE',
          scopeId: geo.stateId,
          name: { en: 'Other' },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await post(superAdmin, {
          code: `W3${t}`,
          level: 'STATE',
          scopeId: geo.otherStateId,
          name: { en: `Water Supply ${t}` },
        })
      ).status,
    ).toBe(201);

    const edited = await patch(stateAdmin, id, { phone: null, name: { en: `Water ${t}`, gu: `પાણી ${t}` } });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ phone: null, displayName: `Water ${t}` });
    const off = await patch(stateAdmin, id, { isActive: false });
    expect(off.body.data.isActive).toBe(false);
    // No delete.
    await request(server).delete(`${base}/${id}`).set(auth(stateAdmin)).expect(404);

    // Bad input.
    expect(
      (await post(stateAdmin, { code: 'a b', level: 'STATE', scopeId: geo.stateId, name: { en: 'Y' } }))
        .status,
    ).toBe(400);
    expect(
      (await post(stateAdmin, { code: `E${t}`, level: 'STATE', scopeId: geo.stateId, name: {} })).status,
    ).toBe(400);
    expect(
      (
        await post(stateAdmin, {
          code: `F${t}`,
          level: 'STATE',
          scopeId: geo.stateId,
          name: { en: 'F' },
          website: 'http://x.in',
        })
      ).status,
    ).toBe(400);
  });

  it('moving a department needs a reason and authority over both areas; the history keeps it', async () => {
    const t = tag();
    const created = await post(superAdmin, {
      code: `MOVE-${t}`,
      level: 'STATE',
      scopeId: geo.stateId,
      name: { en: `Roads ${t}` },
    });
    const id = created.body.data.id as string;

    const noReason = await patch(stateAdmin, id, { level: 'DISTRICT', scopeId: geo.districtId });
    expect(noReason.status).toBe(400);
    const toOtherState = await patch(stateAdmin, id, { scopeId: geo.otherStateId, reason: 'Wrong state' });
    expect(toOtherState.body.error.code).toBe('OUT_OF_SCOPE');

    const moved = await patch(stateAdmin, id, {
      level: 'DISTRICT',
      scopeId: geo.districtId,
      reason: 'Works only in one district',
    });
    expect(moved.status).toBe(200);
    expect(moved.body.data).toMatchObject({ level: 'DISTRICT', area: { id: geo.districtId } });
    await patch(stateAdmin, id, { email: 'roads@example.gov.in' }).expect(200);

    const history = await request(server).get(`${base}/${id}/history`).set(auth(stateAdmin));
    expect(history.status).toBe(200);
    const entries = history.body.data as {
      kind: string;
      reason: string | null;
      fields: string[];
      by: { id: string } | null;
    }[];
    expect(entries[0]).toMatchObject({ kind: 'updated', fields: ['email'], by: { id: stateAdmin.userId } });
    expect(entries.find((e) => e.kind === 'reclassification')).toMatchObject({
      reason: 'Works only in one district',
      by: { id: stateAdmin.userId },
    });
    expect(entries.at(-1)).toMatchObject({ kind: 'created', by: { id: superAdmin.userId } });
  });

  it('lists with search, level, state and status filters; counts officers; checks permissions', async () => {
    const t = tag();
    const a = await post(superAdmin, {
      code: `LIST-${t}`,
      level: 'STATE',
      scopeId: geo.stateId,
      name: { en: `Health ${t}`, gu: `આરોગ્ય ${t}` },
    });
    const id = a.body.data.id as string;
    await post(superAdmin, {
      code: `LISTN-${t}`,
      level: 'NATIONAL',
      name: { en: `National Health ${t}` },
    }).expect(201);

    const found = await list(stateAdmin, { search: `health ${t.toLowerCase()}` });
    expect(found.status).toBe(200);
    expect((found.body.data as { code: string }[]).map((d) => d.code).sort()).toEqual([
      `LIST-${t}`,
      `LISTN-${t}`,
    ]);
    const gu = await list(stateAdmin, { search: `આરોગ્ય ${t}` });
    expect((gu.body.data as { id: string }[]).map((d) => d.id)).toEqual([id]);
    const national = await list(stateAdmin, { search: t, level: 'NATIONAL' });
    expect(national.body.data).toHaveLength(1);
    expect(national.body.data[0].canManage).toBe(false);
    const inState = await list(stateAdmin, { search: t, stateId: geo.stateId });
    expect(inState.body.data).toHaveLength(1);
    expect(inState.body.meta).toMatchObject({ page: 1, total: 1 });
    expect((await list(stateAdmin, { search: t, status: 'inactive' })).body.data).toHaveLength(0);

    // Officer count: active DEPARTMENT_OFFICER appointments.
    const officer = await signIn(app);
    await prisma.roleAssignment.create({
      data: {
        userId: officer.userId,
        role: 'DEPARTMENT_OFFICER',
        scopeLevel: 'STATE',
        scopeKey: `STATE:${geo.stateId}`,
        stateId: geo.stateId,
        departmentId: id,
        grantedById: superAdmin.userId,
      },
    });
    expect((await request(server).get(`${base}/${id}`).set(auth(stateAdmin))).body.data.counts).toEqual({
      officers: 0,
      officerAccounts: 1,
    });

    // Without departments.manage: 403; citizens cannot read the options either.
    await list(gpAdmin).expect(403);
    await list(citizen).expect(403);
    await request(server).get('/api/v1/admin/department-options').set(auth(citizen)).expect(403);
  });

  it('offers active, confirmed departments that may work at a place', async () => {
    const t = tag();
    const state = await post(superAdmin, {
      code: `OPT-S-${t}`,
      level: 'STATE',
      scopeId: geo.stateId,
      name: { en: `Opt S ${t}` },
    });
    const otherState = await post(superAdmin, {
      code: `OPT-O-${t}`,
      level: 'STATE',
      scopeId: geo.otherStateId,
      name: { en: `Opt O ${t}` },
    });
    const inactive = await post(superAdmin, {
      code: `OPT-I-${t}`,
      level: 'STATE',
      scopeId: geo.stateId,
      name: { en: `Opt I ${t}` },
    });
    await patch(superAdmin, inactive.body.data.id as string, { isActive: false }).expect(200);

    const res = await request(server)
      .get('/api/v1/admin/department-options')
      .query({ stateId: geo.stateId, districtId: geo.districtId })
      .set(auth(gpAdmin));
    expect(res.status).toBe(200);
    const ids = (res.body.data as { id: string }[]).map((d) => d.id);
    expect(ids).toContain(state.body.data.id);
    expect(ids).not.toContain(otherState.body.data.id);
    expect(ids).not.toContain(inactive.body.data.id);
  });

  it('stores the logo as a private WebP, serves it with an ETag, replaces and removes it', async () => {
    const t = tag();
    const created = await post(stateAdmin, {
      code: `LOGO-${t}`,
      level: 'STATE',
      scopeId: geo.stateId,
      name: { en: `Logo ${t}` },
    });
    const id = created.body.data.id as string;
    const png = await sharp({
      create: { width: 300, height: 300, channels: 3, background: { r: 10, g: 90, b: 40 } },
    })
      .png()
      .toBuffer();

    const notAllowed = await request(server)
      .put(`${base}/${id}/logo`)
      .set(auth(gpAdmin))
      .attach('image', png, { filename: 'logo.png', contentType: 'image/png' });
    expect(notAllowed.status).toBe(403);
    const fake = await request(server)
      .put(`${base}/${id}/logo`)
      .set(auth(stateAdmin))
      .attach('image', Buffer.from('<svg/>'), { filename: 'logo.png', contentType: 'image/png' });
    expect(fake.status).toBe(415);

    const up = await request(server)
      .put(`${base}/${id}/logo`)
      .set(auth(stateAdmin))
      .attach('image', png, { filename: 'logo.png', contentType: 'image/png' });
    expect(up.status).toBe(200);
    expect(up.body.data.hasLogo).toBe(true);

    const got = await request(server).get(`${base}/${id}/logo`).set(auth(stateAdmin)).buffer(true);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/webp');
    expect(got.headers['cache-control']).toBe('private, no-cache');
    const etag = got.headers.etag;
    await request(server)
      .get(`${base}/${id}/logo`)
      .set(auth(stateAdmin))
      .set('If-None-Match', etag)
      .expect(304);
    const file = await prisma.department.findUnique({ where: { id }, select: { logoFile: true } });
    expect(file?.logoFile).toMatchObject({
      visibility: 'PRIVATE',
      scanStatus: 'CLEAN',
      mimeType: 'image/webp',
    });

    await request(server)
      .put(`${base}/${id}/logo`)
      .set(auth(stateAdmin))
      .attach('image', png, { filename: 'logo.png', contentType: 'image/png' })
      .expect(200);
    const old = await prisma.fileObject.findUnique({ where: { id: file?.logoFile?.id ?? '' } });
    expect(old?.deletedAt).not.toBeNull();

    const removed = await request(server).delete(`${base}/${id}/logo`).set(auth(stateAdmin));
    expect(removed.body.data.hasLogo).toBe(false);
    await request(server).get(`${base}/${id}/logo`).set(auth(stateAdmin)).expect(404);
    const history = await request(server).get(`${base}/${id}/history`).set(auth(stateAdmin));
    expect((history.body.data as { kind: string }[]).filter((e) => e.kind === 'logo')).toHaveLength(3);
  });
});
