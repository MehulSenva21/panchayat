import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { AppConfigService } from '../../config/app-config.service';
import { Prisma } from '../../generated/prisma/client';
import { type Tx } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { OBJECT_STORAGE, type ObjectStorage } from '../../infrastructure/storage/object-storage';
import { AuditService } from '../audit/audit.service';
import { sanitizeProfilePhoto } from './image-checks';

/**
 * One image attached to a record (a department logo, an officer's photo). Identifiers come only
 * from this table, never from a request.
 */
const SLOTS = {
  'department-logo': {
    table: 'departments',
    column: 'logoFileId',
    prefix: 'department-logos',
    fileName: 'department-logo.webp',
    entityType: 'Department',
    action: 'departments.logo',
  },
  'officer-photo': {
    table: 'department_officers',
    column: 'photoFileId',
    prefix: 'officer-photos',
    fileName: 'officer-photo.webp',
    entityType: 'DepartmentOfficer',
    action: 'department-officers.photo',
  },
} as const;

export type ImageSlot = keyof typeof SLOTS;

/** What multer hands over (memory storage). The client's file name and type are never used. */
export interface UploadedImage {
  buffer: Buffer;
  size: number;
}

/**
 * Stores, replaces, removes and reads the image of a record. Same handling as profile photos: the
 * bytes are checked and re-encoded to WebP (image-checks.ts), kept under a random key as a PRIVATE,
 * CLEAN file (through the configured scanner; none in production yet, so uploads answer 503), the
 * previous image is soft-deleted in the same transaction and its bytes removed after the commit.
 * The caller checks that the actor may change the record; the database checks the file (live,
 * private, clean WebP) and keeps it from being deleted or published while in use.
 */
@Injectable()
export class RecordImageService {
  private readonly logger = new Logger(RecordImageService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async replace(
    actorId: string,
    slot: ImageSlot,
    recordId: string,
    file: UploadedImage | undefined,
    meta: RequestMeta,
  ): Promise<void> {
    const s = SLOTS[slot];
    const scanner = this.config.get('FILE_SCANNER');
    if (!scanner) {
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCode.SERVICE_UNAVAILABLE,
        'Image uploads are not available yet',
      );
    }
    if (!file || file.size === 0) {
      throw AppException.badRequest('Attach the image as the "image" field of a multipart form');
    }
    const image = await sanitizeProfilePhoto(file.buffer);
    const key = `${s.prefix}/${randomUUID()}.webp`;
    await this.storage.put(key, image.bytes);

    let previousKey: string | null;
    try {
      previousKey = await this.prisma.$transaction(async (tx) => {
        await this.setContext(tx, actorId, meta, scanner, `${slot} from ${image.sourceType}`);
        const previous = await this.lockCurrent(tx, slot, recordId);
        const created = await tx.fileObject.create({
          data: {
            storageKey: key,
            originalName: s.fileName,
            mimeType: 'image/webp',
            sizeBytes: image.bytes.length,
            sha256: createHash('sha256').update(image.bytes).digest('hex'),
            visibility: 'PRIVATE',
            scanStatus: 'CLEAN',
            scannedAt: new Date(),
            uploadedById: actorId,
            metadata: { width: image.width, height: image.height, purpose: slot },
          },
          select: { id: true },
        });
        await this.setFile(tx, slot, recordId, created.id);
        if (previous)
          await tx.fileObject.update({ where: { id: previous.id }, data: { deletedAt: new Date() } });
        await this.audit.record(
          {
            actorId,
            action: `${s.action}-${previous ? 'replace' : 'add'}`,
            entityType: s.entityType,
            entityId: recordId,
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

  /** Removes the image; succeeds when there is none. */
  async remove(actorId: string, slot: ImageSlot, recordId: string, meta: RequestMeta): Promise<void> {
    const s = SLOTS[slot];
    const removedKey = await this.prisma.$transaction(async (tx) => {
      await this.setContext(tx, actorId, meta);
      const current = await this.lockCurrent(tx, slot, recordId);
      if (!current) return null;
      await this.setFile(tx, slot, recordId, null);
      await tx.fileObject.update({ where: { id: current.id }, data: { deletedAt: new Date() } });
      await this.audit.record(
        {
          actorId,
          action: `${s.action}-remove`,
          entityType: s.entityType,
          entityId: recordId,
          changes: { fileId: current.id },
        },
        meta,
        tx,
      );
      return current.storageKey;
    });
    if (removedKey) await this.removeBytes(removedKey);
  }

  /** The record's image, or null. Only CLEAN, live files are returned. */
  async read(slot: ImageSlot, recordId: string): Promise<{ bytes: Buffer; etag: string } | null> {
    const s = SLOTS[slot];
    const rows = await this.prisma.$queryRaw<{ storageKey: string; sha256: string }[]>`
      SELECT f."storageKey", f.sha256 FROM ${Prisma.raw(`"${s.table}"`)} r
        JOIN files f ON f.id = r.${Prisma.raw(`"${s.column}"`)}
       WHERE r.id = ${recordId}::uuid AND f."scanStatus" = 'CLEAN' AND f."deletedAt" IS NULL`;
    const file = rows[0];
    if (!file) return null;
    const bytes = await this.storage.get(file.storageKey);
    if (!bytes) {
      this.logger.error(`A ${slot} is recorded but its bytes are missing from storage`);
      return null;
    }
    return { bytes, etag: `"${file.sha256}"` };
  }

  /** Locks the record (concurrent uploads apply one after the other) and returns its current image. */
  private async lockCurrent(
    tx: Tx,
    slot: ImageSlot,
    recordId: string,
  ): Promise<{ id: string; storageKey: string } | null> {
    const s = SLOTS[slot];
    // Lock first, then read in a separate statement (see ProfilePhotoService.lockCurrent).
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM ${Prisma.raw(`"${s.table}"`)} WHERE id = ${recordId}::uuid FOR UPDATE`;
    if (locked.length === 0)
      throw AppException.notFound(s.entityType === 'Department' ? 'Department' : 'Officer');
    const rows = await tx.$queryRaw<{ id: string; storageKey: string }[]>`
      SELECT f.id, f."storageKey" FROM ${Prisma.raw(`"${s.table}"`)} r
        JOIN files f ON f.id = r.${Prisma.raw(`"${s.column}"`)}
       WHERE r.id = ${recordId}::uuid`;
    return rows[0] ?? null;
  }

  private async setFile(tx: Tx, slot: ImageSlot, recordId: string, fileId: string | null): Promise<void> {
    const s = SLOTS[slot];
    await tx.$executeRaw`
      UPDATE ${Prisma.raw(`"${s.table}"`)} SET ${Prisma.raw(`"${s.column}"`)} = ${fileId}::uuid, "updatedAt" = now()
       WHERE id = ${recordId}::uuid`;
  }

  private async removeBytes(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(`Could not delete stored bytes of a removed file: ${(error as Error).name}`);
    }
  }

  private async setContext(
    tx: Tx,
    actorId: string,
    meta: RequestMeta,
    engine = '',
    detail = '',
  ): Promise<void> {
    await tx.$queryRaw`SELECT set_config('app.actor_id', ${actorId}, true),
                              set_config('app.request_id', ${meta.requestId ?? ''}, true),
                              set_config('app.scan_engine', ${engine}, true),
                              set_config('app.scan_detail', ${detail}, true)`;
  }
}
