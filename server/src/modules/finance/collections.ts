import { createHash } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { Prisma } from '../../generated/prisma/client';
import { type ContentStatus, type PublicationStatus } from '../../generated/prisma/enums';
import { type Tx } from '../../infrastructure/prisma/actor-transaction';
import { type PrismaService } from '../../infrastructure/prisma/prisma.service';

/**
 * The seven finance record types that share the posting workflow (DESIGN §6.1). One registry, so workflow,
 * history, reversal and publication code is written once for all of them.
 */
export const COLLECTIONS = [
  'allocations',
  'releases',
  'receipts',
  'expenses',
  'transfers',
  'opening-balances',
  'year-closings',
] as const;
export type Collection = (typeof COLLECTIONS)[number];

export interface CollectionSpec {
  model:
    | 'fundAllocation'
    | 'fundRelease'
    | 'revenueReceipt'
    | 'expense'
    | 'fundTransfer'
    | 'fundAccountOpeningBalance'
    | 'financialYearClosing';
  /** Table name: entityType of verification records and audit logs. */
  table: string;
  label: string;
  /** Cash-basis date of the entry (D2, D9); null for sanctions, opening balances and closings. */
  dateField: 'receivedOn' | 'paymentDate' | 'transferredOn' | null;
  accountFields: string[];
  /** Permission to create, edit and submit. */
  createPermission: string;
  /** Extra permission needed to post (besides finance.post). */
  postPermission?: string;
  reversible: boolean;
  softDelete: boolean;
}

export const SPECS: Record<Collection, CollectionSpec> = {
  allocations: {
    model: 'fundAllocation',
    table: 'fund_allocations',
    label: 'Allocation',
    dateField: null,
    accountFields: [],
    createPermission: 'finance.create',
    reversible: true,
    softDelete: true,
  },
  releases: {
    model: 'fundRelease',
    table: 'fund_releases',
    label: 'Grant release',
    dateField: 'receivedOn',
    accountFields: ['fundAccountId'],
    createPermission: 'finance.create',
    reversible: true,
    softDelete: true,
  },
  receipts: {
    model: 'revenueReceipt',
    table: 'revenue_receipts',
    label: 'Revenue receipt',
    dateField: 'receivedOn',
    accountFields: ['fundAccountId'],
    createPermission: 'finance.create',
    reversible: true,
    softDelete: true,
  },
  expenses: {
    model: 'expense',
    table: 'expenses',
    label: 'Expense',
    dateField: 'paymentDate',
    accountFields: ['fundAccountId'],
    createPermission: 'finance.create',
    reversible: true,
    softDelete: true,
  },
  transfers: {
    model: 'fundTransfer',
    table: 'fund_transfers',
    label: 'Fund transfer',
    dateField: 'transferredOn',
    accountFields: ['fromFundAccountId', 'toFundAccountId'],
    createPermission: 'finance.transfer',
    reversible: true,
    softDelete: true,
  },
  'opening-balances': {
    model: 'fundAccountOpeningBalance',
    table: 'fund_account_opening_balances',
    label: 'Opening balance',
    dateField: null,
    accountFields: ['fundAccountId'],
    createPermission: 'finance.create',
    reversible: false,
    softDelete: false,
  },
  'year-closings': {
    model: 'financialYearClosing',
    table: 'financial_year_closings',
    label: 'Year closing',
    dateField: null,
    accountFields: [],
    createPermission: 'finance.year.close',
    postPermission: 'finance.year.close',
    reversible: false,
    softDelete: false,
  },
};

export function specOf(collection: string): CollectionSpec & { collection: Collection } {
  if (!(COLLECTIONS as readonly string[]).includes(collection)) {
    throw AppException.notFound('Finance collection');
  }
  return { ...SPECS[collection as Collection], collection: collection as Collection };
}

/** Columns every workflow record has. */
export type EntryRow = Record<string, unknown> & {
  id: string;
  gramPanchayatId: string;
  postingStatus: ContentStatus;
  publicationStatus: PublicationStatus;
  entryType?: 'ORIGINAL' | 'REVERSAL' | 'ADJUSTMENT';
  deletedAt?: Date | null;
};

/** The subset of a Prisma model delegate the generic workflow code uses. */
export interface EntryDelegate {
  findUnique(args: { where: { id: string } }): Promise<EntryRow | null>;
  findFirst(args: { where: Record<string, unknown> }): Promise<EntryRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, 'asc' | 'desc'>[];
    skip?: number;
    take?: number;
  }): Promise<EntryRow[]>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<EntryRow>;
  create(args: { data: Record<string, unknown> }): Promise<EntryRow>;
}

export function delegateOf(client: Tx | PrismaService, collection: Collection): EntryDelegate {
  return client[SPECS[collection].model];
}

const DATE_ONLY = new Set([
  'receivedOn',
  'releasedOn',
  'paymentDate',
  'transferredOn',
  'invoiceDate',
  'periodStart',
  'periodEnd',
  'orderDate',
  'openedOn',
  'closedOn',
  'entryDate',
]);

/** API form of a row: money as 2-decimal strings, dates as YYYY-MM-DD, timestamps ISO, big ints as strings. */
export function toApi<T>(value: T): unknown {
  return serialize(value, undefined);
}

function serialize(value: unknown, key: string | undefined): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (Prisma.Decimal.isDecimal(value)) return value.toFixed(2);
  if (value instanceof Date)
    return key && DATE_ONLY.has(key) ? value.toISOString().slice(0, 10) : value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map((v) => serialize(v, undefined));
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, serialize(v, k)]),
    );
  }
  return value;
}

/** SHA-256 of the canonical JSON of a record (sorted keys): proves what was approved / posted. */
export function snapshotHash(row: Record<string, unknown>): string {
  const canonical = (v: unknown): unknown => {
    const s = serialize(v, undefined);
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      return Object.fromEntries(
        Object.keys(s)
          .sort()
          .map((k) => [k, canonical((s as Record<string, unknown>)[k])]),
      );
    }
    return s;
  };
  return createHash('sha256')
    .update(JSON.stringify(canonical(row)))
    .digest('hex');
}

export function transitionInvalid(message: string, details?: Record<string, unknown>): AppException {
  return new AppException(HttpStatus.CONFLICT, ErrorCode.WORKFLOW_TRANSITION_INVALID, message, details);
}
