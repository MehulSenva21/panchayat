import { type NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { createTestApp } from './support/create-test-app';
import {
  auth,
  createGeography,
  type Geography,
  resetOtpLimits,
  signIn,
  type SignedIn,
  sms,
} from './support/identity';

describe('Citizen account (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let geo: Geography;
  let person: SignedIn;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    geo = await createGeography(app);
    person = await signIn(app);
  });

  afterAll(async () => {
    await app.close();
  });

  const me = (lang = 'gu') =>
    request(server).get('/api/v1/citizen/me').set(auth(person)).set('Accept-Language', lang);
  const patch = (body: object, lang = 'gu') =>
    request(server).patch('/api/v1/citizen/me').set(auth(person)).set('Accept-Language', lang).send(body);

  describe('profile and Gujarati text', () => {
    it('a new account starts with Gujarati as its language and no roles', async () => {
      const res = await me().expect(200);
      expect(res.body.data).toMatchObject({
        id: person.userId,
        phone: person.phone,
        preferredLanguageCode: 'gu',
        roles: [],
      });
      expect(res.headers['content-type']).toMatch(/application\/json; charset=utf-8/);
    });

    it('stores and returns a Gujarati name byte for byte, whatever the response language', async () => {
      const name = 'રમેશભાઈ પટેલ';
      const updated = await patch({ fullName: `  ${name} ` }).expect(200);
      expect(updated.body.data.fullName).toBe(name);
      expect((await me('en').expect(200)).body.data.fullName).toBe(name);
      const [row] = await prisma.$queryRaw<{ hex: string }[]>`
        SELECT encode(convert_to("fullName", 'UTF8'), 'hex') AS hex FROM users WHERE id = ${person.userId}::uuid`;
      expect(Buffer.from(row.hex, 'hex').toString('utf8')).toBe(name);
    });

    it('normalises names to Unicode NFC', async () => {
      const res = await patch({ fullName: 'José' }).expect(200);
      expect(res.body.data.fullName).toBe('José');
      expect(res.body.data.fullName).toHaveLength(4);
      await patch({ fullName: 'રમેશભાઈ પટેલ' }).expect(200);
    });

    it('finds the person by Gujarati name in the database', async () => {
      const found = await prisma.user.findMany({
        where: { fullName: { contains: 'પટેલ' } },
        select: { id: true },
      });
      expect(found.map((u) => u.id)).toContain(person.userId);
    });

    it('sets the home place from the locality and names it in the request language', async () => {
      const res = await patch({ home: { gramPanchayatId: geo.gpId, localityId: geo.localityId } }).expect(
        200,
      );
      expect(res.body.data.home).toEqual({
        country: { id: expect.any(String), name: 'ભારત' },
        state: { id: geo.stateId, name: expect.stringMatching(/^ગુજરાત /) },
        district: { id: geo.districtId, name: 'આણંદ' },
        taluka: { id: geo.talukaId, name: 'બોરસદ' },
        gramPanchayat: { id: geo.gpId, name: 'નમૂના ગ્રામ' },
        village: { id: geo.villageId, name: 'નમૂના' },
        ward: { id: geo.wardId, number: 1, name: 'પૂર્વ' },
        locality: { id: geo.localityId, name: 'પટેલ ફળિયું' },
      });
      const en = await me('en').expect(200);
      expect(en.body.data.home.locality.name).toBe('Patel Falia');
    });

    it('refuses an inconsistent home place', async () => {
      const otherVillage = await patch({
        home: { gramPanchayatId: geo.gpId, villageId: geo.otherVillageId, wardId: geo.wardId },
      }).expect(422);
      expect(otherVillage.body.error.code).toBe('CONSTRAINT_VIOLATION');
      const otherPanchayat = await patch({
        home: { gramPanchayatId: geo.gpId, villageId: geo.otherGpVillageId },
      }).expect(400);
      expect(otherPanchayat.body.error.code).toBe('INVALID_REFERENCE');
      const foreignLocality = await patch({
        home: { gramPanchayatId: geo.otherGpId, localityId: geo.localityId },
      }).expect(400);
      expect(foreignLocality.body.error.code).toBe('INVALID_REFERENCE');
      // Unchanged after the refusals.
      expect((await me().expect(200)).body.data.home.locality.id).toBe(geo.localityId);
    });

    it('changes the language only to an enabled one', async () => {
      await patch({ preferredLanguageCode: 'en' }).expect(200);
      await patch({ preferredLanguageCode: 'hi' }).expect(400);
      await patch({ preferredLanguageCode: 'gu' }).expect(200);
    });

    it('rejects unknown fields instead of ignoring them', async () => {
      const res = await patch({ phone: '+919999999999' }).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('consent', () => {
    it('shows the latest decision per purpose; withdrawing push consent turns push off', async () => {
      await request(server)
        .post('/api/v1/citizen/me/consents')
        .set(auth(person))
        .send({ purpose: 'PUSH_NOTIFICATIONS', version: '1.0', granted: false })
        .expect(201);
      const list = await request(server).get('/api/v1/citizen/me/consents').set(auth(person)).expect(200);
      expect(
        (list.body.data as { purpose: string }[]).map((c: { purpose: string }) => c.purpose).sort(),
      ).toEqual(['PRIVACY_POLICY', 'PUSH_NOTIFICATIONS', 'TERMS_OF_SERVICE']);
      const settings = await request(server)
        .get('/api/v1/citizen/me/notification-settings')
        .set(auth(person))
        .expect(200);
      expect(settings.body.data.pushEnabled).toBe(false);

      const audit = await prisma.auditLog.findFirst({
        where: { action: 'users.consent-withdraw', actorId: person.userId },
      });
      expect(audit?.changes).toEqual({ purpose: 'PUSH_NOTIFICATIONS', version: '1.0' });
    });
  });

  describe('devices', () => {
    const token = `fcm-token-${'x'.repeat(30)}-${Date.now()}`;

    it('registers an FCM token idempotently and never returns it in full', async () => {
      const first = await request(server)
        .put('/api/v1/citizen/me/devices')
        .set(auth(person))
        .send({ token, platform: 'ANDROID', appVersion: '1.0.0' })
        .expect(200);
      const second = await request(server)
        .put('/api/v1/citizen/me/devices')
        .set(auth(person))
        .send({ token, platform: 'ANDROID', appVersion: '1.0.1' })
        .expect(200);
      expect(second.body.data.id).toBe(first.body.data.id);
      expect(second.body.data.languageCode).toBe('gu');
      const list = await request(server).get('/api/v1/citizen/me/devices').set(auth(person)).expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(JSON.stringify(list.body.data)).not.toContain(token);
      expect(list.body.data[0].tokenSuffix).toBe(token.slice(-8));
    });

    it('moves a token to whoever signs in on that phone next', async () => {
      const other = await signIn(app);
      const res = await request(server)
        .put('/api/v1/citizen/me/devices')
        .set(auth(other))
        .send({ token, platform: 'ANDROID' })
        .expect(200);
      const row = await prisma.deviceToken.findUniqueOrThrow({ where: { id: res.body.data.id } });
      expect(row.userId).toBe(other.userId);
      expect(
        (await request(server).get('/api/v1/citizen/me/devices').set(auth(person)).expect(200)).body.data,
      ).toHaveLength(0);
    });

    it('silences, then removes, one device', async () => {
      const add = await request(server)
        .put('/api/v1/citizen/me/devices')
        .set(auth(person))
        .send({ token: `${token}-2`, platform: 'IOS' })
        .expect(200);
      const off = await request(server)
        .patch(`/api/v1/citizen/me/devices/${add.body.data.id}`)
        .set(auth(person))
        .send({ pushEnabled: false })
        .expect(200);
      expect(off.body.data.pushEnabled).toBe(false);
      await request(server)
        .delete(`/api/v1/citizen/me/devices/${add.body.data.id}`)
        .set(auth(person))
        .expect(204);
      await request(server)
        .delete(`/api/v1/citizen/me/devices/${add.body.data.id}`)
        .set(auth(person))
        .expect(404);
    });
  });

  describe('notification settings, preferences and subscriptions', () => {
    const settings = (body: object) =>
      request(server).put('/api/v1/citizen/me/notification-settings').set(auth(person)).send(body);

    it('sets quiet hours and the master switch', async () => {
      const res = await settings({ pushEnabled: true, quietHoursStart: 1320, quietHoursEnd: 360 }).expect(
        200,
      );
      expect(res.body.data).toEqual({ pushEnabled: true, quietHoursStart: 1320, quietHoursEnd: 360 });
      await settings({ pushEnabled: true, quietHoursStart: 1320, quietHoursEnd: null }).expect(400);
      await settings({ pushEnabled: true, quietHoursStart: 1440, quietHoursEnd: 360 }).expect(400);
      await settings({ pushEnabled: true, quietHoursStart: null, quietHoursEnd: null }).expect(200);
    });

    it('lists every notification type and keeps security notices on', async () => {
      const off = await request(server)
        .put('/api/v1/citizen/me/notification-preferences/ANNOUNCEMENT')
        .set(auth(person))
        .send({ pushEnabled: false })
        .expect(200);
      expect(off.body.data).toEqual({
        type: 'ANNOUNCEMENT',
        pushEnabled: false,
        inAppEnabled: true,
        locked: false,
      });
      await request(server)
        .put('/api/v1/citizen/me/notification-preferences/SYSTEM')
        .set(auth(person))
        .send({ pushEnabled: false })
        .expect(400);
      await request(server)
        .put('/api/v1/citizen/me/notification-preferences/NOPE')
        .set(auth(person))
        .send({ pushEnabled: false })
        .expect(400);

      const list = await request(server)
        .get('/api/v1/citizen/me/notification-preferences')
        .set(auth(person))
        .expect(200);
      const types = (list.body.data as { type: string }[]).map((p: { type: string }) => p.type);
      expect(types).toEqual(
        expect.arrayContaining([
          'GRIEVANCE_UPDATE',
          'ANNOUNCEMENT',
          'MEETING',
          'PROJECT_UPDATE',
          'SYSTEM',
          'FINANCE_UPDATE',
          'EVENT',
          'QUERY_RESPONSE',
        ]),
      );
      expect(
        (list.body.data as { type: string }[]).find((p: { type: string }) => p.type === 'SYSTEM'),
      ).toMatchObject({
        locked: true,
        pushEnabled: true,
      });
    });

    it('follows a village, a ward and a falia, with names in Gujarati', async () => {
      const follow = (level: string, placeId: string) =>
        request(server)
          .post('/api/v1/citizen/me/notification-subscriptions')
          .set(auth(person))
          .set('Accept-Language', 'gu')
          .send({ level, placeId });
      const falia = await follow('LOCALITY', geo.localityId).expect(201);
      expect(falia.body.data).toMatchObject({
        level: 'LOCALITY',
        gramPanchayat: { id: geo.gpId, name: 'નમૂના ગ્રામ' },
        village: { id: geo.villageId, name: 'નમૂના' },
        ward: { id: geo.wardId, number: 1, name: 'પૂર્વ' },
        locality: { id: geo.localityId, name: 'પટેલ ફળિયું' },
      });
      const again = await follow('LOCALITY', geo.localityId).expect(201);
      expect(again.body.data.id).toBe(falia.body.data.id);
      await follow('WARD', geo.wardId).expect(201);
      await follow('VILLAGE', geo.otherGpVillageId).expect(201);
      await follow('PANCHAYAT', geo.otherStateGpId).expect(201);
      await follow('USER', person.userId).expect(400);
      await follow('VILLAGE', geo.localityId).expect(404);

      const list = await request(server)
        .get('/api/v1/citizen/me/notification-subscriptions')
        .set(auth(person))
        .expect(200);
      expect(list.body.data).toHaveLength(4);

      const stranger = await signIn(app);
      await request(server)
        .delete(`/api/v1/citizen/me/notification-subscriptions/${falia.body.data.id}`)
        .set(auth(stranger))
        .expect(404);
      await request(server)
        .delete(`/api/v1/citizen/me/notification-subscriptions/${falia.body.data.id}`)
        .set(auth(person))
        .expect(204);
    });
  });

  describe('my sign-ins', () => {
    it('lists my sign-ins with the network only, marks this one, and ends another', async () => {
      const owner = await signIn(app);
      const phone2 = await signIn(app, owner.phone); // a second device
      const list = await request(server).get('/api/v1/citizen/me/sessions').set(auth(owner)).expect(200);
      const rows = list.body.data as {
        id: string;
        current: boolean;
        network: string | null;
        userAgent: string;
      }[];
      expect(rows).toHaveLength(2);
      expect(rows.filter((r) => r.current)).toHaveLength(1);
      for (const r of rows) expect(r.network === null || r.network.endsWith('x')).toBe(true);
      expect(JSON.stringify(rows)).not.toContain('refreshToken');

      const other = rows.find((r) => !r.current) as { id: string };
      await request(server).delete(`/api/v1/citizen/me/sessions/${other.id}`).set(auth(owner)).expect(204);
      await request(server).get('/api/v1/citizen/me').set(auth(phone2)).expect(401);
      await request(server).get('/api/v1/citizen/me').set(auth(owner)).expect(200);
      const after = await request(server).get('/api/v1/citizen/me/sessions').set(auth(owner)).expect(200);
      expect(after.body.data).toHaveLength(1);
      expect(
        await prisma.auditLog.count({ where: { action: 'auth.session-revoke', actorId: owner.userId } }),
      ).toBe(1);
    });

    it('cannot see or end someone else’s sign-in (same answer as an unknown id)', async () => {
      const [alice, mallory] = [await signIn(app), await signIn(app)];
      const aliceSessions = await request(server)
        .get('/api/v1/citizen/me/sessions')
        .set(auth(alice))
        .expect(200);
      const aliceId = (aliceSessions.body.data as { id: string }[])[0].id;

      const malloryView = await request(server)
        .get('/api/v1/citizen/me/sessions')
        .set(auth(mallory))
        .expect(200);
      expect((malloryView.body.data as { id: string }[]).map((r) => r.id)).not.toContain(aliceId);
      const foreign = await request(server)
        .delete(`/api/v1/citizen/me/sessions/${aliceId}`)
        .set(auth(mallory))
        .expect(404);
      const unknown = await request(server)
        .delete('/api/v1/citizen/me/sessions/00000000-0000-7000-8000-000000000000')
        .set(auth(mallory))
        .expect(404);
      expect(foreign.body.error.message).toBe(unknown.body.error.message);
      await request(server).get('/api/v1/citizen/me').set(auth(alice)).expect(200);
    });
  });

  describe('legal consents', () => {
    it('reports nothing outstanding after registration and refuses an outdated acceptance', async () => {
      const fresh = await signIn(app);
      const owed = await request(server)
        .get('/api/v1/citizen/me/consents/outstanding')
        .set(auth(fresh))
        .expect(200);
      expect(owed.body.data).toEqual({ outstanding: [] });
      const stale = await request(server)
        .post('/api/v1/citizen/me/consents')
        .set(auth(fresh))
        .send({ purpose: 'TERMS_OF_SERVICE', version: '0.9', granted: true })
        .expect(400);
      expect(stale.body.error.code).toBe('CONSENT_VERSION_OUTDATED');
      await request(server)
        .post('/api/v1/citizen/me/consents')
        .set(auth(fresh))
        .send({ purpose: 'TERMS_OF_SERVICE', version: '1.0', granted: false })
        .expect(201);
      const now = await request(server)
        .get('/api/v1/citizen/me/consents/outstanding')
        .set(auth(fresh))
        .expect(200);
      expect(now.body.data.outstanding).toEqual([{ purpose: 'TERMS_OF_SERVICE', version: '1.0' }]);
    });
  });

  describe('home place visibility', () => {
    it('refuses a Panchayat that is not onboarded', async () => {
      await prisma.gramPanchayat.update({ where: { id: geo.otherGpId }, data: { isActive: false } });
      const res = await patch({ home: { gramPanchayatId: geo.otherGpId } }).expect(400);
      expect(res.body.error.code).toBe('INVALID_REFERENCE');
      await prisma.gramPanchayat.update({ where: { id: geo.otherGpId }, data: { isActive: true } });
    });
  });

  describe('account deletion', () => {
    const del = (who: SignedIn, body: object) =>
      request(server).delete('/api/v1/citizen/me').set(auth(who)).send(body);

    it('needs a fresh deletion code: a session alone, or a sign-in code, is not enough', async () => {
      const victim = await signIn(app);
      const noCode = await del(victim, { confirmPhone: victim.phone }).expect(400);
      expect(noCode.body.error.code).toBe('VALIDATION_FAILED');
      const noChallenge = await del(victim, { confirmPhone: victim.phone, code: '123456' }).expect(400);
      expect(noChallenge.body.error.code).toBe('OTP_EXPIRED');

      // A fresh sign-in code for the same number does not confirm a deletion ...
      await resetOtpLimits(app);
      await request(server).post('/api/v1/auth/otp/request').send({ phone: victim.phone }).expect(202);
      const signInCode = sms(app).lastCode(victim.phone) as string;
      expect(
        (await del(victim, { confirmPhone: victim.phone, code: signInCode }).expect(400)).body.error.code,
      ).toBe('OTP_EXPIRED');

      // ... and a deletion code does not sign anyone in.
      await resetOtpLimits(app);
      await request(server).post('/api/v1/citizen/me/deletion-code').set(auth(victim)).expect(202);
      const deletionCode = sms(app).lastCode(victim.phone) as string;
      await request(server)
        .post('/api/v1/auth/otp/verify')
        .send({ phone: victim.phone, code: deletionCode })
        .expect(400);
      // A wrong deletion code is counted and audited like any other.
      const wrong = deletionCode === '000000' ? '111111' : '000000';
      const bad = await del(victim, { confirmPhone: victim.phone, code: wrong }).expect(400);
      expect(bad.body.error).toMatchObject({ code: 'OTP_INVALID', details: { remainingAttempts: 4 } });
      expect(
        await prisma.auditLog.count({
          where: { action: 'auth.otp-failed', changes: { path: ['purpose'], equals: 'account-deletion' } },
        }),
      ).toBeGreaterThan(0);
      await request(server).get('/api/v1/citizen/me').set(auth(victim)).expect(200);
    });

    it('anonymises the account and lets the number register again as a new person', async () => {
      const leaving = await signIn(app);
      await request(server)
        .patch('/api/v1/citizen/me')
        .set(auth(leaving))
        .send({ fullName: 'જતા વપરાશકર્તા', home: { gramPanchayatId: geo.gpId, villageId: geo.villageId } })
        .expect(200);
      await resetOtpLimits(app);
      const sent = await request(server)
        .post('/api/v1/citizen/me/deletion-code')
        .set(auth(leaving))
        .set('Accept-Language', 'en')
        .expect(202);
      expect(sent.body.data).toMatchObject({ expiresIn: 300 });
      expect(sms(app).sent.get(leaving.phone)?.message).toContain('permanently delete');
      const code = sms(app).lastCode(leaving.phone) as string;

      await request(server)
        .delete('/api/v1/citizen/me')
        .set(auth(leaving))
        .send({ confirmPhone: '+919000000000', code })
        .expect(400);
      await request(server)
        .delete('/api/v1/citizen/me')
        .set(auth(leaving))
        .send({ confirmPhone: leaving.phone, code })
        .expect(204);

      await request(server).get('/api/v1/citizen/me').set(auth(leaving)).expect(401);
      const row = await prisma.user.findUniqueOrThrow({ where: { id: leaving.userId } });
      expect(row).toMatchObject({
        phone: `erased:${leaving.userId.replace(/-/g, '')}`,
        fullName: null,
        homePanchayatId: null,
        homeVillageId: null,
        status: 'DELETED',
      });
      expect(await prisma.consent.count({ where: { userId: leaving.userId } })).toBeGreaterThan(0); // ledger kept
      expect(
        await prisma.auditLog.count({ where: { action: 'users.erase', entityId: leaving.userId } }),
      ).toBe(1);

      await resetOtpLimits(app);
      const again = await signIn(app, leaving.phone);
      expect(again.userId).not.toBe(leaving.userId);
      expect(sms(app).lastCode(leaving.phone)).toBeDefined();
    });
  });
});
