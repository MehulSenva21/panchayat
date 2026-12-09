import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { AppConfigService } from '../../config/app-config.service';
import { type Tx } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { OBJECT_STORAGE, type ObjectStorage } from '../../infrastructure/storage/object-storage';
import { AuditService } from '../audit/audit.service';
import { sanitizeProfilePhoto } from '../files/image-checks';

/** What multer hands over (memory storage). The client's file name and type are never used. */
export interface UploadedPhoto {
  buffer: Buffer;
  size: number;
}

/**
 * The signed-in person's own profile photo. There is no user id in any of these operations: the
 * photo always belongs to the principal, so one account can never touch another's photo.
 *
 * Upload: the bytes are checked and re-encoded (image-checks.ts), stored under a random key, and
 * recorded as a PRIVATE file whose scan status is CLEAN through the configured scanner ("basic",
 * development and test only). The previous photo is unlinked and soft-deleted in the same
 * transaction, and its bytes removed after the commit. Database rules (users_avatar_check,
 * files_avatar_guard) refuse any photo that is not the owner's live, private, clean WebP.
 */
@Injectable()
export class ProfilePhotoService {
  private readonly logger = new Logger(ProfilePhotoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async upload(principal: Principal, file: UploadedPhoto | undefined, meta: RequestMeta): Promise<void> {
    const scanner = this.config.get('FILE_SCANNER');
    if (!scanner) {
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCode.SERVICE_UNAVAILABLE,
        'Photo uploads are not available yet',
      );
    }
    if (!file || file.size === 0) {
      throw AppException.badRequest('Attach the photo as the "photo" field of a multipart form');
    }
    const photo = await sanitizeProfilePhoto(file.buffer);
    const key = `avatars/${randomUUID()}.webp`;
    await this.storage.put(key, photo.bytes);

    let previousKey: string | null;
    try {
      previousKey = await this.prisma.$transaction(async (tx) => {
        await this.setContext(tx, principal.userId, meta, scanner, `profile photo from ${photo.sourceType}`);
        const previous = await this.lockCurrent(tx, principal.userId);
        const created = await tx.fileObject.create({
          data: {
            storageKey: key,
            originalName: 'profile-photo.webp',
            mimeType: 'image/webp',
            sizeBytes: photo.bytes.length,
            sha256: createHash('sha256').update(photo.bytes).digest('hex'),
            visibility: 'PRIVATE',
            scanStatus: 'CLEAN',
            scannedAt: new Date(),
            uploadedById: principal.userId,
            metadata: { width: photo.width, height: photo.height, purpose: 'profile-photo' },
          },
          select: { id: true },
        });
        await tx.user.update({ where: { id: principal.userId }, data: { avatarFileId: created.id } });
        if (previous)
          await tx.fileObject.update({ where: { id: previous.id }, data: { deletedAt: new Date() } });
        await this.audit.record(
          {
            actorId: principal.userId,
            action: previous ? 'users.photo-replace' : 'users.photo-add',
            entityType: 'User',
            entityId: principal.userId,
            changes: { fileId: created.id, previousFileId: previous?.id ?? null },
          },
          meta,
          tx,
        );
        return previous?.storageKey ?? null;
      });
    } catch (error) {
      await this.removeBytes(key);
      throw error;
    }
    if (previousKey) await this.removeBytes(previousKey);
  }

  /** Removes the photo; succeeds when there is none (idempotent). */
  async remove(principal: Principal, meta: RequestMeta): Promise<void> {
    const removedKey = await this.prisma.$transaction(async (tx) => {
      await this.setContext(tx, principal.userId, meta);
      const removed = await this.detach(tx, principal.userId);
      if (removed) {
        await this.audit.record(
          {
            actorId: principal.userId,
            action: 'users.photo-remove',
            entityType: 'User',
            entityId: principal.userId,
            changes: { fileId: removed.id },
          },
          meta,
          tx,
        );
      }
      return removed?.storageKey ?? null;
    });
    if (removedKey) await this.removeBytes(removedKey);
  }

  /** The owner's photo, or null. Only CLEAN, live files are ever returned. */
  async read(userId: string): Promise<{ bytes: Buffer; etag: string } | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        avatarFile: { select: { storageKey: true, sha256: true, scanStatus: true, deletedAt: true } },
      },
    });
    const file = user?.avatarFile;
    if (!file || file.scanStatus !== 'CLEAN' || file.deletedAt) return null;
    const bytes = await this.storage.get(file.storageKey);
    if (!bytes) {
      this.logger.error('A profile photo is recorded but its bytes are missing from storage');
      return null;
    }
    return { bytes, etag: `"${file.sha256}"` };
  }

  /**
   * Unlinks and soft-deletes the current photo inside `tx` (erasure uses this too) and returns it;
   * the caller removes the bytes with removeBytes() after the commit.
   */
  async detach(tx: Tx, userId: string): Promise<{ id: string; storageKey: string } | null> {
    const current = await this.lockCurrent(tx, userId);
    if (!current) return null;
    await tx.user.update({ where: { id: userId }, data: { avatarFileId: null } });
    await tx.fileObject.update({ where: { id: current.id }, data: { deletedAt: new Date() } });
    return current;
  }

  /** Deletes stored bytes; a failure leaves an orphan for cleanup, never a broken profile. */
  async removeBytes(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(`Could not delete stored bytes of a removed file: ${(error as Error).name}`);
    }
  }

  /** Locks the user row (concurrent uploads apply one after the other) and returns the current photo. */
  private async lockCurrent(tx: Tx, userId: string): Promise<{ id: string; storageKey: string } | null> {
    // Lock first, then read in a separate statement: a waiting `SELECT ... JOIN ... FOR UPDATE`
    // re-checks only the locked row and would keep the join result from before the other upload.
    await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    const user = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { avatarFile: { select: { id: true, storageKey: true } } },
    });
    return user.avatarFile;
  }

  private async setContext(
    tx: Tx,
    userId: string,
    meta: RequestMeta,
    engine = '',
    detail = '',
  ): Promise<void> {
    await tx.$queryRaw`SELECT set_config('app.actor_id', ${userId}, true),
                              set_config('app.request_id', ${meta.requestId ?? ''}, true),
                              set_config('app.scan_engine', ${engine}, true),
                              set_config('app.scan_detail', ${detail}, true)`;
  }
}
