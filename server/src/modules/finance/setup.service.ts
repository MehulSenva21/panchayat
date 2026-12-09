import { HttpStatus, Injectable } from '@nestjs/common';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type LanguageCode, resolveLocalized } from '../../common/i18n/localized-text';
import { withActor } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { type EffectivePermissions } from '../access/effective-permissions';
import { toApi, transitionInvalid } from './collections';
import {
  type CategoryListQueryDto,
  type CloseFundAccountDto,
  type CreateCategoryDto,
  type CreateFundAccountDto,
  type CreateOpeningBalanceDto,
  type CreateYearClosingDto,
  type UpdateCategoryDto,
  type UpdateFundAccountDto,
} from './dto/setup.dto';
import { fyEnd, fyStart, isValidFinancialYear, previousFinancialYear, toDbDate } from './fiscal';
import { FinanceAccessService } from './finance-access.service';
import { dec, money } from './money';

const outOfScope = (what: string) =>
  new AppException(HttpStatus.FORBIDDEN, ErrorCode.OUT_OF_SCOPE, `You cannot ${what} at this scope`);

function assertFy(fy: string): void {
  if (!isValidFinancialYear(fy)) {
    throw AppException.badRequest(
      'financialYear must look like 2026-27',
      undefined,
      ErrorCode.VALIDATION_FAILED,
    );
  }
}

/**
 * Fund accounts and their statements, opening balances (D3), expense categories (D4), fund-account limits of role
 * assignments (D7) and year closings (D3). Balances come from the database functions over the posted rollup.
 */
