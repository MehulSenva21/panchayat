import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  resetOtpLimits,
  signIn,
  type SignedIn,
  sms,
} from './support/identity';

/** Profile details and profile photos: GET/PATCH /citizen/me and PUT/GET/DELETE /citizen/me/photo. */
describe('Profile management (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let server: ReturnType<NestExpressApplication['getHttpServer']>;
  let geo: Geography;
  const storageDir = mkdtempSync(join(tmpdir(), 'gp-profile-storage-'));

  beforeAll(async () => {
    app = await createTestApp({ STORAGE_LOCAL_DIR: storageDir });
    prisma = app.get(PrismaService);
    server = app.getHttpServer();
    geo = await createGeography(app);
  });

  afterAll(async () => {
    await app.close();
    rmSync(storageDir, { recursive: true, force: true });
  });

  const me = (who: SignedIn) => request(server).get('/api/v1/citizen/me').set(auth(who));
  const patch = (who: SignedIn, body: object) =>
    request(server).patch('/api/v1/citizen/me').set(auth(who)).send(body);
  const upload = (who: SignedIn, bytes: Buffer, filename = 'photo.jpg', contentType = 'image/jpeg') =>
    request(server)
      .put('/api/v1/citizen/me/photo')
      .set(auth(who))
      .attach('photo', bytes, { filename, contentType });
  const photoOf = (who: SignedIn) =>
    request(server)
      .get('/api/v1/citizen/me/photo')
      .set(auth(who))
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
  const storedFiles = () =>
    readdirSync(storageDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
  const image = (format: 'jpeg' | 'png' | 'webp', width = 400, height = 300) =>
    sharp({ create: { width, height, channels: 3, background: { r: 30, g: 120, b: 200 } } })
      [format]()
      .toBuffer();
  const auditActions = async (userId: string) =>
    (
      await prisma.auditLog.findMany({
        where: { entityType: 'User', entityId: userId },
        orderBy: { id: 'asc' },
        select: { action: true, changes: true },
      })
    ).map((entry) => ({ action: entry.action, changes: entry.changes }));

  describe('personal details', () => {
    let citizen: SignedIn;
    beforeAll(async () => {
      citizen = await signIn(app);
    });

    it('shows the profile with the new fields empty and the email never verified', async () => {
      const res = await me(citizen).expect(200);
      expect(res.body.data).toMatchObject({
        id: citizen.userId,
        phone: citizen.phone,
        addressLine: null,
        pinCode: null,
        emailVerified: false,
        photo: null,
        roles: [],
      });
    });

    it('updates name, email, gender, address line, PIN code and home place, and audits field names only', async () => {
      const res = await patch(citizen, {
        fullName: ' Meena Desai ',
        email: 'Meena.Desai@Example.IN',
        gender: 'FEMALE',
        addressLine: '  12, Panchayat Road, near the school ',
        pinCode: '382010',
        home: { gramPanchayatId: geo.gpId, villageId: geo.villageId },
      }).expect(200);
      expect(res.body.data).toMatchObject({
        fullName: 'Meena Desai',
        email: 'meena.desai@example.in',
        emailVerified: false,
        gender: 'FEMALE',
        addressLine: '12, Panchayat Road, near the school',
        pinCode: '382010',
        home: { gramPanchayat: { id: geo.gpId }, village: { id: geo.villageId } },
      });
      expect((await me(citizen).expect(200)).body.data.pinCode).toBe('382010');

      const entries = await auditActions(citizen.userId);
      const update = entries.filter((e) => e.action === 'users.profile-update').at(-1);
      expect(update?.changes).toEqual({
        fields: expect.arrayContaining([
          'fullName',
          'email',
          'gender',
          'addressLine',
          'pinCode',
          'homePanchayatId',
        ]),
      });
      const logged = JSON.stringify(entries);
      for (const secret of ['Meena', 'example.in', '382010', 'Panchayat Road'])
        expect(logged).not.toContain(secret);
    });

    it('takes the home Panchayat from the village when only the village is chosen', async () => {
      const someone = await signIn(app);
      const res = await patch(someone, { home: { villageId: geo.otherGpVillageId } }).expect(200);
      expect(res.body.data.home).toMatchObject({
        country: { name: 'ભારત' },
        state: { id: geo.stateId },
        district: { id: geo.districtId },
        taluka: { id: geo.talukaId },
        gramPanchayat: { id: geo.otherGpId },
        village: { id: geo.otherGpVillageId },
      });
      // A village not linked to a Gram Panchayat cannot be a home; nor can an empty choice.
      const taluka = await prisma.taluka.findUniqueOrThrow({ where: { id: geo.talukaId } });
      const unlinked = await prisma.village.create({
        data: {
          talukaId: taluka.id,
          districtId: taluka.districtId,
          stateId: taluka.stateId,
          name: { en: `Loose ${someone.userId.slice(-6)}` },
        },
      });
      expect((await patch(someone, { home: { villageId: unlinked.id } })).status).toBe(400);
      expect((await patch(someone, { home: {} })).status).toBe(400);
      expect((await me(someone).expect(200)).body.data.home.village).toMatchObject({
        id: geo.otherGpVillageId,
      });
    });

    it('clears the address line and PIN code with null', async () => {
      const res = await patch(citizen, { addressLine: null, pinCode: null }).expect(200);
      expect(res.body.data).toMatchObject({ addressLine: null, pinCode: null });
    });

    it('validates on the server', async () => {
      for (const body of [
        { pinCode: '012345' },
        { pinCode: '38201' },
        { pinCode: 382010 },
        { addressLine: 'x'.repeat(301) },
        { addressLine: '   ' },
        { fullName: '' },
        { fullName: 'x'.repeat(151) },
        { email: 'not-an-email' },
      ]) {
        const res = await patch(citizen, body);
        expect({ body, status: res.status, code: res.body.error?.code }).toEqual({
          body,
          status: 400,
          code: 'VALIDATION_FAILED',
        });
      }
    });

    it('refuses an email address used by another account, whatever its case', async () => {
      const other = await signIn(app);
      await patch(other, { email: 'taken@example.in' }).expect(200);
      const res = await patch(citizen, { email: 'TAKEN@example.in' }).expect(409);
      expect(res.body.error.code).toBe('EMAIL_IN_USE');
      expect(JSON.stringify(res.body)).not.toContain(other.userId);
      // Keeping one's own address is not a conflict.
      await patch(other, { email: 'taken@example.in', fullName: 'Other' }).expect(200);
    });

    it('cannot change the number, roles, permissions, status, verification or photo through the profile', async () => {
      const before = await prisma.user.findUniqueOrThrow({ where: { id: citizen.userId } });
      for (const body of [
        { phone: '+919811111111' },
        { phoneVerifiedAt: null },
        { status: 'SUSPENDED' },
        { roles: [{ role: 'SUPER_ADMIN', scopeLevel: 'NATIONAL' }] },
        { role: 'SUPER_ADMIN' },
        { permissions: ['access.manage'] },
        { emailVerified: true },
        { avatarFileId: '00000000-0000-7000-8000-000000000001' },
        { id: '00000000-0000-7000-8000-000000000002', fullName: 'Someone' },
        { userId: '00000000-0000-7000-8000-000000000002', fullName: 'Someone' },
        { deletedAt: null },
      ]) {
        const res = await patch(citizen, body);
        expect({ body, status: res.status }).toEqual({ body, status: 400 });
      }
      const after = await prisma.user.findUniqueOrThrow({ where: { id: citizen.userId } });
      expect(after).toEqual(before);
      expect(await prisma.roleAssignment.count({ where: { userId: citizen.userId } })).toBe(0);
    });

    it('needs a session', async () => {
      await request(server).get('/api/v1/citizen/me').expect(401);
      await request(server).patch('/api/v1/citizen/me').send({ fullName: 'Nobody' }).expect(401);
      await request(server).get('/api/v1/citizen/me/photo').expect(401);
      await request(server).delete('/api/v1/citizen/me/photo').expect(401);
      await request(server)
        .put('/api/v1/citizen/me/photo')
        .attach('photo', await image('jpeg'), 'photo.jpg')
        .expect(401);
      await request(server)
        .put('/api/v1/citizen/me/photo')
        .set({ Authorization: 'Bearer not-a-token' })
        .attach('photo', await image('jpeg'), 'photo.jpg')
        .expect(401);
    });
  });

  describe('profile photo', () => {
    let owner: SignedIn;
    let other: SignedIn;
    beforeAll(async () => {
      owner = await signIn(app);
      other = await signIn(app);
    });

    it('uploads a JPEG, stores a private WebP without metadata, and serves it only to its owner', async () => {
      const original = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#a33' } })
        .jpeg()
        .withMetadata({ exif: { IFD0: { Copyright: 'gps-secret-marker' } } })
        .toBuffer();
      // The client's name and declared type are ignored.
      const res = await upload(owner, original, '../../etc/passwd.exe', 'application/x-msdownload').expect(
        200,
      );
      expect(res.body.data.photo).toEqual({ updatedAt: expect.any(String) });

      const user = await prisma.user.findUniqueOrThrow({
        where: { id: owner.userId },
        include: { avatarFile: { include: { scanEvents: true } } },
      });
      const file = user.avatarFile!;
      expect(file).toMatchObject({
        mimeType: 'image/webp',
        originalName: 'profile-photo.webp',
        visibility: 'PRIVATE',
        scanStatus: 'CLEAN',
        uploadedById: owner.userId,
        deletedAt: null,
      });
      expect(file.storageKey).toMatch(/^avatars\/[0-9a-f-]{36}\.webp$/);
      expect(file.scanEvents).toEqual([
        expect.objectContaining({ toStatus: 'CLEAN', engine: 'basic', actorId: owner.userId }),
      ]);
      const onDisk = join(storageDir, file.storageKey);
      expect(statSync(onDisk).mode & 0o777).toBe(0o600);

      const served = await photoOf(owner).expect(200);
      expect(served.headers['content-type']).toBe('image/webp');
      expect(served.headers['cache-control']).toBe('private, no-cache');
      expect(served.headers['x-content-type-options']).toBe('nosniff');
      expect(served.headers['content-disposition']).toMatch(/^inline/);
      const bytes = served.body as Buffer;
      const meta = await sharp(bytes).metadata();
      expect(meta).toMatchObject({ format: 'webp', width: 1024, height: 768 });
      expect(meta.exif).toBeUndefined();
      expect(bytes.includes(Buffer.from('gps-secret-marker'))).toBe(false);

      await photoOf(owner).set('If-None-Match', served.headers.etag).expect(304);
      expect((await auditActions(owner.userId)).map((e) => e.action)).toContain('users.photo-add');
    });

    it('never shows one account’s photo to another, and has no route that takes a user id', async () => {
      await photoOf(other).expect(404);
      await photoOf(other).query({ userId: owner.userId }).expect(404);
      await request(server).get(`/api/v1/citizen/${owner.userId}/photo`).set(auth(other)).expect(404);
      await request(server)
        .put(`/api/v1/citizen/${owner.userId}/photo`)
        .set(auth(other))
        .attach('photo', await image('jpeg'), 'photo.jpg')
        .expect(404);
      await request(server).delete(`/api/v1/citizen/${owner.userId}/photo`).set(auth(other)).expect(404);
      await request(server)
        .patch(`/api/v1/citizen/${owner.userId}`)
        .set(auth(other))
        .send({ fullName: 'X' })
        .expect(404);
      // The owner's photo is untouched.
      await photoOf(owner).expect(200);
    });

    it('replaces the photo: the old file is soft-deleted and its bytes removed', async () => {
      const before = await prisma.user.findUniqueOrThrow({
        where: { id: owner.userId },
        include: { avatarFile: true },
      });
      const oldFile = before.avatarFile!;
      const res = await upload(owner, await image('png', 500, 500), 'new.png', 'image/png').expect(200);
      expect(res.body.data.photo.updatedAt).not.toBe(oldFile.createdAt.toISOString());

      const after = await prisma.user.findUniqueOrThrow({
        where: { id: owner.userId },
        include: { avatarFile: true },
      });
      expect(after.avatarFileId).not.toBe(oldFile.id);
      expect(
        (await prisma.fileObject.findUniqueOrThrow({ where: { id: oldFile.id } })).deletedAt,
      ).not.toBeNull();
      expect(storedFiles()).not.toContain(join(storageDir, oldFile.storageKey));
      expect(storedFiles()).toContain(join(storageDir, after.avatarFile!.storageKey));
      expect((await sharp((await photoOf(owner).expect(200)).body as Buffer).metadata()).width).toBe(500);
      expect((await auditActions(owner.userId)).at(-1)).toEqual({
        action: 'users.photo-replace',
        changes: { fileId: after.avatarFileId, previousFileId: oldFile.id },
      });
    });

    it('accepts WebP too', async () => {
      await upload(owner, await image('webp'), 'p.webp', 'image/webp').expect(200);
    });

    it('rejects other file types by their content, storing nothing', async () => {
      const filesBefore = await prisma.fileObject.count();
      const disk = storedFiles();
      const cases: [Buffer, string, string][] = [
        [
          Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
          'a.svg',
          'image/svg+xml',
        ],
        [Buffer.from('<?php system($_GET["c"]); ?>'), 'shell.jpg', 'image/jpeg'],
        [Buffer.from('MZ\x90\x00\x03\x00\x00\x00 executable'), 'photo.png', 'image/png'],
        [Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;'), 'a.gif', 'image/gif'],
        [Buffer.from('%PDF-1.7\n%âãÏÓ\n'), 'a.pdf', 'application/pdf'],
      ];
      for (const [bytes, name, type] of cases) {
        const res = await upload(owner, bytes, name, type);
        expect({ name, status: res.status, code: res.body.error?.code }).toEqual({
          name,
          status: 415,
          code: 'FILE_TYPE_NOT_ALLOWED',
        });
      }
      // Right header, broken image.
      const jpeg = await image('jpeg');
      const broken = await upload(owner, Buffer.concat([jpeg.subarray(0, 30), Buffer.alloc(800, 1)]));
      expect({ status: broken.status, code: broken.body.error?.code }).toEqual({
        status: 400,
        code: 'IMAGE_INVALID',
      });

      expect(await prisma.fileObject.count()).toBe(filesBefore);
      expect(storedFiles()).toEqual(disk);
    });

    it('rejects a file over 5 MB while it is uploading', async () => {
      const filesBefore = await prisma.fileObject.count();
      const big = Buffer.concat([await image('jpeg'), Buffer.alloc(5 * 1024 * 1024)]);
      const res = await upload(owner, big).expect(413);
      expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
      expect(await prisma.fileObject.count()).toBe(filesBefore);
    });

    it('accepts only one file, in the "photo" field', async () => {
      const jpeg = await image('jpeg');
      await request(server)
        .put('/api/v1/citizen/me/photo')
        .set(auth(owner))
        .attach('avatar', jpeg, 'a.jpg')
        .expect(400);
      await request(server)
        .put('/api/v1/citizen/me/photo')
        .set(auth(owner))
        .attach('photo', jpeg, 'a.jpg')
        .attach('photo', jpeg, 'b.jpg')
        .expect(400);
      await request(server).put('/api/v1/citizen/me/photo').set(auth(owner)).field('note', 'x').expect(400);
      await request(server).put('/api/v1/citizen/me/photo').set(auth(owner)).send({ photo: 'x' }).expect(400);
    });

    it('removes the photo (and removing again is fine)', async () => {
      const current = await prisma.user.findUniqueOrThrow({
        where: { id: owner.userId },
        include: { avatarFile: true },
      });
      const res = await request(server).delete('/api/v1/citizen/me/photo').set(auth(owner)).expect(200);
      expect(res.body.data.photo).toBeNull();
      await photoOf(owner).expect(404);
      expect(
        (await prisma.fileObject.findUniqueOrThrow({ where: { id: current.avatarFileId! } })).deletedAt,
      ).not.toBeNull();
      expect(storedFiles()).not.toContain(join(storageDir, current.avatarFile!.storageKey));
      expect((await auditActions(owner.userId)).at(-1)?.action).toBe('users.photo-remove');

      await request(server).delete('/api/v1/citizen/me/photo').set(auth(owner)).expect(200);
      expect((await auditActions(owner.userId)).at(-1)?.action).toBe('users.photo-remove'); // no second entry needed
    });

    it('applies parallel uploads one after the other, keeping exactly one live photo', async () => {
      await Promise.all([upload(owner, await image('jpeg')), upload(owner, await image('png'), 'b.png')]);
      const live = await prisma.fileObject.findMany({
        where: { uploadedById: owner.userId, deletedAt: null },
        select: { id: true, storageKey: true },
      });
      const user = await prisma.user.findUniqueOrThrow({ where: { id: owner.userId } });
      expect(live).toEqual([expect.objectContaining({ id: user.avatarFileId })]);
      const ownKeys = storedFiles().filter((path) => path.includes(live[0].storageKey));
      expect(ownKeys).toHaveLength(1);
    });

    it('account erasure removes the address, the PIN code and the photo', async () => {
      const leaving = await signIn(app);
      await patch(leaving, { addressLine: 'Main Street', pinCode: '360001' }).expect(200);
      await upload(leaving, await image('jpeg')).expect(200);
      const before = await prisma.user.findUniqueOrThrow({
        where: { id: leaving.userId },
        include: { avatarFile: true },
      });

      await resetOtpLimits(app);
      await request(server).post('/api/v1/citizen/me/deletion-code').set(auth(leaving)).expect(202);
      const code = sms(app).lastCode(leaving.phone);
      await request(server)
        .delete('/api/v1/citizen/me')
        .set(auth(leaving))
        .send({ confirmPhone: leaving.phone, code })
        .expect(204);

      const erased = await prisma.user.findUniqueOrThrow({ where: { id: leaving.userId } });
      expect(erased).toMatchObject({
        addressLine: null,
        pinCode: null,
        avatarFileId: null,
        status: 'DELETED',
      });
      expect(
        (await prisma.fileObject.findUniqueOrThrow({ where: { id: before.avatarFileId! } })).deletedAt,
      ).not.toBeNull();
      expect(storedFiles()).not.toContain(join(storageDir, before.avatarFile!.storageKey));
    });
  });

  describe('officials', () => {
    let superAdmin: SignedIn;
    let official: SignedIn;
    beforeAll(async () => {
      superAdmin = await signIn(app);
      await makeSuperAdmin(app, superAdmin.userId);
      official = await signIn(app);
      await prisma.roleAssignment.create({
        data: {
          userId: official.userId,
          role: 'PANCHAYAT_ADMIN',
          scopeLevel: 'PANCHAYAT',
          scopeKey: `PANCHAYAT:${geo.gpId}`,
          gramPanchayatId: geo.gpId,
          grantedById: superAdmin.userId,
        },
      });
      await app.get(PermissionService).invalidate();
    });

    it('see their roles with the scope named in the request language', async () => {
      const res = await me(official).set('Accept-Language', 'en').expect(200);
      expect(res.body.data.roles).toEqual([
        expect.objectContaining({
          role: 'PANCHAYAT_ADMIN',
          scopeLevel: 'PANCHAYAT',
          scopeKey: `PANCHAYAT:${geo.gpId}`,
          scopeName: expect.any(String),
        }),
      ]);
      expect(res.body.data.roles[0].scopeName.length).toBeGreaterThan(0);
      const national = await me(superAdmin).expect(200);
      expect(national.body.data.roles).toEqual([
        expect.objectContaining({ role: 'SUPER_ADMIN', scopeKey: 'NATIONAL:ALL', scopeName: null }),
      ]);
    });

    it('update their own name, email and photo through the same endpoints', async () => {
      await patch(official, { fullName: 'Talati Officer', email: 'officer@example.in' }).expect(200);
      await upload(official, await image('jpeg')).expect(200);
      const res = await me(official).expect(200);
      expect(res.body.data).toMatchObject({ fullName: 'Talati Officer', email: 'officer@example.in' });
      expect(res.body.data.photo).not.toBeNull();
    });

    it('cannot change their own role, permissions or scope through the profile', async () => {
      const accessBefore = (await request(server).get('/api/v1/me/access').set(auth(official)).expect(200))
        .body;
      for (const body of [
        { roles: [{ role: 'SUPER_ADMIN', scopeLevel: 'NATIONAL' }] },
        { role: 'STATE_ADMIN' },
        { scopeLevel: 'NATIONAL' },
        { gramPanchayatId: geo.otherGpId },
        { permissions: { 'access.manage': [{ level: 'NATIONAL' }] } },
        { status: 'ACTIVE', fullName: 'X' },
      ]) {
        await patch(official, body).expect(400);
      }
      const accessAfter = (await request(server).get('/api/v1/me/access').set(auth(official)).expect(200))
        .body;
      expect(accessAfter).toEqual(accessBefore);
      const assignments = await prisma.roleAssignment.findMany({
        where: { userId: official.userId, revokedAt: null },
        select: { role: true, scopeKey: true },
      });
      expect(assignments).toEqual([{ role: 'PANCHAYAT_ADMIN', scopeKey: `PANCHAYAT:${geo.gpId}` }]);
    });
  });

  describe('when no file scanner is configured (production without one)', () => {
    let closed: NestExpressApplication;
    afterAll(async () => {
      await closed.close();
    });

    it('refuses uploads with 503 and stores nothing, while the rest of the profile works', async () => {
      closed = await createTestApp({ STORAGE_LOCAL_DIR: storageDir, FILE_SCANNER: null });
      const person = await signIn(closed);
      const disk = storedFiles();
      const res = await request(closed.getHttpServer())
        .put('/api/v1/citizen/me/photo')
        .set(auth(person))
        .attach('photo', await image('jpeg'), 'photo.jpg')
        .expect(503);
      expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect(storedFiles()).toEqual(disk);
      await request(closed.getHttpServer())
        .patch('/api/v1/citizen/me')
        .set(auth(person))
        .send({ pinCode: '380001' })
        .expect(200);
    });
  });
});
