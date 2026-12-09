import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { paginate } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type Tx, withActor } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { type EffectivePermissions } from '../access/effective-permissions';
import { type Place } from '../access/scope';
import { AuditService } from '../audit/audit.service';
import { type Collection, delegateOf, type EntryRow, specOf, toApi, transitionInvalid } from './collections';
import {
  type CreateExpenseDto,
  type CreateReceiptDto,
  type CreateReleaseDto,
  type CreateTransferDto,
  type EntryListQueryDto,
  type ReversalDto,
} from './dto/entries.dto';
import { fyEnd, fyStart, indianFinancialYear, toDbDate } from './fiscal';
import { FinanceAccessService } from './finance-access.service';

const DATE_FIELDS = new Set([
  'receivedOn',
  'releasedOn',
  'paymentDate',
  'transferredOn',
  'invoiceDate',
  'periodStart',
  'periodEnd',
  'orderDate',
]);

/** Columns a REVERSAL copies from its original (the DB checks the mirror, finance_check_reversal). */
const REVERSAL_COPY: Record<'allocations' | 'releases' | 'receipts' | 'expenses' | 'transfers', string[]> = {
  allocations: [
    'financialYear',
    'fundSourceId',
    'schemeId',
    'sanctionedAmount',
    'orderNumber',
    'orderDate',
    'purpose',
  ],
  releases: [
    'allocationId',
    'fundAccountId',
    'installmentNumber',
    'amount',
    'releasedOn',
    'receivedOn',
    'transactionReference',
  ],
  receipts: [
    'financialYear',
    'revenueType',
    'fundSourceId',
    'accountHeadId',
    'fundAccountId',
    'schemeId',
    'amount',
    'receivedOn',
    'periodStart',
    'periodEnd',
    'referenceNumber',
    'description',
  ],
  expenses: [
    'financialYear',
    'categoryId',
    'legacyCategory',
    'fundAccountId',
    'fundSourceId',
    'schemeId',
    'accountHeadId',
    'projectId',
    'budgetLineId',
    'description',
    'amount',
    'paymentDate',
    'paymentMode',
    'invoiceDate',
    'invoiceNumber',
    'voucherNumber',
    'transactionReference',
    'payeeName',
  ],
  transfers: [
    'fromFundAccountId',
    'toFundAccountId',
    'amount',
    'transferredOn',
    'financialYear',
    'transactionReference',
    'description',
  ],
};

const EVIDENCE_FIELD: Partial<Record<Collection, string>> = {
  allocations: 'documentFileId',
  releases: 'documentFileId',
  receipts: 'documentFileId',
  expenses: 'billFileId',
  transfers: 'documentFileId',
};

type EntryDto = Record<string, unknown>;

/**
 * Entry of finance records as DRAFTs, edits and soft deletion of drafts, reversals and adjustments, lists, history
 * and bulk publication. Money rules are not re-implemented here: the database checks them (DESIGN §4) and the
 * exception filter turns its rule codes into API errors.
 */
