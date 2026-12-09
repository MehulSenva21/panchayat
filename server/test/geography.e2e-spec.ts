import { randomUUID } from 'node:crypto';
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

type Row = { id: string; name: string | null };

describe('Geography and administrative scope (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let geo: Geography;
  let superAdmin: SignedIn;
  let stateAdmin: SignedIn;
  let panchayatAdmin: SignedIn;
  let talukaAdmin: SignedIn;
  let citizen: SignedIn;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    geo = await createGeography(app);
    [superAdmin, stateAdmin, panchayatAdmin, talukaAdmin, citizen] = await Promise.all(
      Array.from({ length: 5 }, () => signIn(app)),
    );
    await makeSuperAdmin(app, superAdmin.userId);
    // Administration accepts only sessions from the official sign-in.
    await useStaffSession(app, superAdmin);
    const assign = (who: SignedIn, body: object) =>
      request(server).post('/api/v1/admin/role-assignments').set(auth(who)).send(body).expect(201);
    await assign(superAdmin, {
      userId: stateAdmin.userId,
      role: 'STATE_ADMIN',
      scopeLevel: 'STATE',
      scopeId: geo.stateId,
    });
    await useStaffSession(app, stateAdmin);
    await assign(stateAdmin, {
      userId: panchayatAdmin.userId,
      role: 'PANCHAYAT_ADMIN',
      scopeLevel: 'PANCHAYAT',
      scopeId: geo.gpId,
    });
    await assign(stateAdmin, {
      userId: talukaAdmin.userId,
      role: 'TALUKA_ADMIN',
      scopeLevel: 'TALUKA',
      scopeId: geo.talukaId,
    });
    for (const official of [panchayatAdmin, talukaAdmin]) await useStaffSession(app, official);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('public geography', () => {
    it('walks state → district → taluka → Panchayat → places, names in the request language', async () => {
      const states = await request(server)
        .get('/api/v1/public/geography/states')
        .set('Accept-Language', 'gu');
      expect((states.body.data as Row[]).find((s) => s.id === geo.stateId)?.name).toMatch(/^ગુજરાત /);

      const districts = await request(server).get(`/api/v1/public/geography/states/${geo.stateId}/districts`);
      expect((districts.body.data as Row[]).map((d) => d.id)).toEqual([geo.districtId]);
      const talukas = await request(server).get(
        `/api/v1/public/geography/districts/${geo.districtId}/talukas`,
      );
      expect((talukas.body.data as Row[]).map((t) => t.id)).toEqual([geo.talukaId]);

      const gps = await request(server)
        .get(`/api/v1/public/geography/talukas/${geo.talukaId}/panchayats`)
        .set('Accept-Language', 'en')
        .expect(200);
      expect((gps.body.data as Row[]).map((g) => g.id).sort()).toEqual([geo.gpId, geo.otherGpId].sort());
      expect(gps.body.meta).toMatchObject({ page: 1, total: 2 });
      expect(Object.keys(gps.body.data[0]).sort()).toEqual(['id', 'name', 'slug']);

      const places = await request(server)
        .get(`/api/v1/public/geography/panchayats/${geo.gpId}/places`)
        .set('Accept-Language', 'gu')
        .expect(200);
      expect((places.body.data.villages as Row[]).map((v) => v.id).sort()).toEqual(
        [geo.villageId, geo.otherVillageId].sort(),
      );
      expect(places.body.data.wards[0]).toMatchObject({ id: geo.wardId, number: 1, name: 'પૂર્વ' });
      expect(places.body.data.localities[0]).toMatchObject({
        id: geo.localityId,
        name: 'પટેલ ફળિયું',
        type: { code: 'FALIA' },
      });
      // Places of one Panchayat never include another's.
      const other = await request(server).get(`/api/v1/public/geography/panchayats/${geo.otherGpId}/places`);
      expect((other.body.data.villages as Row[]).map((v) => v.id)).toEqual([geo.otherGpVillageId]);
    });

    it('lists a taluka’s villages that can be a home: active and linked to an onboarded Panchayat', async () => {
      const prisma = app.get(PrismaService);
      const taluka = await prisma.taluka.findUniqueOrThrow({ where: { id: geo.talukaId } });
      const unlinked = await prisma.village.create({
        data: {
          talukaId: taluka.id,
          districtId: taluka.districtId,
          stateId: taluka.stateId,
          name: { en: `Unlinked ${randomUUID().slice(0, 6)}` },
        },
      });
      const res = await request(server)
        .get(`/api/v1/public/geography/talukas/${geo.talukaId}/villages`)
        .set('Accept-Language', 'en')
        .expect(200);
      const rows = res.body.data as (Row & { gramPanchayatId: string })[];
      expect(rows.map((v) => v.id).sort()).toEqual(
        [geo.villageId, geo.otherVillageId, geo.otherGpVillageId].sort(),
      );
      expect(rows.find((v) => v.id === geo.otherGpVillageId)?.gramPanchayatId).toBe(geo.otherGpId);
      expect(Object.keys(rows[0]).sort()).toEqual(['gramPanchayatId', 'id', 'name']);
      expect(rows.map((v) => v.id)).not.toContain(unlinked.id);
      const countries = await request(server).get('/api/v1/public/geography/countries').expect(200);
      expect((countries.body.data as (Row & { code: string })[]).map((c) => c.code)).toContain('IN');
      await request(server).get(`/api/v1/public/geography/talukas/${randomUUID()}/villages`).expect(404);
    });

    it('hides anything not onboarded, with the same answer as an unknown id', async () => {
      await prisma.gramPanchayat.update({ where: { id: geo.otherGpId }, data: { isActive: false } });
      const gps = await request(server).get(`/api/v1/public/geography/talukas/${geo.talukaId}/panchayats`);
      expect((gps.body.data as Row[]).map((g) => g.id)).toEqual([geo.gpId]);
      const hidden = await request(server)
        .get(`/api/v1/public/geography/panchayats/${geo.otherGpId}/places`)
        .expect(404);
      const unknown = await request(server)
        .get('/api/v1/public/geography/panchayats/00000000-0000-7000-8000-000000000000/places')
        .expect(404);
      expect(hidden.body.error.message).toBe(unknown.body.error.message);
      await prisma.gramPanchayat.update({ where: { id: geo.otherGpId }, data: { isActive: true } });

      // An inactive ancestor hides everything below it.
      await prisma.taluka.update({ where: { id: geo.talukaId }, data: { isActive: false } });
      await request(server).get(`/api/v1/public/geography/talukas/${geo.talukaId}/panchayats`).expect(404);
      await request(server).get(`/api/v1/public/geography/panchayats/${geo.gpId}/places`).expect(404);
      await prisma.taluka.update({ where: { id: geo.talukaId }, data: { isActive: true } });
    });

    it('keeps places created in administration hidden until their state and Panchayat are activated', async () => {
      // As Geographic Management creates them: a new state and Panchayat start inactive (onboarding);
      // districts, talukas and villages start active.
      const tag = randomUUID().slice(0, 5).toUpperCase();
      const { id: countryId } = await prisma.country.findUniqueOrThrow({ where: { code: 'IN' } });
      const state = await prisma.state.create({
        data: { countryId, code: `N${tag}`, name: { en: `New ${tag}` } },
      });
      const district = await prisma.district.create({ data: { stateId: state.id, name: { en: 'Kheda' } } });
      const taluka = await prisma.taluka.create({
        data: { districtId: district.id, stateId: state.id, name: { en: 'Nadiad' } },
      });
      const gp = await prisma.gramPanchayat.create({
        data: {
          talukaId: taluka.id,
          districtId: district.id,
          stateId: state.id,
          name: { en: 'New Gram' },
          slug: `new-gram-${tag.toLowerCase()}`,
        },
      });
      const village = await prisma.village.create({
        data: {
          talukaId: taluka.id,
          districtId: district.id,
          stateId: state.id,
          gramPanchayatId: gp.id,
          name: { en: 'Navi' },
        },
      });
      expect([state.isActive, district.isActive, taluka.isActive, gp.isActive, village.isActive]).toEqual([
        false,
        true,
        true,
        false,
        true,
      ]);
      const ids = async (path: string) =>
        ((await request(server).get(`/api/v1/public/geography/${path}`).expect(200)).body.data as Row[]).map(
          (r) => r.id,
        );

      // Inactive state: not offered, and nothing below it can be reached.
      expect(await ids(`countries/${countryId}/states`)).not.toContain(state.id);
      await request(server).get(`/api/v1/public/geography/states/${state.id}/districts`).expect(404);
      await request(server).get(`/api/v1/public/geography/districts/${district.id}/talukas`).expect(404);
      await request(server).get(`/api/v1/public/geography/talukas/${taluka.id}/villages`).expect(404);

      // Active state, inactive Panchayat: state → district → taluka work, but no village can be a home yet.
      await prisma.state.update({ where: { id: state.id }, data: { isActive: true } });
      expect(await ids(`countries/${countryId}/states`)).toContain(state.id);
      expect(await ids(`states/${state.id}/districts`)).toEqual([district.id]);
      expect(await ids(`districts/${district.id}/talukas`)).toEqual([taluka.id]);
      expect(await ids(`talukas/${taluka.id}/villages`)).toEqual([]);

      // Panchayat activated: its village is offered, with the Panchayat link kept.
      await prisma.gramPanchayat.update({ where: { id: gp.id }, data: { isActive: true } });
      const villages = (
        await request(server).get(`/api/v1/public/geography/talukas/${taluka.id}/villages`).expect(200)
      ).body.data as (Row & { gramPanchayatId: string })[];
      expect(villages).toEqual([{ id: village.id, name: 'Navi', gramPanchayatId: gp.id }]);

      // Each list holds only the children of the chosen parent.
      expect(await ids(`states/${geo.stateId}/districts`)).not.toContain(district.id);
      expect(await ids(`districts/${geo.districtId}/talukas`)).not.toContain(taluka.id);
      expect(await ids(`talukas/${geo.talukaId}/villages`)).not.toContain(village.id);

      // A deactivated district hides its talukas and villages again.
      await prisma.district.update({ where: { id: district.id }, data: { isActive: false } });
      expect(await ids(`states/${state.id}/districts`)).toEqual([]);
      await request(server).get(`/api/v1/public/geography/talukas/${taluka.id}/villages`).expect(404);
    });

    it('validates ids', async () => {
      await request(server).get('/api/v1/public/geography/panchayats/not-a-uuid/places').expect(400);
    });
  });

  describe('my administrative scope', () => {
    const mine = (who: SignedIn, query: Record<string, string> = {}) =>
      request(server).get('/api/v1/admin/scope/panchayats').query(query).set(auth(who));
    const ids = (res: request.Response) => (res.body.data as Row[]).map((r) => r.id).sort();

    it('a Panchayat administrator sees only their own Panchayat', async () => {
      expect(ids(await mine(panchayatAdmin).expect(200))).toEqual([geo.gpId]);
    });

    it('a taluka administrator sees the Panchayats of their taluka', async () => {
      expect(ids(await mine(talukaAdmin).expect(200))).toEqual([geo.gpId, geo.otherGpId].sort());
    });

    it('a state administrator sees their state, never another state', async () => {
      const res = await mine(stateAdmin, { pageSize: '100' }).expect(200);
      expect(ids(res)).toEqual(expect.arrayContaining([geo.gpId, geo.otherGpId]));
      expect(ids(res)).not.toContain(geo.otherStateGpId);
    });

    it('query filters only narrow: asking for another area returns nothing', async () => {
      const otherState = await prisma.gramPanchayat.findUniqueOrThrow({ where: { id: geo.otherStateGpId } });
      expect(ids(await mine(panchayatAdmin, { talukaId: otherState.talukaId }).expect(200))).toEqual([]);
      expect(ids(await mine(stateAdmin, { districtId: otherState.districtId }).expect(200))).toEqual([]);
      expect(ids(await mine(talukaAdmin, { talukaId: geo.talukaId }).expect(200))).toHaveLength(2);
    });

    it('filters by a permission the caller holds; a permission they lack gives nothing', async () => {
      expect(ids(await mine(talukaAdmin, { permission: 'audit.read' }).expect(200))).toHaveLength(2);
      expect(ids(await mine(talukaAdmin, { permission: 'finance.publish' }).expect(200))).toEqual([]);
      await mine(talukaAdmin, { permission: 'NOT A KEY' }).expect(400);
    });

    it('national scope covers every Panchayat, including inactive ones', async () => {
      await prisma.gramPanchayat.update({ where: { id: geo.otherGpId }, data: { isActive: false } });
      const res = await mine(superAdmin, { talukaId: geo.talukaId }).expect(200);
      expect(ids(res)).toEqual([geo.gpId, geo.otherGpId].sort());
      expect(
        (res.body.data as { id: string; isActive: boolean }[]).find((r) => r.id === geo.otherGpId)?.isActive,
      ).toBe(false);
      await prisma.gramPanchayat.update({ where: { id: geo.otherGpId }, data: { isActive: true } });
    });

    it('is closed to citizens and anonymous callers', async () => {
      await mine(citizen).expect(403);
      await request(server).get('/api/v1/admin/scope/panchayats').expect(401);
    });
  });
});
