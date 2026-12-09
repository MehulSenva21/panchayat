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
  newPhone,
  signIn,
  type SignedIn,
} from './support/identity';

type Officer = {
  id: string;
  employeeId: string;
  status: string;
  jurisdiction: { level: string; id: string | null };
  department: { id: string };
  account: { id: string; phone: string; officerRoleActive: boolean } | null;
  canManage: boolean;
};

/**
 * Officer types and department officers (/admin/officer-types, /admin/officers): profiles without
 * accounts, postings within the department, scope, transfers with history, photos, and sign-in
 * access through the DEPARTMENT_OFFICER appointment.
 */
describe('Department officers (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let geo: Geography;
  let superAdmin: SignedIn;
  let stateAdmin: SignedIn;
  let otherStateAdmin: SignedIn;
  let gpAdmin: SignedIn;
  let stateDept: string;
  let districtDept: string;
  let otherStateDept: string;
  let typeId: string;
  const storageDir = mkdtempSync(join(tmpdir(), 'gp-officer-storage-'));
  const tag = () => randomUUID().slice(0, 6).toUpperCase();

  async function grant(user: SignedIn, role: string, level: string, column: string, id: string) {
    await prisma.roleAssignment.create({
      data: {
        userId: user.userId,
        role: role as never,
        scopeLevel: level as never,
        scopeKey: `${level}:${id}`,
        [column]: id,
        grantedById: superAdmin.userId,
      },
    });
  }

  const post = (who: SignedIn, path: string, body: object) =>
    request(server).post(`/api/v1/admin/${path}`).set(auth(who)).send(body);
  const patch = (who: SignedIn, path: string, body: object) =>
    request(server).patch(`/api/v1/admin/${path}`).set(auth(who)).send(body);
  const get = (who: SignedIn, path: string, query: object = {}) =>
    request(server).get(`/api/v1/admin/${path}`).query(query).set(auth(who));

  const officerBody = (over: object = {}) => ({
    employeeId: `EMP/${tag()}`,
    name: { en: `Officer ${tag()}`, gu: `અધિકારી ${tag()}` },
    departmentId: districtDept,
    officerTypeId: typeId,
    designation: { en: 'Deputy Engineer' },
    jurisdictionLevel: 'TALUKA',
    scopeId: geo.talukaId,
    officePhone: '+91 2762 222222',
    officeEmail: 'Office@Example.gov.in',
    joiningDate: '2024-06-01',
    employmentType: 'PERMANENT',
    ...over,
  });

  beforeAll(async () => {
    app = await createTestApp({ STORAGE_LOCAL_DIR: storageDir });
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    geo = await createGeography(app);
    superAdmin = await signIn(app);
    await makeSuperAdmin(app, superAdmin.userId);
    stateAdmin = await signIn(app);
    await grant(stateAdmin, 'STATE_ADMIN', 'STATE', 'stateId', geo.stateId);
    otherStateAdmin = await signIn(app);
    await grant(otherStateAdmin, 'STATE_ADMIN', 'STATE', 'stateId', geo.otherStateId);
    gpAdmin = await signIn(app);
    await grant(gpAdmin, 'PANCHAYAT_ADMIN', 'PANCHAYAT', 'gramPanchayatId', geo.gpId);
    await app.get(PermissionService).invalidate();
    // Administration accepts only sessions from the official sign-in.
    for (const official of [superAdmin, stateAdmin, otherStateAdmin, gpAdmin])
      await useStaffSession(app, official);

    const dept = async (level: string, scopeId: string | undefined) =>
      (
        await post(superAdmin, 'departments', {
          code: `OFF-${tag()}`,
          level,
          scopeId,
          name: { en: `Department ${tag()}` },
        }).expect(201)
      ).body.data.id as string;
    stateDept = await dept('STATE', geo.stateId);
    districtDept = await dept('DISTRICT', geo.districtId);
    otherStateDept = await dept('STATE', geo.otherStateId);
    typeId = (
      await post(superAdmin, 'officer-types', {
        code: `ENG-${tag()}`,
        name: { en: `Engineer ${tag()}` },
      }).expect(201)
    ).body.data.id as string;
  });

  afterAll(async () => {
    await app.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  it('officer types: national administrators keep the list; other staff only read it', async () => {
    const t = tag();
    expect(
      (await post(stateAdmin, 'officer-types', { code: `T${t}`, name: { en: `Talati ${t}` } })).body.error
        .code,
    ).toBe('OUT_OF_SCOPE');
    const created = await post(superAdmin, 'officer-types', { code: `t${t}`, name: { en: `Talati ${t}` } });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ code: `T${t}`, isActive: true, counts: { officers: 0 } });
    expect(
      (await post(superAdmin, 'officer-types', { code: `U${t}`, name: { en: ` talati ${t.toLowerCase()}` } }))
        .status,
    ).toBe(409);
    await patch(superAdmin, `officer-types/${created.body.data.id as string}`, { isActive: false }).expect(
      200,
    );
    // Any official may read the active types (for forms); citizens may not.
    const listed = await get(gpAdmin, 'officer-types');
    expect(listed.status).toBe(200);
    expect((listed.body.data as { id: string }[]).some((x) => x.id === created.body.data.id)).toBe(false);
    const citizen = await signIn(app);
    await get(citizen, 'officer-types').expect(403);
  });

  it('adds a profile without creating any sign-in account, within the department and the admin’s area', async () => {
    const users = await prisma.user.count();
    const body = officerBody();
    const res = await post(stateAdmin, 'officers', body);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      employeeId: body.employeeId,
      status: 'ACTIVE',
      jurisdiction: { level: 'TALUKA', id: geo.talukaId },
      officeEmail: 'office@example.gov.in',
      joiningDate: '2024-06-01',
      account: null,
      hasPhoto: false,
      canManage: true,
    });
    expect(await prisma.user.count()).toBe(users);

    // Outside the department's area (a district department, posted at state level): 400.
    const outside = await post(
      stateAdmin,
      'officers',
      officerBody({ jurisdictionLevel: 'STATE', scopeId: geo.stateId }),
    );
    expect(outside.status).toBe(400);
    expect(outside.body.error.message).toMatch(/within the department's area/);
    // Another state: 403. Duplicate employee ID: 409. Missing posting: 400.
    const elsewhere = await post(
      stateAdmin,
      'officers',
      officerBody({ departmentId: otherStateDept, jurisdictionLevel: 'STATE', scopeId: geo.otherStateId }),
    );
    expect(elsewhere.body.error.code).toBe('OUT_OF_SCOPE');
    expect((await post(stateAdmin, 'officers', officerBody({ employeeId: body.employeeId }))).status).toBe(
      409,
    );
    expect((await post(stateAdmin, 'officers', officerBody({ scopeId: randomUUID() }))).body.error.code).toBe(
      'INVALID_REFERENCE',
    );
    // An inactive department is not offered any more.
    const inactive = (
      await post(superAdmin, 'departments', {
        code: `IN-${tag()}`,
        level: 'STATE',
        scopeId: geo.stateId,
        name: { en: `Closed ${tag()}` },
      })
    ).body.data.id as string;
    await patch(superAdmin, `departments/${inactive}`, { isActive: false }).expect(200);
    expect(
      (
        await post(
          stateAdmin,
          'officers',
          officerBody({ departmentId: inactive, jurisdictionLevel: 'STATE', scopeId: geo.stateId }),
        )
      ).body.error.code,
    ).toBe('INVALID_REFERENCE');
    // Panchayat administrators do not manage officers.
    expect((await post(gpAdmin, 'officers', officerBody())).status).toBe(403);
  });

  it('lists only officers posted in the administrator’s area, with search and filters', async () => {
    const mine = (await post(stateAdmin, 'officers', officerBody()).expect(201)).body.data as Officer;
    const theirs = (
      await post(
        otherStateAdmin,
        'officers',
        officerBody({ departmentId: otherStateDept, jurisdictionLevel: 'STATE', scopeId: geo.otherStateId }),
      ).expect(201)
    ).body.data as Officer;

    const ids = async (who: SignedIn, query: object = {}) =>
      ((await get(who, 'officers', { pageSize: 100, ...query })).body.data as Officer[]).map((o) => o.id);
    expect(await ids(stateAdmin)).toContain(mine.id);
    expect(await ids(stateAdmin)).not.toContain(theirs.id);
    expect(await ids(superAdmin)).toEqual(expect.arrayContaining([mine.id, theirs.id]));
    expect(await ids(stateAdmin, { search: mine.employeeId.toLowerCase() })).toEqual([mine.id]);
    expect(await ids(stateAdmin, { talukaId: geo.talukaId, departmentId: districtDept })).toContain(mine.id);
    expect(await ids(stateAdmin, { status: 'RETIRED', search: mine.employeeId })).toEqual([]);
    await get(stateAdmin, `officers/${theirs.id}`).expect(403);
  });

  it('transfers with a reason, keeps the history, and changes status', async () => {
    const officer = (await post(stateAdmin, 'officers', officerBody()).expect(201)).body.data as Officer;
    const noReason = await post(stateAdmin, `officers/${officer.id}/transfer`, {
      jurisdictionLevel: 'PANCHAYAT',
      scopeId: geo.gpId,
    });
    expect(noReason.status).toBe(400);
    const toOtherState = await post(stateAdmin, `officers/${officer.id}/transfer`, {
      departmentId: otherStateDept,
      jurisdictionLevel: 'STATE',
      scopeId: geo.otherStateId,
      reason: 'Deputation',
    });
    expect(toOtherState.body.error.code).toBe('OUT_OF_SCOPE');

    const moved = await post(stateAdmin, `officers/${officer.id}/transfer`, {
      departmentId: stateDept,
      jurisdictionLevel: 'PANCHAYAT',
      scopeId: geo.gpId,
      designation: { en: 'Engineer' },
      reason: 'Posted to the Panchayat office',
      effectiveFrom: '2026-12-01',
    });
    expect(moved.status).toBe(200);
    expect(moved.body.data).toMatchObject({
      department: { id: stateDept },
      jurisdiction: { level: 'PANCHAYAT', id: geo.gpId },
      displayDesignation: 'Engineer',
    });
    await patch(stateAdmin, `officers/${officer.id}`, { status: 'ON_LEAVE' }).expect(200);

    const history = await get(stateAdmin, `officers/${officer.id}/history`);
    expect(history.status).toBe(200);
    const entries = history.body.data as {
      action: string;
      reason: string | null;
      effectiveFrom: string;
      by: { id: string };
    }[];
    expect(entries.map((e) => e.action)).toEqual(['STATUS_CHANGED', 'TRANSFERRED', 'APPOINTED']);
    expect(entries[1]).toMatchObject({
      reason: 'Posted to the Panchayat office',
      effectiveFrom: '2026-12-01',
      by: { id: stateAdmin.userId },
      before: { jurisdiction: { level: 'TALUKA' } },
      after: { jurisdiction: { level: 'PANCHAYAT' }, department: expect.any(String) },
    });
  });

  it('gives sign-in access through the officer role appointment, moves it on transfer, and removes it', async () => {
    const officer = (await post(stateAdmin, 'officers', officerBody()).expect(201)).body.data as Officer;
    const phone = newPhone();
    const given = await post(stateAdmin, `officers/${officer.id}/account`, { phone });
    expect(given.status).toBe(201);
    const account = given.body.data.account as Officer['account'];
    expect(account).toMatchObject({ officerRoleActive: true });
    expect(account?.phone).toMatch(/^\*+\d{4}$/);
    // Never any secret of the account.
    expect(JSON.stringify(given.body)).not.toMatch(/token|otp|secret|password|refresh/i);
    const roles = await prisma.roleAssignment.findMany({
      where: { userId: account?.id, role: 'DEPARTMENT_OFFICER', revokedAt: null },
    });
    expect(roles).toEqual([
      expect.objectContaining({ departmentId: districtDept, scopeLevel: 'TALUKA', talukaId: geo.talukaId }),
    ]);
    expect((await post(stateAdmin, `officers/${officer.id}/account`, { phone })).status).toBe(409);
    // The same account cannot be linked to a second profile.
    const second = (await post(stateAdmin, 'officers', officerBody()).expect(201)).body.data as Officer;
    expect((await post(stateAdmin, `officers/${second.id}/account`, { phone })).status).toBe(409);

    // Transfer: the officer role moves with them.
    await post(stateAdmin, `officers/${officer.id}/transfer`, {
      jurisdictionLevel: 'PANCHAYAT',
      scopeId: geo.gpId,
      reason: 'Panchayat posting',
    }).expect(200);
    const after = await prisma.roleAssignment.findMany({
      where: { userId: account?.id, role: 'DEPARTMENT_OFFICER' },
      orderBy: { createdAt: 'asc' },
    });
    expect(after).toHaveLength(2);
    expect(after[0]?.revokedAt).not.toBeNull();
    expect(after[0]?.revokeReason).toBe('Transferred: Panchayat posting');
    expect(after[1]).toMatchObject({ revokedAt: null, scopeLevel: 'PANCHAYAT', gramPanchayatId: geo.gpId });

    // Retiring needs the access removed first.
    expect((await patch(stateAdmin, `officers/${officer.id}`, { status: 'RETIRED' })).status).toBe(409);
    const removed = await post(stateAdmin, `officers/${officer.id}/account/remove`, { reason: 'Retiring' });
    expect(removed.status).toBe(200);
    expect(removed.body.data.account).toBeNull();
    expect(
      await prisma.roleAssignment.count({
        where: { userId: account?.id, role: 'DEPARTMENT_OFFICER', revokedAt: null },
      }),
    ).toBe(0);
    await patch(stateAdmin, `officers/${officer.id}`, { status: 'RETIRED' }).expect(200);
    expect((await post(stateAdmin, `officers/${officer.id}/account`, { phone: newPhone() })).status).toBe(
      409,
    );
  });

  it('the appointment form rules apply to the officer role too', async () => {
    // DEPARTMENT_OFFICER through /admin/officials: department must cover the area.
    const outside = await post(stateAdmin, 'officials', {
      phone: newPhone(),
      fullName: 'Officer Outside',
      role: 'DEPARTMENT_OFFICER',
      scopeLevel: 'STATE',
      scopeId: geo.stateId,
      departmentId: districtDept,
    });
    expect(outside.status).toBe(400);
    expect(outside.body.error.message).toMatch(/within the department's area/);
  });

  it('stores the photo as a private WebP and serves it', async () => {
    const officer = (await post(stateAdmin, 'officers', officerBody()).expect(201)).body.data as Officer;
    const jpeg = await sharp({
      create: { width: 200, height: 260, channels: 3, background: { r: 120, g: 90, b: 60 } },
    })
      .jpeg()
      .toBuffer();
    const up = await request(server)
      .put(`/api/v1/admin/officers/${officer.id}/photo`)
      .set(auth(stateAdmin))
      .attach('image', jpeg, { filename: 'me.jpg', contentType: 'image/jpeg' });
    expect(up.status).toBe(200);
    expect(up.body.data.hasPhoto).toBe(true);
    const got = await request(server).get(`/api/v1/admin/officers/${officer.id}/photo`).set(auth(stateAdmin));
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/webp');
    await request(server)
      .get(`/api/v1/admin/officers/${officer.id}/photo`)
      .set(auth(otherStateAdmin))
      .expect(403);
    const removed = await request(server)
      .delete(`/api/v1/admin/officers/${officer.id}/photo`)
      .set(auth(stateAdmin));
    expect(removed.body.data.hasPhoto).toBe(false);
  });
});