@Injectable()
export class FinanceEntriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: FinanceAccessService,
    private readonly audit: AuditService,
  ) {}

  // ----- create -----

  async create(
    actor: Principal,
    permissions: EffectivePermissions,
    collection: Collection,
    dto: EntryDto,
    meta: RequestMeta,
  ): Promise<unknown> {
    const spec = specOf(collection);
    let gramPanchayatId = dto.gramPanchayatId as string | undefined;
    if (collection === 'releases') {
      const allocation = await this.prisma.fundAllocation.findFirst({
        where: { id: (dto as unknown as CreateReleaseDto).allocationId, deletedAt: null },
        select: { gramPanchayatId: true },
      });
      if (!allocation) throw AppException.notFound('Allocation');
      gramPanchayatId = allocation.gramPanchayatId;
    }
    if (!gramPanchayatId) throw AppException.badRequest('gramPanchayatId is required');
    const place = await this.access.assertPanchayat(permissions, spec.createPermission, gramPanchayatId);
    await this.access.assertAccounts(
      actor.userId,
      permissions,
      spec.createPermission,
      place,
      spec.accountFields.map((f) => dto[f] as string | undefined),
    );

    const data = this.buildCreateData(collection, dto);
    data.gramPanchayatId = gramPanchayatId;
    data.createdById = actor.userId;

    const row = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      delegateOf(tx, collection).create({ data }),
    );
    return toApi(row);
  }

  private buildCreateData(collection: Collection, dto: EntryDto): Record<string, unknown> {
    const data = this.convert(dto);
    switch (collection) {
      case 'allocations':
        return data;
      case 'releases':
        return data;
      case 'receipts': {
        const d = dto as unknown as CreateReceiptDto;
        data.financialYear = indianFinancialYear(d.receivedOn);
        data.periodStart = toDbDate(d.periodStart ?? d.receivedOn);
        data.periodEnd = toDbDate(d.periodEnd ?? d.receivedOn);
        return data;
      }
      case 'expenses': {
        const d = dto as unknown as CreateExpenseDto;
        this.assertText(d.description, 'description');
        data.financialYear = indianFinancialYear(d.paymentDate);
        return data;
      }
      case 'transfers': {
        const d = dto as unknown as CreateTransferDto;
        if (d.fromFundAccountId === d.toFundAccountId) {
          throw AppException.badRequest(
            'A transfer needs two different fund accounts',
            undefined,
            ErrorCode.VALIDATION_FAILED,
          );
        }
        data.financialYear = indianFinancialYear(d.transferredOn);
        return data;
      }
      default:
        throw AppException.notFound('Finance collection');
    }
  }

  /** DTO values to column values: dates to Date, the rest unchanged; undefined dropped. */
  private convert(dto: EntryDto): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(dto)) {
      if (value === undefined || key === 'gramPanchayatId') continue;
      out[key] = DATE_FIELDS.has(key) && typeof value === 'string' ? toDbDate(value) : value;
    }
    if (out.description !== undefined) out.description = { ...(out.description as object) };
    if (out.purpose !== undefined) out.purpose = { ...(out.purpose as object) };
    return out;
  }

  private assertText(text: { en?: string; gu?: string } | undefined, field: string): void {
    if (!text || (!text.en?.trim() && !text.gu?.trim())) {
      throw AppException.badRequest(
        `${field} needs text in at least one language`,
        undefined,
        ErrorCode.VALIDATION_FAILED,
      );
    }
  }

  // ----- drafts -----

  async update(
    actor: Principal,
    permissions: EffectivePermissions,
    collection: Collection,
    id: string,
    dto: EntryDto,
    meta: RequestMeta,
  ): Promise<unknown> {
    const spec = specOf(collection);
    const row = await this.loadDraft(collection, id);
    const place = await this.access.assertPanchayat(permissions, spec.createPermission, row.gramPanchayatId);
    const accounts = spec.accountFields.flatMap((f) => [row[f] as string, dto[f] as string | undefined]);
    await this.access.assertAccounts(actor.userId, permissions, spec.createPermission, place, accounts);

    const data = this.convert(dto);
    if (collection === 'expenses' && dto.description !== undefined) {
      this.assertText(dto.description as { en?: string }, 'description');
    }
    if (spec.dateField && typeof dto[spec.dateField] === 'string' && collection !== 'releases') {
      data.financialYear = indianFinancialYear(dto[spec.dateField] as string);
    }
    if (
      collection === 'transfers' &&
      (dto.fromFundAccountId ?? row.fromFundAccountId) === (dto.toFundAccountId ?? row.toFundAccountId)
    ) {
      throw AppException.badRequest(
        'A transfer needs two different fund accounts',
        undefined,
        ErrorCode.VALIDATION_FAILED,
      );
    }
    const updated = await withActor(
      this.prisma,
      { actorId: actor.userId, requestId: meta.requestId },
      async (tx) => {
        const { count } = await delegateOf(tx, collection).updateMany({
          where: { id, postingStatus: 'DRAFT', deletedAt: null },
          data,
        });
        if (count === 0) throw transitionInvalid(`Only a draft ${spec.label.toLowerCase()} can be edited`);
        return delegateOf(tx, collection).findUnique({ where: { id } });
      },
    );
    return toApi(updated);
  }

  /** Drafts are soft-deleted (deletedAt); nothing posted is ever deleted. */
  async remove(
    actor: Principal,
    permissions: EffectivePermissions,
    collection: Collection,
    id: string,
    meta: RequestMeta,
  ): Promise<void> {
    const spec = specOf(collection);
    if (!spec.softDelete) {
      throw transitionInvalid(`${spec.label} drafts are kept; edit them or create a new version instead`);
    }
    const row = await this.loadDraft(collection, id);
    const place = await this.access.assertPanchayat(permissions, spec.createPermission, row.gramPanchayatId);
    await this.access.assertAccounts(
      actor.userId,
      permissions,
      spec.createPermission,
      place,
      spec.accountFields.map((f) => row[f] as string),
    );
    await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, async (tx) => {
      const { count } = await delegateOf(tx, collection).updateMany({
        where: { id, postingStatus: 'DRAFT', deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (count === 0) throw transitionInvalid(`Only a draft ${spec.label.toLowerCase()} can be deleted`);
    });
  }

  private async loadDraft(collection: Collection, id: string): Promise<EntryRow> {
    const spec = specOf(collection);
    const row = await delegateOf(this.prisma, collection).findUnique({ where: { id } });
    if (!row || (spec.softDelete && row.deletedAt)) throw AppException.notFound(spec.label);
    if (row.postingStatus === 'POSTED') {
      throw new AppException(
        HttpStatus.CONFLICT,
        ErrorCode.ENTRY_POSTED_IMMUTABLE,
        'This entry is posted and cannot be changed. Record a reversal or an adjustment instead.',
      );
    }
    if (row.postingStatus !== 'DRAFT') {
      throw transitionInvalid(
        `${spec.label} is ${row.postingStatus}; only drafts can be changed (reject it first)`,
        {
          postingStatus: row.postingStatus,
        },
      );
    }
    return row;
  }

  // ----- reversal -----

  async reverse(
    actor: Principal,
    permissions: EffectivePermissions,
    collection: Collection,
    id: string,
    dto: ReversalDto,
    meta: RequestMeta,
  ): Promise<unknown> {
    const spec = specOf(collection);
    if (!spec.reversible)
      throw transitionInvalid(`${spec.label} records are corrected by a new version, not reversed`);
    const original = await delegateOf(this.prisma, collection).findUnique({ where: { id } });
    if (!original || original.deletedAt) throw AppException.notFound(spec.label);
    const place = await this.access.assertPanchayat(
      permissions,
      spec.createPermission,
      original.gramPanchayatId,
    );
    await this.access.assertAccounts(
      actor.userId,
      permissions,
      spec.createPermission,
      place,
      spec.accountFields.map((f) => original[f] as string),
    );
    const invalid = (message: string) =>
      new AppException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        ErrorCode.REVERSAL_INVALID,
        `Invalid reversal: ${message}`,
      );
    if (original.postingStatus !== 'POSTED')
      throw invalid('only a posted entry can be reversed; edit the draft instead');
    if (original.entryType === 'REVERSAL') throw invalid('a reversal cannot itself be reversed');

    const copy = Object.fromEntries(
      REVERSAL_COPY[collection as keyof typeof REVERSAL_COPY]
        .filter((f) => original[f] !== null && original[f] !== undefined)
        .map((f) => [f, original[f]]),
    );
    const evidence = EVIDENCE_FIELD[collection];
    const row = await withActor(
      this.prisma,
      { actorId: actor.userId, requestId: meta.requestId },
      async (tx) => {
        const delegate = delegateOf(tx, collection);
        const existing = await delegate.findFirst({ where: { reversalOfId: id } });
        if (existing && !existing.deletedAt) {
          throw invalid('this entry already has a reversal');
        }
        const fields = {
          correctionReason: dto.reason,
          ...(evidence && dto.documentFileId ? { [evidence]: dto.documentFileId } : {}),
        };
        if (existing) {
          // A deleted reversal draft is restored (one reversal per entry; nothing is hard-deleted).
          return delegate.update({ where: { id: existing.id }, data: { ...fields, deletedAt: null } });
        }
        return delegate.create({
          data: {
            ...copy,
            ...fields,
            gramPanchayatId: original.gramPanchayatId,
            entryType: 'REVERSAL',
            reversalOfId: id,
            createdById: actor.userId,
          },
        });
      },
    );
    return toApi(row);
  }

  // ----- reads -----

  async get(
    actor: Principal,
    permissions: EffectivePermissions,
    collection: Collection,
    id: string,
  ): Promise<unknown> {
    const spec = specOf(collection);
    const row = await delegateOf(this.prisma, collection).findUnique({ where: { id } });
    if (!row || (spec.softDelete && row.deletedAt)) throw AppException.notFound(spec.label);
    await this.assertRead(actor, permissions, spec.accountFields, row);
    const reversal = spec.reversible
      ? await delegateOf(this.prisma, collection).findFirst({ where: { reversalOfId: id, deletedAt: null } })
      : null;
    return toApi({
      ...row,
      reversal: reversal ? { id: reversal.id, postingStatus: reversal.postingStatus } : null,
    });
  }

  async list(
    actor: Principal,
    permissions: EffectivePermissions,
    collection: Collection,
    query: EntryListQueryDto,
  ): Promise<unknown> {
    const spec = specOf(collection);
    const place = await this.access.assertPanchayat(permissions, 'finance.read', query.gramPanchayatId);
    const limit = await this.access.accountLimit(actor.userId, permissions, 'finance.read', place);
    const where: Record<string, unknown> = { gramPanchayatId: query.gramPanchayatId };
    const and: Record<string, unknown>[] = [];
    if (spec.softDelete) where.deletedAt = null;
    if (query.postingStatus) where.postingStatus = query.postingStatus;
    if (query.publicationStatus) where.publicationStatus = query.publicationStatus;
    if (query.entryType && collection !== 'opening-balances' && collection !== 'year-closings') {
      where.entryType = query.entryType;
    }
    if (query.financialYear) {
      if (collection === 'releases') {
        where.receivedOn = {
          gte: toDbDate(fyStart(query.financialYear)),
          lte: toDbDate(fyEnd(query.financialYear)),
        };
      } else {
        where.financialYear = query.financialYear;
      }
    }
    if (query.fundAccountId && spec.accountFields.length > 0) {
      and.push({ OR: spec.accountFields.map((f) => ({ [f]: query.fundAccountId })) });
    }
    if (!limit.all && spec.accountFields.length > 0) {
      and.push({ OR: spec.accountFields.map((f) => ({ [f]: { in: [...limit.ids] } })) });
    }
    if (and.length > 0) where.AND = and;
    const delegate = delegateOf(this.prisma, collection);
    const [rows, total] = await Promise.all([
      delegate.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.take,
      }),
      delegate.count({ where }),
    ]);
    return paginate(toApi(rows) as unknown[], total, query);
  }

  /** Workflow steps (verification records) and every change recorded in the audit log for one entry. */
  async history(
    actor: Principal,
    permissions: EffectivePermissions,
    collection: Collection,
    id: string,
  ): Promise<unknown> {
    const spec = specOf(collection);
    const row = await delegateOf(this.prisma, collection).findUnique({ where: { id } });
    if (!row) throw AppException.notFound(spec.label);
    await this.assertRead(actor, permissions, spec.accountFields, row);
    const [workflow, audit, publicationBatches] = await Promise.all([
      this.prisma.verificationRecord.findMany({
        where: { entityType: spec.table, entityId: id },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          action: true,
          fromStatus: true,
          toStatus: true,
          actorId: true,
          actorRole: true,
          actorScopeLevel: true,
          comment: true,
          snapshotHash: true,
          requestId: true,
          createdAt: true,
        },
      }),
      this.prisma.auditLog.findMany({
        where: { entityType: spec.table, entityId: id },
        orderBy: { id: 'asc' },
        select: { id: true, action: true, actorId: true, requestId: true, changes: true, createdAt: true },
      }),
      this.publicationBatches(spec.table, id),
    ]);
    return toApi({ entityType: spec.table, entityId: id, workflow, audit, publicationBatches });
  }

  private async assertRead(
    actor: Principal,
    permissions: EffectivePermissions,
    accountFields: string[],
    row: EntryRow,
  ): Promise<Place> {
    const place = await this.access.assertPanchayat(permissions, 'finance.read', row.gramPanchayatId);
    const limit = await this.access.accountLimit(actor.userId, permissions, 'finance.read', place);
    if (
      !limit.all &&
      accountFields.length > 0 &&
      !accountFields.some((f) => limit.ids.has(row[f] as string))
    ) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.FUND_ACCOUNT_NOT_PERMITTED,
        'You are not authorised to work with this fund account',
      );
    }
    return place;
  }

  // ----- bulk publication (D1) -----

  /**
   * Publishes every POSTED, unpublished entry of a Panchayat dated up to `through`. Never changes admin totals.
   * One batch: a `finance.publication` audit entry (entityId = batchId) lists the id of every record it published;
   * each record's own row-level audit entry (database trigger) carries the same request id. An entry's history
   * shows the batches that published it.
   */
  async publishThrough(
    actor: Principal,
    permissions: EffectivePermissions,
    gramPanchayatId: string,
    through: string,
    meta: RequestMeta,
  ): Promise<{ batchId: string } & Record<PublicationKey, number>> {
    const place = await this.access.assertPanchayat(permissions, 'finance.publish', gramPanchayatId);
    const limit = await this.access.accountLimit(actor.userId, permissions, 'finance.publish', place);
    if (!limit.all) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.FUND_ACCOUNT_NOT_PERMITTED,
        'Bulk publication needs finance.publish for every fund account of the Panchayat',
      );
    }
    const day = toDbDate(through);
    const now = new Date();
    const batchId = randomUUID();
    const base = {
      gramPanchayatId,
      postingStatus: 'POSTED' as const,
      publicationStatus: 'UNPUBLISHED' as const,
    };
    const data = { publicationStatus: 'PUBLISHED' as const, publishedAt: now };
    const select = { id: true } as const;
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
    return withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, async (tx: Tx) => {
      const accounts = await tx.fundAccount.findMany({
        where: { gramPanchayatId },
        select: { id: true, firstFinancialYear: true },
      });
      const startedAccounts = accounts
        .filter((a) => fyStart(a.firstFinancialYear) <= through)
        .map((a) => a.id);
      const entryIds: Record<PublicationKey, string[]> = {
        openingBalances: ids(
          await tx.fundAccountOpeningBalance.updateManyAndReturn({
            where: { ...base, kind: 'INITIAL', fundAccountId: { in: startedAccounts } },
            data,
            select,
          }),
        ),
        allocations: ids(
          await tx.fundAllocation.updateManyAndReturn({
            where: { ...base, deletedAt: null, OR: [{ orderDate: { lte: day } }, { orderDate: null }] },
            data,
            select,
          }),
        ),
        releases: ids(
          await tx.fundRelease.updateManyAndReturn({
            where: { ...base, receivedOn: { lte: day } },
            data,
            select,
          }),
        ),
        receipts: ids(
          await tx.revenueReceipt.updateManyAndReturn({
            where: { ...base, receivedOn: { lte: day } },
            data,
            select,
          }),
        ),
        expenses: ids(
          await tx.expense.updateManyAndReturn({
            where: { ...base, paymentDate: { lte: day } },
            data,
            select,
          }),
        ),
        transfers: ids(
          await tx.fundTransfer.updateManyAndReturn({
            where: { ...base, transferredOn: { lte: day } },
            data,
            select,
          }),
        ),
      };
      const counts = Object.fromEntries(PUBLICATION_KEYS.map((k) => [k, entryIds[k].length])) as Record<
        PublicationKey,
        number
      >;
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'finance.publication',
          entityType: 'finance_publication',
          entityId: batchId,
          gramPanchayatId,
          changes: { batchId, through, publishedAt: now.toISOString(), counts, entryIds },
        },
        meta,
        tx,
      );
      return { batchId, ...counts };
    });
  }

  /**
   * Bulk publications that published this record: batches listing its id, and (for batches recorded before the
   * id lists) batches sharing a request id with one of the record's own audit entries.
   */
  private async publicationBatches(table: string, id: string) {
    const key = PUBLICATION_KEY_OF_TABLE[table];
    if (!key) return [];
    const rows = await this.prisma.$queryRaw<
      {
        id: bigint;
        entityId: string | null;
        actorId: string | null;
        requestId: string | null;
        changes: unknown;
        createdAt: Date;
      }[]
    >`
      SELECT b.id, b."entityId", b."actorId", b."requestId", b.changes, b."createdAt"
        FROM audit_logs b
       WHERE b.action = 'finance.publication'
         AND (b.changes -> 'entryIds' -> ${key}::text ? ${id}::text
              OR (b.changes -> 'entryIds' IS NULL AND b."requestId" IN (
                    SELECT r."requestId" FROM audit_logs r
                     WHERE r."entityType" = ${table}::text AND r."entityId" = ${id}::text AND r."requestId" IS NOT NULL)))
       ORDER BY b.id`;
    return rows.map((r) => {
      const changes = (r.changes ?? {}) as { batchId?: string; through?: string };
      return {
        auditId: r.id.toString(),
        batchId: changes.batchId ?? r.entityId ?? null,
        through: changes.through ?? null,
        actorId: r.actorId,
        requestId: r.requestId,
        createdAt: r.createdAt.toISOString(),
        matchedBy: (r.changes as { entryIds?: unknown } | null)?.entryIds ? 'ENTRY_ID' : 'REQUEST_ID',
      };
    });
  }
}

const PUBLICATION_KEYS = [
  'openingBalances',
  'allocations',
  'releases',
  'receipts',
  'expenses',
  'transfers',
] as const;
type PublicationKey = (typeof PUBLICATION_KEYS)[number];
const PUBLICATION_KEY_OF_TABLE: Record<string, PublicationKey> = {
  fund_account_opening_balances: 'openingBalances',
  fund_allocations: 'allocations',
  fund_releases: 'releases',
  revenue_receipts: 'receipts',
  expenses: 'expenses',
  fund_transfers: 'transfers',
};
