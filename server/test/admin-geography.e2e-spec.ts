import { type NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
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

type Row = { id: string; displayName: string; isActive: boolean; canManage: boolean; code?: string | null };

/**
 * Geographic Management (/admin/geography): create, edit, (de)activate, list and search states,
 * districts, talukas, Gram Panchayats and villages; scope rules, duplicates, audit, and that the
 * public pickers follow the database.
 */
describe('Geographic Management (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let geo: Geography;
  let superAdmin: SignedIn;
  let stateAdmin: SignedIn;
  let gpAdmin: SignedIn;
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

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    geo = await createGeography(app);
    superAdmin = await signIn(app);
    await makeSuperAdmin(app, superAdmin.userId);
    stateAdmin = await signIn(app);
    await grant(stateAdmin, 'STATE_ADMIN', 'STATE', 'stateId', geo.stateId);
    gpAdmin = await signIn(app);
    await grant(gpAdmin, 'PANCHAYAT_ADMIN', 'PANCHAYAT', 'gramPanchayatId', geo.gpId);
    await app.get(PermissionService).invalidate();
    // Administration accepts only sessions from the official sign-in.
    for (const official of [superAdmin, stateAdmin, gpAdmin]) await useStaffSession(app, official);
  });

  afterAll(async () => {
    await app.close();
  });

  const post = (who: SignedIn, path: string, body: object) =>
    request(server).post(`/api/v1/admin/geography/${path}`).set(auth(who)).send(body);
  const patch = (who: SignedIn, path: string, body: object) =>
    request(server).patch(`/api/v1/admin/geography/${path}`).set(auth(who)).send(body);
  const list = (who: SignedIn, path: string, query: object = {}) =>
    request(server).get(`/api/v1/admin/geography/${path}`).query(query).set(auth(who));

  it('a super administrator adds a state; it reaches the public pickers only once switched on', async () => {
    const t = tag();
    const res = await post(superAdmin, 'states', {
      code: `S${t}`,
      name: { en: `Testland ${t}`, gu: `ટેસ્ટ ${t}` },
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      code: `S${t}`,
      isActive: false,
      createdBy: { id: superAdmin.userId },
      counts: { districts: 0 },
      canManage: true,
    });
    const id = res.body.data.id as string;
    const publicStates = async () =>
      ((await request(server).get('/api/v1/public/geography/states')).body.data as Row[]).map((s) => s.id);
    expect(await publicStates()).not.toContain(id);
    await patch(superAdmin, `states/${id}`, { isActive: true }).expect(200);
    expect(await publicStates()).toContain(id);

    // Same name in any case, or the same Gujarati name: refused.
    const again = await post(superAdmin, 'states', {
      code: `X${t}`,
      name: { en: ` testland ${t.toLowerCase()} ` },
    });
    expect(again.status).toBe(409);
    expect((await post(superAdmin, 'states', { code: `Y${t}`, name: { gu: `ટેસ્ટ ${t}` } })).status).toBe(409);
    // Only a national scope adds states.
    expect(
      (await post(stateAdmin, 'states', { code: `Z${t}`, name: { en: `Other ${t}` } })).body.error.code,
    ).toBe('OUT_OF_SCOPE');
  });

  it('a super administrator adds a country above the states; the public pickers follow it', async () => {
    const t = tag();
    const letters = 'ABCDEFGHJKLMNOPQRSTUVWXYZ'; // no I: never "IN", the country from the migration
    const code = `Z${letters[parseInt(t.slice(0, 2), 16) % letters.length]}`;
    const india = await prisma.country.findUniqueOrThrow({ where: { code: 'IN' } });
    // Existing states were all given India.
    expect((await list(superAdmin, `states/${geo.stateId}`)).body.data.country).toEqual({
      id: india.id,
      name: 'ભારત',
    });
    // Only a national scope manages countries; codes are two letters.
    expect((await post(stateAdmin, 'countries', { code, name: { en: `Nation ${t}` } })).status).toBe(403);
    expect((await post(superAdmin, 'countries', { code: 'ZZZ', name: { en: `Nation ${t}` } })).status).toBe(
      400,
    );
    const created = await post(superAdmin, 'countries', {
      code: code.toLowerCase(),
      name: { en: `Nation ${t}`, gu: `દેશ ${t}` },
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      code,
      isActive: false,
      counts: { states: 0 },
      canManage: true,
    });
    const countryId = created.body.data.id as string;
    expect((await post(superAdmin, 'countries', { code, name: { en: `Other ${t}` } })).status).toBe(409);
    expect((await post(superAdmin, 'countries', { code: 'ZY', name: { en: `india` } })).status).toBe(409);

    // With two countries a new state must name its country; state names are unique per country.
    expect((await post(superAdmin, 'states', { code: `C${t}`, name: { en: `Province ${t}` } })).status).toBe(
      400,
    );
    const state = await post(superAdmin, 'states', {
      countryId,
      code: `C${t}`,
      name: { en: `Province ${t}` },
    });
    expect(state.status).toBe(201);
    expect(state.body.data.country).toMatchObject({ id: countryId });
    const sameNameInIndia = await post(superAdmin, 'states', {
      countryId: india.id,
      code: `D${t}`,
      name: { en: `Province ${t}` },
    });
    expect(sameNameInIndia.status).toBe(201);
    const listed = await list(superAdmin, 'states', { countryId });
    expect((listed.body.data as Row[]).map((s) => s.id)).toEqual([state.body.data.id]);

    // Public: a country and its states appear only once both are switched on.
    const publicCountries = async () =>
      ((await request(server).get('/api/v1/public/geography/countries')).body.data as Row[]).map((c) => c.id);
    expect(await publicCountries()).toContain(india.id);
    expect(await publicCountries()).not.toContain(countryId);
    await patch(superAdmin, `states/${state.body.data.id}`, { isActive: true }).expect(200);
    expect((await request(server).get(`/api/v1/public/geography/countries/${countryId}/states`)).status).toBe(
      404,
    );
    await patch(superAdmin, `countries/${countryId}`, { isActive: true }).expect(200);
    expect(await publicCountries()).toContain(countryId);
    const states = await request(server).get(`/api/v1/public/geography/countries/${countryId}/states`);
    expect((states.body.data as Row[]).map((s) => s.id)).toEqual([state.body.data.id]);
    const indianStates = await request(server).get(`/api/v1/public/geography/countries/${india.id}/states`);
    expect((indianStates.body.data as Row[]).map((s) => s.id)).toContain(geo.stateId);
    expect((indianStates.body.data as Row[]).map((s) => s.id)).not.toContain(state.body.data.id);
  });

  it('a state administrator manages districts and talukas of their own state only', async () => {
    const t = tag();
    const district = await post(stateAdmin, 'districts', {
      stateId: geo.stateId,
      code: `d${t}`,
      name: { en: `Mehsana ${t}`, gu: `મહેસાણા ${t}` },
      description: { en: 'North Gujarat' },
    });
    expect(district.status).toBe(201);
    expect(district.body.data).toMatchObject({ code: `D${t}`, state: { id: geo.stateId }, isActive: true });
    const districtId = district.body.data.id as string;

    const elsewhere = await post(stateAdmin, 'districts', {
      stateId: geo.otherStateId,
      name: { en: `Pune ${t}` },
    });
    expect(elsewhere.status).toBe(403);
    expect(elsewhere.body.error.code).toBe('OUT_OF_SCOPE');

    const taluka = await post(stateAdmin, 'talukas', { districtId, code: 'KADI', name: { en: `Kadi ${t}` } });
    expect(taluka.status).toBe(201);
    expect(taluka.body.data).toMatchObject({ state: { id: geo.stateId }, district: { id: districtId } });
    // Codes are unique within the district, not across districts.
    expect(
      (await post(stateAdmin, 'talukas', { districtId, code: 'KADI', name: { en: `Second ${t}` } })).status,
    ).toBe(409);
    expect(
      (
        await post(stateAdmin, 'talukas', {
          districtId: geo.districtId,
          code: 'KADI',
          name: { en: `Kadi ${t}` },
        })
      ).status,
    ).toBe(201);

    // The new places show up in the public pickers at once.
    const districts = await request(server).get(`/api/v1/public/geography/states/${geo.stateId}/districts`);
    expect((districts.body.data as Row[]).map((d) => d.id)).toContain(districtId);
    const talukas = await request(server).get(`/api/v1/public/geography/districts/${districtId}/talukas`);
    expect((talukas.body.data as Row[]).map((d) => d.id)).toEqual([taluka.body.data.id]);

    // Deactivating hides it from the pickers but keeps it (and its talukas) in the database.
    await patch(stateAdmin, `districts/${districtId}`, { isActive: false }).expect(200);
    const after = await request(server).get(`/api/v1/public/geography/states/${geo.stateId}/districts`);
    expect((after.body.data as Row[]).map((d) => d.id)).not.toContain(districtId);
    expect(await prisma.taluka.count({ where: { districtId } })).toBe(1);

    // The parent cannot be changed, and nothing outside the DTO is accepted.
    expect((await patch(stateAdmin, `districts/${districtId}`, { stateId: geo.otherStateId })).status).toBe(
      400,
    );
    expect(
      (await patch(stateAdmin, `districts/${districtId}`, { createdById: stateAdmin.userId })).status,
    ).toBe(400);
  });

  it('adds and onboards a Gram Panchayat, and a Panchayat administrator manages its villages only', async () => {
    const t = tag();
    const gp = await post(stateAdmin, 'panchayats', {
      talukaId: geo.talukaId,
      name: { en: `Daran ${t}`, gu: `દરણ ${t}` },
      slug: `daran-${t.toLowerCase()}`,
    });
    expect(gp.status).toBe(201);
    expect(gp.body.data).toMatchObject({ isActive: false, taluka: { id: geo.talukaId } });
    const gpId = gp.body.data.id as string;
    await patch(stateAdmin, `panchayats/${gpId}`, { isActive: true }).expect(200);
    const listed = await request(server).get(`/api/v1/public/geography/talukas/${geo.talukaId}/panchayats`);
    expect((listed.body.data as Row[]).map((p) => p.id)).toContain(gpId);
    expect(
      (
        await post(stateAdmin, 'panchayats', {
          talukaId: geo.talukaId,
          name: { en: 'X' },
          slug: `daran-${t.toLowerCase()}`,
        })
      ).status,
    ).toBe(409);

    const village = await post(gpAdmin, 'villages', {
      gramPanchayatId: geo.gpId,
      name: { en: `Daran ${t}`, gu: `દરણ ${t}` },
      code: 'DRN',
      pincode: '382715',
    });
    expect(village.status).toBe(201);
    expect(village.body.data).toMatchObject({
      pincode: '382715',
      gramPanchayat: { id: geo.gpId },
      canManage: true,
    });
    expect(
      (await post(gpAdmin, 'villages', { gramPanchayatId: gpId, name: { en: `Other ${t}` } })).status,
    ).toBe(403);
    expect(
      (
        await post(gpAdmin, 'villages', {
          gramPanchayatId: geo.gpId,
          name: { en: 'Bad PIN' },
          pincode: '012345',
        })
      ).status,
    ).toBe(400);
    expect((await post(gpAdmin, 'villages', { gramPanchayatId: geo.gpId, name: {} })).status).toBe(400);

    const places = await request(server).get(`/api/v1/public/geography/panchayats/${geo.gpId}/places`);
    expect((places.body.data.villages as Row[]).map((v) => v.id)).toContain(village.body.data.id);
  });

  it('adds a village directly under a taluka and links its Gram Panchayat later, once', async () => {
    const t = tag();
    const created = await post(stateAdmin, 'villages', { talukaId: geo.talukaId, name: { en: `Kadi ${t}` } });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      gramPanchayat: null,
      taluka: { id: geo.talukaId },
      district: { id: geo.districtId },
      state: { id: geo.stateId },
      canManage: true,
    });
    const id = created.body.data.id as string;

    // Without a Panchayat it is outside a Panchayat administrator's area, and not offered to residents.
    expect(
      (await post(gpAdmin, 'villages', { talukaId: geo.talukaId, name: { en: `GP ${t}` } })).status,
    ).toBe(403);
    expect((await patch(gpAdmin, `villages/${id}`, { code: 'X1' })).status).toBe(403);
    const places = await request(server).get(`/api/v1/public/geography/panchayats/${geo.gpId}/places`);
    expect((places.body.data.villages as Row[]).map((v) => v.id)).not.toContain(id);

    // A taluka or a Panchayat is required, and the Panchayat must be in the taluka.
    expect((await post(stateAdmin, 'villages', { name: { en: `None ${t}` } })).status).toBe(400);
    expect(
      (
        await post(stateAdmin, 'villages', {
          talukaId: geo.talukaId,
          gramPanchayatId: geo.otherStateGpId,
          name: { en: `Far ${t}` },
        })
      ).status,
    ).toBe(400);
    // Names are unique within the taluka, whatever the Panchayat.
    expect(
      (await post(stateAdmin, 'villages', { gramPanchayatId: geo.gpId, name: { en: `kadi ${t}` } })).status,
    ).toBe(409);

    expect((await patch(stateAdmin, `villages/${id}`, { gramPanchayatId: geo.otherStateGpId })).status).toBe(
      400,
    );
    const linked = await patch(stateAdmin, `villages/${id}`, { gramPanchayatId: geo.otherGpId });
    expect(linked.status).toBe(200);
    expect(linked.body.data.gramPanchayat).toMatchObject({ id: geo.otherGpId });
    expect((await patch(stateAdmin, `villages/${id}`, { gramPanchayatId: geo.gpId })).status).toBe(409);

    const listed = await list(stateAdmin, 'villages', { talukaId: geo.talukaId, search: `Kadi ${t}` });
    expect((listed.body.data as Row[]).map((v) => v.id)).toEqual([id]);
  });

  it('a deactivated village leaves the pickers; people who live there keep it, nobody new can choose it', async () => {
    const t = tag();
    const created = await post(gpAdmin, 'villages', {
      gramPanchayatId: geo.gpId,
      name: { en: `Closing ${t}` },
    });
    const villageId = created.body.data.id as string;
    const resident = await signIn(app);
    await request(server)
      .patch('/api/v1/citizen/me')
      .set(auth(resident))
      .send({ home: { gramPanchayatId: geo.gpId, villageId } })
      .expect(200);

    await patch(gpAdmin, `villages/${villageId}`, { isActive: false }).expect(200);
    const places = await request(server).get(`/api/v1/public/geography/panchayats/${geo.gpId}/places`);
    expect((places.body.data.villages as Row[]).map((v) => v.id)).not.toContain(villageId);

    // The resident saves their profile again with the same village: kept.
    await request(server)
      .patch('/api/v1/citizen/me')
      .set(auth(resident))
      .send({ fullName: 'Still Here', home: { gramPanchayatId: geo.gpId, villageId } })
      .expect(200);
    const newcomer = await signIn(app);
    const refused = await request(server)
      .patch('/api/v1/citizen/me')
      .set(auth(newcomer))
      .send({ home: { gramPanchayatId: geo.gpId, villageId } });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('INVALID_REFERENCE');
  });

  it('records each change in the audit log with the administrator who made it', async () => {
    const created = await post(gpAdmin, 'villages', {
      gramPanchayatId: geo.gpId,
      name: { en: `Audited ${tag()}` },
    });
    const id = created.body.data.id as string;
    await patch(gpAdmin, `villages/${id}`, { code: 'AUD-1' }).expect(200);
    const entries = await prisma.auditLog.findMany({
      where: { entityType: 'villages', entityId: id },
      orderBy: { id: 'asc' },
    });
    expect(entries.map((e) => e.action)).toEqual(['villages.insert', 'villages.update']);
    expect(entries.every((e) => e.actorId === gpAdmin.userId)).toBe(true);
    expect(entries[0].gramPanchayatId).toBe(geo.gpId);
  });

  it('lists with search (English, Gujarati, code), status filter, parent filter and pages', async () => {
    const t = tag();
    for (const [en, gu, code] of [
      [`Alpha ${t}`, `આલ્ફા ${t}`, `A${t}`],
      [`Beta ${t}`, `બીટા ${t}`, `B${t}`],
    ]) {
      await post(superAdmin, 'districts', { stateId: geo.otherStateId, name: { en, gu }, code });
    }
    const byEnglish = await list(superAdmin, 'districts', { search: `alpha ${t.toLowerCase()}` }).expect(200);
    expect((byEnglish.body.data as Row[]).map((d) => d.displayName)).toEqual([`આલ્ફા ${t}`]);
    const byGujarati = await list(superAdmin, 'districts', { search: `બીટા ${t}` });
    expect(byGujarati.body.data).toHaveLength(1);
    const byCode = await list(superAdmin, 'districts', { search: `b${t}`.toLowerCase() });
    expect((byCode.body.data as Row[])[0]?.code).toBe(`B${t}`);

    const paged = await list(superAdmin, 'districts', { stateId: geo.otherStateId, pageSize: 1, page: 2 });
    expect(paged.body.meta).toMatchObject({ page: 2, pageSize: 1, total: 3 }); // Pune + Alpha + Beta
    expect(paged.body.data).toHaveLength(1);
    const inactive = await list(superAdmin, 'districts', { stateId: geo.otherStateId, status: 'inactive' });
    expect(inactive.body.data).toEqual([]);

    // canManage reflects scope: the state administrator sees other states' districts as read-only.
    const asState = await list(stateAdmin, 'districts', { stateId: geo.otherStateId });
    expect((asState.body.data as Row[]).every((d) => !d.canManage)).toBe(true);
  });

  it('refuses people without geography.manage, and anyone signed out', async () => {
    const citizen = await signIn(app);
    expect((await list(citizen, 'states')).status).toBe(403);
    expect((await post(citizen, 'villages', { gramPanchayatId: geo.gpId, name: { en: 'X' } })).status).toBe(
      403,
    );
    await request(server).get('/api/v1/admin/geography/states').expect(401);
    expect((await list(superAdmin, `villages/${randomUUID()}`)).status).toBe(404);
    expect(
      (await post(superAdmin, 'talukas', { districtId: randomUUID(), name: { en: 'Nowhere' } })).body.error
        .code,
    ).toBe('INVALID_REFERENCE');
  });
});
