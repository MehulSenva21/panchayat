import { type NestExpressApplication } from '@nestjs/platform-express';
import { randomInt, randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import request from 'supertest';
import { PrismaService } from '../../src/infrastructure/prisma/prisma.service';
import { REDIS } from '../../src/infrastructure/redis/redis.module';
import { type MemorySmsSender } from '../../src/infrastructure/sms/sms.module';
import { SMS_SENDER } from '../../src/infrastructure/sms/sms-sender';
import { PermissionService } from '../../src/modules/access/permission.service';

export const CONSENTS = [
  { purpose: 'TERMS_OF_SERVICE', version: '1.0', granted: true },
  { purpose: 'PRIVACY_POLICY', version: '1.0', granted: true },
];

/** A random, valid Indian mobile number. */
export function newPhone(): string {
  return `+9198${randomInt(10_000_000, 99_999_999)}`;
}

export function sms(app: NestExpressApplication): MemorySmsSender {
  return app.get<MemorySmsSender>(SMS_SENDER);
}

/** Clears OTP cooldowns and quotas so one test can sign the same number in again. */
export async function resetOtpLimits(app: NestExpressApplication): Promise<void> {
  const redis = app.get<Redis>(REDIS);
  const keys = [...(await redis.keys('otp:cd:*')), ...(await redis.keys('otp:hr:*'))];
  if (keys.length > 0) await redis.del(...keys);
}

export interface SignedIn {
  userId: string;
  phone: string;
  accessToken: string;
  refreshToken: string;
}

/** Full OTP sign-in (registers the number on first use). */
export async function signIn(
  app: NestExpressApplication,
  phone = newPhone(),
  lang = 'gu',
): Promise<SignedIn> {
  await resetOtpLimits(app);
  const server = app.getHttpServer();
  await request(server)
    .post('/api/v1/auth/otp/request')
    .set('Accept-Language', lang)
    .send({ phone })
    .expect(202);
  const code = sms(app).lastCode(phone);
  const res = await request(server)
    .post('/api/v1/auth/otp/verify')
    .set('Accept-Language', lang)
    .send({ phone, code, consents: CONSENTS, device: { deviceId: 'test-device', platform: 'ANDROID' } })
    .expect(200);
  const data = res.body.data as { accessToken: string; refreshToken: string; user: { id: string } };
  return { userId: data.user.id, phone, accessToken: data.accessToken, refreshToken: data.refreshToken };
}

/**
 * Signs an official in through the official sign-in (POST /auth/staff/otp/verify), as the
 * administration website does, and switches `who` to that session. Administration endpoints accept
 * only such sessions (authMethod STAFF_OTP), so call this after the person has been given a role
 * and before they use /admin/**. Returns `who` for chaining.
 */
export async function useStaffSession(app: NestExpressApplication, who: SignedIn): Promise<SignedIn> {
  await resetOtpLimits(app);
  const server = app.getHttpServer();
  await request(server).post('/api/v1/auth/otp/request').send({ phone: who.phone }).expect(202);
  const code = sms(app).lastCode(who.phone);
  const res = await request(server)
    .post('/api/v1/auth/staff/otp/verify')
    .send({ phone: who.phone, code, device: { deviceId: 'test-admin-browser', platform: 'WEB' } })
    .expect(200);
  const data = res.body.data as { accessToken: string; refreshToken: string };
  who.accessToken = data.accessToken;
  who.refreshToken = data.refreshToken;
  return who;
}

export const auth = (who: { accessToken: string }) => ({ Authorization: `Bearer ${who.accessToken}` });

/** Appoints a SUPER_ADMIN directly in the database (the bootstrap path; no grantor). */
export async function makeSuperAdmin(app: NestExpressApplication, userId: string): Promise<void> {
  await app.get(PrismaService).roleAssignment.create({
    data: { userId, role: 'SUPER_ADMIN', scopeLevel: 'NATIONAL', scopeKey: 'NATIONAL:ALL' },
  });
  await app.get(PermissionService).invalidate();
}

export interface Geography {
  stateId: string;
  otherStateId: string;
  districtId: string;
  talukaId: string;
  gpId: string;
  otherGpId: string;
  otherStateGpId: string;
  villageId: string;
  otherVillageId: string;
  wardId: string;
  localityId: string;
  otherGpVillageId: string;
}

/** A state with one district, taluka and two Panchayats, plus a Panchayat in a second state. */
export async function createGeography(app: NestExpressApplication): Promise<Geography> {
  const prisma = app.get(PrismaService);
  const tag = randomUUID().slice(0, 6).toUpperCase();
  // The country every existing state was given by the countries migration.
  const { id: countryId } = await prisma.country.findUniqueOrThrow({ where: { code: 'IN' } });
  const state = await prisma.state.create({
    data: {
      countryId,
      code: `G${tag}`,
      // State names are unique within the country; every test suite adds its own geography.
      name: { en: `Gujarat ${tag}`, gu: `ગુજરાત ${tag}` },
      defaultLanguageCode: 'gu',
      isActive: true,
    },
  });
  const otherState = await prisma.state.create({
    data: { countryId, code: `M${tag}`, name: { en: `Maharashtra ${tag}` }, isActive: true },
  });
  const district = await prisma.district.create({
    data: { stateId: state.id, name: { en: 'Anand', gu: 'આણંદ' } },
  });
  const taluka = await prisma.taluka.create({
    data: { districtId: district.id, stateId: state.id, name: { en: 'Borsad', gu: 'બોરસદ' } },
  });
  const otherDistrict = await prisma.district.create({
    data: { stateId: otherState.id, name: { en: 'Pune' } },
  });
  const otherTaluka = await prisma.taluka.create({
    data: { districtId: otherDistrict.id, stateId: otherState.id, name: { en: 'Haveli' } },
  });
  const gp = (name: object, t: { id: string; districtId: string; stateId: string }, slug: string) =>
    prisma.gramPanchayat.create({
      data: {
        talukaId: t.id,
        districtId: t.districtId,
        stateId: t.stateId,
        name,
        slug: `${slug}-${tag.toLowerCase()}`,
        isActive: true,
      },
    });
  const gp1 = await gp({ en: 'Sample Gram', gu: 'નમૂના ગ્રામ' }, taluka, 'sample');
  const gp2 = await gp({ en: 'Second Gram', gu: 'બીજું ગ્રામ' }, taluka, 'second');
  const gp3 = await gp({ en: 'Wagholi' }, otherTaluka, 'wagholi');
  const village = await prisma.village.create({
    data: {
      talukaId: taluka.id,
      districtId: taluka.districtId,
      stateId: taluka.stateId,
      gramPanchayatId: gp1.id,
      name: { en: 'Sample', gu: 'નમૂના' },
    },
  });
  const otherVillage = await prisma.village.create({
    data: {
      talukaId: taluka.id,
      districtId: taluka.districtId,
      stateId: taluka.stateId,
      gramPanchayatId: gp1.id,
      name: { en: 'Navagam', gu: 'નવાગામ' },
    },
  });
  const otherGpVillage = await prisma.village.create({
    data: {
      talukaId: taluka.id,
      districtId: taluka.districtId,
      stateId: taluka.stateId,
      gramPanchayatId: gp2.id,
      name: { en: 'Far', gu: 'દૂર' },
    },
  });
  const ward = await prisma.ward.create({
    data: { gramPanchayatId: gp1.id, villageId: village.id, number: 1, name: { en: 'East', gu: 'પૂર્વ' } },
  });
  const falia = await prisma.localityType.findFirstOrThrow({ where: { code: 'FALIA', stateId: null } });
  const locality = await prisma.locality.create({
    data: {
      gramPanchayatId: gp1.id,
      villageId: village.id,
      wardId: ward.id,
      typeId: falia.id,
      name: { en: 'Patel Falia', gu: 'પટેલ ફળિયું' },
    },
  });
  return {
    stateId: state.id,
    otherStateId: otherState.id,
    districtId: district.id,
    talukaId: taluka.id,
    gpId: gp1.id,
    otherGpId: gp2.id,
    otherStateGpId: gp3.id,
    villageId: village.id,
    otherVillageId: otherVillage.id,
    wardId: ward.id,
    localityId: locality.id,
    otherGpVillageId: otherGpVillage.id,
  };
}
