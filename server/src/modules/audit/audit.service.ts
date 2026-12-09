import { Global, Injectable, Module } from '@nestjs/common';
import { type RequestMeta } from '../../common/auth/principal';
import { type Prisma } from '../../generated/prisma/client';
import { type Tx } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';

export interface AuditEntry {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  gramPanchayatId?: string | null;
  /** { before, after } of the changed fields; never phone numbers, OTPs or tokens. */
  changes?: Prisma.InputJsonValue;
}

/**
 * Writes application events to the append-only, hash-chained audit log. Role and permission
 * changes are also recorded by database triggers; this covers everything else (sign-in, profile
 * changes, account deletion ...).
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry, meta: RequestMeta = {}, tx?: Tx): Promise<void> {
    await (tx ?? this.prisma).auditLog.create({
      data: {
        actorId: entry.actorId ?? null,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        gramPanchayatId: entry.gramPanchayatId ?? null,
        changes: entry.changes,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
      },
    });
  }
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