@Injectable()
export class FinanceSetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: FinanceAccessService,
  ) {}

  // ----- fund accounts -----

  async listAccounts(
    actor: Principal,
    permissions: EffectivePermissions,
    gramPanchayatId: string,
    lang: LanguageCode,
  ) {
    const place = await this.access.assertPanchayat(permissions, 'finance.read', gramPanchayatId);
    const limit = await this.access.accountLimit(actor.userId, permissions, 'finance.read', place);
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        code: string;
        name: unknown;
        kind: string;
        bankName: string | null;
        accountNumberLast4: string | null;
        fundSourceId: string | null;
        schemeId: string | null;
        firstFinancialYear: string;
        status: string;
        openedOn: Date | null;
        closedOn: Date | null;
        displayOrder: number;
        balance: string;
        initialPosted: boolean;
      }[]
    >`
      SELECT a.id, a.code, a.name, a.kind::text, a."bankName", a."accountNumberLast4", a."fundSourceId", a."schemeId",
             a."firstFinancialYear", a.status::text, a."openedOn", a."closedOn", a."displayOrder",
             fund_account_min_balance_from(a.id, '9999-12-31')::text AS balance,
             EXISTS (SELECT 1 FROM fund_account_opening_balances o WHERE o."fundAccountId" = a.id AND o.kind = 'INITIAL'
                      AND o."postingStatus" = 'POSTED') AS "initialPosted"
        FROM fund_accounts a
       WHERE a."gramPanchayatId" = ${gramPanchayatId}::uuid
       ORDER BY a."displayOrder", a.code`;
    return rows
      .filter((r) => limit.all || limit.ids.has(r.id))
      .map((r) =>
        toApi({
          ...r,
          label: resolveLocalized(r.name, lang),
          isLegacy: r.kind === 'LEGACY',
          balance: money(r.balance),
          balanceBasis: 'POSTED',
        }),
      );
  }

  async createAccount(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateFundAccountDto,
    meta: RequestMeta,
  ) {
    assertFy(dto.firstFinancialYear);
    await this.access.assertPanchayat(permissions, 'finance.accounts.manage', dto.gramPanchayatId);
    const row = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.fundAccount.create({
        data: {
          gramPanchayatId: dto.gramPanchayatId,
          code: dto.code,
          name: { ...dto.name },
          kind: dto.kind,
          bankName: dto.bankName,
          accountNumberLast4: dto.accountNumberLast4,
          fundSourceId: dto.fundSourceId,
          schemeId: dto.schemeId,
          firstFinancialYear: dto.firstFinancialYear,
          openedOn: dto.openedOn ? toDbDate(dto.openedOn) : undefined,
          displayOrder: dto.displayOrder ?? 0,
          createdById: actor.userId,
        },
      }),
    );
    return toApi(row);
  }

  async updateAccount(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: UpdateFundAccountDto,
    meta: RequestMeta,
  ) {
    const account = await this.loadAccount(id);
    await this.access.assertPanchayat(permissions, 'finance.accounts.manage', account.gramPanchayatId);
    const row = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.fundAccount.update({
        where: { id },
        data: {
          ...(dto.name ? { name: { ...dto.name } } : {}),
          bankName: dto.bankName,
          accountNumberLast4: dto.accountNumberLast4,
          displayOrder: dto.displayOrder,
          code: dto.code,
        },
      }),
    );
    return toApi(row);
  }

  async closeAccount(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: CloseFundAccountDto,
    meta: RequestMeta,
  ) {
    const account = await this.loadAccount(id);
    await this.access.assertPanchayat(permissions, 'finance.accounts.manage', account.gramPanchayatId);
    if (account.status === 'CLOSED') throw transitionInvalid('The fund account is already closed');
    const row = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.fundAccount.update({
        where: { id },
        data: { status: 'CLOSED', closedOn: toDbDate(dto.closedOn), closeReason: dto.reason },
      }),
    );
    return toApi(row);
  }

  /** Opening, every posted line of the FY in date order with the running balance, closing (posted basis). */
  async statement(actor: Principal, permissions: EffectivePermissions, id: string, financialYear: string) {
    assertFy(financialYear);
    const account = await this.loadAccount(id);
    const place = await this.access.assertPanchayat(permissions, 'finance.read', account.gramPanchayatId);
    await this.access.assertAccounts(actor.userId, permissions, 'finance.read', place, [id]);
    const [[{ opening }], lines] = await Promise.all([
      this.prisma.$queryRaw<{ opening: string }[]>`
        SELECT fund_account_opening(${id}::uuid, ${financialYear})::text AS opening`,
      this.prisma.$queryRaw<
        {
          entryDate: Date;
          sourceKind: string;
          entryId: string;
          direction: string;
          entryType: string;
          amount: string;
          publicationStatus: string;
          postedAt: Date;
        }[]
      >`
        SELECT l."entryDate", l."sourceKind"::text, l."entryId", l.direction::text, l."entryType"::text, l.amount::text,
               l."publicationStatus"::text, l."postedAt"
          FROM finance_ledger_entries l
         WHERE l."fundAccountId" = ${id}::uuid
           AND l."entryDate" BETWEEN ${fyStart(financialYear)}::date AND ${fyEnd(financialYear)}::date
         ORDER BY l."entryDate", l."postedAt", l."entryId"`,
    ]);
    let balance = dec(opening);
    const rows = lines.map((l) => {
      const inflow = l.direction === 'INCOME' || l.direction === 'TRANSFER_IN';
      balance = inflow ? balance.plus(l.amount) : balance.minus(l.amount);
      return {
        ...l,
        credit: inflow ? money(l.amount) : money(0),
        debit: inflow ? money(0) : money(l.amount),
        amount: money(l.amount),
        balance: money(balance),
      };
    });
    return toApi({
      fundAccountId: id,
      code: account.code,
      financialYear,
      basis: 'POSTED',
      openingBalance: money(opening),
      lines: rows,
      closingBalance: money(balance),
    });
  }

  private async loadAccount(id: string) {
    const account = await this.prisma.fundAccount.findUnique({ where: { id } });
    if (!account) throw AppException.notFound('Fund account');
    return account;
  }

  // ----- opening balances (INITIAL; CARRY_FORWARD rows are written by posting a year closing) -----

  async createOpeningBalance(
    actor: Principal,
    permissions: EffectivePermissions,
    fundAccountId: string,
    dto: CreateOpeningBalanceDto,
    meta: RequestMeta,
  ) {
    const account = await this.loadAccount(fundAccountId);
    const place = await this.access.assertPanchayat(permissions, 'finance.create', account.gramPanchayatId);
    await this.access.assertAccounts(actor.userId, permissions, 'finance.create', place, [fundAccountId]);
    let version = 1;
    if (dto.supersedesId) {
      const previous = await this.prisma.fundAccountOpeningBalance.findUnique({
        where: { id: dto.supersedesId },
      });
      if (!previous || previous.fundAccountId !== fundAccountId)
        throw AppException.notFound('Opening balance');
      version = previous.version + 1;
    }
    const row = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.fundAccountOpeningBalance.create({
        data: {
          gramPanchayatId: account.gramPanchayatId,
          fundAccountId,
          financialYear: account.firstFinancialYear,
          kind: 'INITIAL',
          version,
          supersedesId: dto.supersedesId,
          amount: dto.amount,
          reason: dto.reason,
          evidenceFileId: dto.evidenceFileId,
          createdById: actor.userId,
        },
      }),
    );
    return toApi(row);
  }

  async listOpeningBalances(actor: Principal, permissions: EffectivePermissions, fundAccountId: string) {
    const account = await this.loadAccount(fundAccountId);
    const place = await this.access.assertPanchayat(permissions, 'finance.read', account.gramPanchayatId);
    await this.access.assertAccounts(actor.userId, permissions, 'finance.read', place, [fundAccountId]);
    const rows = await this.prisma.fundAccountOpeningBalance.findMany({
      where: { fundAccountId },
      orderBy: [{ financialYear: 'asc' }, { kind: 'asc' }, { version: 'asc' }],
    });
    return toApi(rows);
  }

  // ----- D7: fund-account limits of a Panchayat role assignment -----

  async setAssignmentAccounts(
    actor: Principal,
    permissions: EffectivePermissions,
    roleAssignmentId: string,
    fundAccountIds: string[],
    meta: RequestMeta,
  ) {
    const assignment = await this.prisma.roleAssignment.findUnique({ where: { id: roleAssignmentId } });
    if (!assignment || assignment.revokedAt) throw AppException.notFound('Role assignment');
    if (assignment.scopeLevel !== 'PANCHAYAT' || !assignment.gramPanchayatId) {
      throw AppException.badRequest(
        'Fund-account limits apply only to Panchayat-scope role assignments',
        undefined,
        ErrorCode.VALIDATION_FAILED,
      );
    }
    const gramPanchayatId = assignment.gramPanchayatId;
    await this.access.assertPanchayat(permissions, 'roles.assign', gramPanchayatId);
    await this.access.assertPanchayat(permissions, 'finance.accounts.manage', gramPanchayatId);
    const ids = [...new Set(fundAccountIds)];
    const found = await this.prisma.fundAccount.count({ where: { id: { in: ids }, gramPanchayatId } });
    if (found !== ids.length) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.INVALID_REFERENCE,
        'Every fund account must belong to the Panchayat of the role assignment',
      );
    }
    await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, async (tx) => {
      // Configuration rows (not financial records): replaced as a whole; the audit trigger keeps the history.
      await tx.roleAssignmentFundAccount.deleteMany({ where: { roleAssignmentId } });
      if (ids.length > 0) {
        await tx.roleAssignmentFundAccount.createMany({
          data: ids.map((fundAccountId) => ({
            roleAssignmentId,
            fundAccountId,
            gramPanchayatId,
            createdById: actor.userId,
          })),
        });
      }
    });
    return { roleAssignmentId, fundAccountIds: ids, limited: ids.length > 0 };
  }

  // ----- expense categories (D4) -----

  async listCategories(query: CategoryListQueryDto, lang: LanguageCode) {
    const rows = await this.prisma.expenseCategory.findMany({
      where: {
        OR: [{ stateId: null }, ...(query.stateId ? [{ stateId: query.stateId }] : [])],
        ...(query.includeInactive === 'true' ? {} : { isActive: true }),
      },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
    return rows.map((r) => toApi({ ...r, label: resolveLocalized(r.name, lang) }));
  }

  private assertCategoryScope(permissions: EffectivePermissions, stateId: string | null): void {
    if (!permissions.covers('finance.categories.manage', stateId ? { stateId } : {})) {
      throw outOfScope(stateId ? 'manage this state’s categories' : 'manage platform categories');
    }
  }

  async createCategory(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateCategoryDto,
    meta: RequestMeta,
  ) {
    this.assertCategoryScope(permissions, dto.stateId ?? null);
    const row = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.expenseCategory.create({
        data: {
          code: dto.code,
          stateId: dto.stateId,
          name: { ...dto.name },
          description: dto.description ? { ...dto.description } : undefined,
          sortOrder: dto.sortOrder ?? 0,
          createdById: actor.userId,
        },
      }),
    );
    return toApi(row);
  }

  async updateCategory(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: UpdateCategoryDto,
    meta: RequestMeta,
  ) {
    const category = await this.loadCategory(id);
    this.assertCategoryScope(permissions, category.stateId);
    const row = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.expenseCategory.update({
        where: { id },
        data: {
          ...(dto.name ? { name: { ...dto.name } } : {}),
          ...(dto.description ? { description: { ...dto.description } } : {}),
          code: dto.code,
        },
      }),
    );
    return toApi(row);
  }

  async setCategoryActive(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    active: boolean,
    meta: RequestMeta,
  ) {
    const category = await this.loadCategory(id);
    this.assertCategoryScope(permissions, category.stateId);
    const row = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.expenseCategory.update({
        where: { id },
        data: { isActive: active, deactivatedAt: active ? null : new Date() },
      }),
    );
    return toApi(row);
  }

  async orderCategories(
    actor: Principal,
    permissions: EffectivePermissions,
    ids: string[],
    meta: RequestMeta,
  ) {
    const categories = await this.prisma.expenseCategory.findMany({ where: { id: { in: ids } } });
    if (categories.length !== new Set(ids).size) throw AppException.notFound('Expense category');
    for (const c of categories) this.assertCategoryScope(permissions, c.stateId);
    await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, async (tx) => {
      for (const [index, id] of ids.entries()) {
        await tx.expenseCategory.update({ where: { id }, data: { sortOrder: (index + 1) * 10 } });
      }
    });
    return { ids };
  }

  private async loadCategory(id: string) {
    const category = await this.prisma.expenseCategory.findUnique({ where: { id } });
    if (!category) throw AppException.notFound('Expense category');
    return category;
  }

  // ----- year closing (D3) -----

  /** Totals per account and blockers; writes nothing. The database re-checks everything when the closing is posted. */
  async previewClosing(permissions: EffectivePermissions, gramPanchayatId: string, financialYear: string) {
    assertFy(financialYear);
    await this.access.assertPanchayat(permissions, 'finance.year.close', gramPanchayatId);
    return toApi(await this.computeClosing(gramPanchayatId, financialYear));
  }

  private async computeClosing(gramPanchayatId: string, financialYear: string) {
    const from = fyStart(financialYear);
    const to = fyEnd(financialYear);
    const previous = previousFinancialYear(financialYear);
    const [[totals], accounts, [state], closings] = await Promise.all([
      this.prisma.$queryRaw<{ opening: string; income: string; expense: string }[]>`
        SELECT opening::text, income::text, expense::text FROM financial_year_totals(${gramPanchayatId}::uuid, ${financialYear})`,
      this.prisma.$queryRaw<
        {
          id: string;
          code: string;
          kind: string;
          opening: string;
          income: string;
          expense: string;
          transferIn: string;
          transferOut: string;
        }[]
      >`
        SELECT a.id, a.code, a.kind::text, fund_account_opening(a.id, ${financialYear})::text AS opening,
               COALESCE(sum(t."postedAmount") FILTER (WHERE t.direction = 'INCOME'), 0)::text AS income,
               COALESCE(sum(t."postedAmount") FILTER (WHERE t.direction = 'EXPENSE'), 0)::text AS expense,
               COALESCE(sum(t."postedAmount") FILTER (WHERE t.direction = 'TRANSFER_IN'), 0)::text AS "transferIn",
               COALESCE(sum(t."postedAmount") FILTER (WHERE t.direction = 'TRANSFER_OUT'), 0)::text AS "transferOut"
          FROM fund_accounts a
          LEFT JOIN finance_daily_totals t ON t."fundAccountId" = a.id AND t."entryDate" BETWEEN ${from}::date AND ${to}::date
         WHERE a."gramPanchayatId" = ${gramPanchayatId}::uuid AND a."firstFinancialYear" <= ${financialYear}
         GROUP BY a.id, a.code, a.kind, a."displayOrder"
         ORDER BY a."displayOrder", a.code`,
      this.prisma.$queryRaw<
        { pending: number; previousRequired: boolean; previousClosed: boolean; closed: boolean }[]
      >`
        SELECT ((SELECT count(*) FROM fund_releases r WHERE r."gramPanchayatId" = ${gramPanchayatId}::uuid
                   AND r."postingStatus" <> 'POSTED' AND r."deletedAt" IS NULL
                   AND indian_fy(COALESCE(r."receivedOn", r."releasedOn")) = ${financialYear})
              + (SELECT count(*) FROM revenue_receipts v WHERE v."gramPanchayatId" = ${gramPanchayatId}::uuid
                   AND v."postingStatus" <> 'POSTED' AND v."deletedAt" IS NULL AND v."financialYear" = ${financialYear})
              + (SELECT count(*) FROM expenses e WHERE e."gramPanchayatId" = ${gramPanchayatId}::uuid
                   AND e."postingStatus" <> 'POSTED' AND e."deletedAt" IS NULL AND e."financialYear" = ${financialYear})
              + (SELECT count(*) FROM fund_transfers t WHERE t."gramPanchayatId" = ${gramPanchayatId}::uuid
                   AND t."postingStatus" <> 'POSTED' AND t."deletedAt" IS NULL AND t."financialYear" = ${financialYear}))::int AS pending,
               EXISTS (SELECT 1 FROM fund_accounts a WHERE a."gramPanchayatId" = ${gramPanchayatId}::uuid
                        AND a.kind <> 'LEGACY' AND a."firstFinancialYear" <= ${previous}) AS "previousRequired",
               financial_year_is_closed(${gramPanchayatId}::uuid, ${previous}) AS "previousClosed",
               financial_year_is_closed(${gramPanchayatId}::uuid, ${financialYear}) AS closed`,
      this.listClosingRows(gramPanchayatId, financialYear),
    ]);
    const blockers: { code: string; message: string; details?: Record<string, unknown> }[] = [];
    if (state.pending > 0) {
      blockers.push({
        code: 'PENDING_ENTRIES',
        message: `${state.pending} entries dated in ${financialYear} are not posted; post or delete them first`,
        details: { pendingCount: state.pending },
      });
    }
    if (state.previousRequired && !state.previousClosed) {
      blockers.push({
        code: 'PREVIOUS_YEAR_OPEN',
        message: `Close ${previous} first`,
        details: { previous },
      });
    }
    const closing = dec(totals.opening).plus(totals.income).minus(totals.expense);
    return {
      gramPanchayatId,
      financialYear,
      basis: 'POSTED',
      openingTotal: money(totals.opening),
      incomeTotal: money(totals.income),
      expenseTotal: money(totals.expense),
      closingTotal: money(closing),
      accounts: accounts.map((a) => ({
        fundAccountId: a.id,
        code: a.code,
        isLegacy: a.kind === 'LEGACY',
        opening: money(a.opening),
        income: money(a.income),
        transferIn: money(a.transferIn),
        expense: money(a.expense),
        transferOut: money(a.transferOut),
        closing: money(
          dec(a.opening).plus(a.income).plus(a.transferIn).minus(a.expense).minus(a.transferOut),
        ),
      })),
      isClosed: state.closed,
      blockers,
      canClose: blockers.length === 0,
      versions: closings,
    };
  }

  private async listClosingRows(gramPanchayatId: string, financialYear?: string) {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        financialYear: string;
        version: number;
        postingStatus: string;
        publicationStatus: string;
        openingTotal: string;
        incomeTotal: string;
        expenseTotal: string;
        closingTotal: string;
        postedAt: Date | null;
        isCurrent: boolean | null;
      }[]
    >`
      SELECT c.id, c."financialYear", c.version, c."postingStatus"::text, c."publicationStatus"::text,
             c."openingTotal"::text, c."incomeTotal"::text, c."expenseTotal"::text, c."closingTotal"::text, c."postedAt",
             CASE WHEN c."postingStatus" = 'POSTED' THEN financial_year_closing_is_current(c.id) END AS "isCurrent"
        FROM financial_year_closings c
       WHERE c."gramPanchayatId" = ${gramPanchayatId}::uuid
         AND (${financialYear ?? null}::text IS NULL OR c."financialYear" = ${financialYear ?? null}::text)
       ORDER BY c."financialYear", c.version`;
    return rows.map((r) => ({
      ...r,
      openingTotal: money(r.openingTotal),
      incomeTotal: money(r.incomeTotal),
      expenseTotal: money(r.expenseTotal),
      closingTotal: money(r.closingTotal),
      postedAt: r.postedAt?.toISOString() ?? null,
    }));
  }

  async listClosings(permissions: EffectivePermissions, gramPanchayatId: string) {
    await this.access.assertPanchayat(permissions, 'finance.read', gramPanchayatId);
    return this.listClosingRows(gramPanchayatId);
  }

  /**
   * Creates the DRAFT closing from the current ledger totals (or refreshes an existing DRAFT of the same version).
   * Version > 1 = re-closing after a correction; it supersedes the latest posted version and needs a reason.
   */
  async createClosing(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateYearClosingDto,
    meta: RequestMeta,
  ) {
    assertFy(dto.financialYear);
    await this.access.assertPanchayat(permissions, 'finance.year.close', dto.gramPanchayatId);
    const existing = await this.prisma.financialYearClosing.findMany({
      where: { gramPanchayatId: dto.gramPanchayatId, financialYear: dto.financialYear },
      orderBy: { version: 'desc' },
    });
    const latest = existing[0];
    if (latest && latest.postingStatus !== 'POSTED' && latest.postingStatus !== 'DRAFT') {
      throw transitionInvalid(
        `Closing version ${latest.version} of ${dto.financialYear} is awaiting approval`,
        {
          id: latest.id,
          postingStatus: latest.postingStatus,
        },
      );
    }
    const preview = await this.computeClosing(dto.gramPanchayatId, dto.financialYear);
    const totals = {
      openingTotal: preview.openingTotal,
      incomeTotal: preview.incomeTotal,
      expenseTotal: preview.expenseTotal,
      closingTotal: preview.closingTotal,
    };
    const lastPosted = existing.find((c) => c.postingStatus === 'POSTED');
    if (lastPosted && !dto.reason && latest?.postingStatus === 'POSTED') {
      throw AppException.badRequest('A re-closing needs a reason', undefined, ErrorCode.VALIDATION_FAILED);
    }
    const row = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) => {
      if (latest?.postingStatus === 'DRAFT') {
        return tx.financialYearClosing.update({
          where: { id: latest.id },
          data: { ...totals, ...(dto.reason ? { reason: dto.reason } : {}) },
        });
      }
      return tx.financialYearClosing.create({
        data: {
          gramPanchayatId: dto.gramPanchayatId,
          financialYear: dto.financialYear,
          version: (latest?.version ?? 0) + 1,
          supersedesId: lastPosted?.id,
          reason: dto.reason,
          ...totals,
          createdById: actor.userId,
        },
      });
    });
    return toApi({ ...row, blockers: preview.blockers });
  }
}
