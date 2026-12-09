import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type Principal } from '../../common/auth/principal';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Lang } from '../../common/i18n/lang.decorator';
import { type LanguageCode } from '../../common/i18n/localized-text';
import { type EffectivePermissions } from '../access/effective-permissions';
import { Permissions, RequirePermissions } from '../access/permissions.decorator';
import { type AnalyticsContext, FinanceAnalyticsService } from './analytics.service';
import {
  AdminAnalyticsQueryDto,
  AdminTransactionsQueryDto,
  PublicAnalyticsQueryDto,
  PublicTransactionsQueryDto,
} from './dto/analytics.dto';

type Endpoint =
  | 'summary'
  | 'daily'
  | 'monthly'
  | 'yearly'
  | 'sources'
  | 'schemes'
  | 'categories'
  | 'projects'
  | 'running'
  | 'balances'
  | 'accounts';

async function respond(service: FinanceAnalyticsService, ctx: AnalyticsContext, endpoint: Endpoint) {
  const data = await (() => {
    switch (endpoint) {
      case 'summary':
        return service.summary(ctx);
      case 'daily':
        return service.daily(ctx);
      case 'monthly':
        return service.monthly(ctx);
      case 'yearly':
        return service.yearly(ctx);
      case 'sources':
        return service.sources(ctx);
      case 'schemes':
        return service.schemes(ctx);
      case 'categories':
        return service.categories(ctx);
      case 'projects':
        return service.projects(ctx);
      case 'running':
        return service.runningBalance(ctx);
      case 'balances':
        return service.balances(ctx);
      case 'accounts':
        return service.fundAccounts(ctx);
    }
  })();
  return { data, meta: await service.meta(ctx) };
}

/**
 * Admin analytics: every POSTED entry (published or not), with a separate `pending` block; Panchayat, taluka,
 * district or state scope; fund-account limits (D7) applied.
 */
@ApiTags('admin: finance analytics')
@ApiBearerAuth('access-token')
@Controller({ path: 'admin/finance', version: '1' })
export class FinanceAdminAnalyticsController {
  constructor(private readonly analytics: FinanceAnalyticsService) {}

  private async run(
    actor: Principal,
    p: EffectivePermissions,
    q: AdminAnalyticsQueryDto,
    lang: LanguageCode,
    e: Endpoint,
  ) {
    return respond(this.analytics, await this.analytics.adminContext(actor, p, q, lang), e);
  }

  @Get('analytics/summary')
  @RequirePermissions('finance.read')
  @ApiOperation({
    summary: 'Summary cards: opening, income, expenses, closing, utilisation (D6), pending block',
  })
  summary(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'summary');
  }

  @Get('analytics/daily')
  @RequirePermissions('finance.read')
  @ApiOperation({
    summary: 'Daily income / expenses with opening and closing balance per day (max 366 days)',
  })
  daily(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'daily');
  }

  @Get('analytics/running-balance')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Daily running balance' })
  running(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'running');
  }

  @Get('analytics/monthly')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Monthly income / expenses with opening and closing balance' })
  monthly(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'monthly');
  }

  @Get('analytics/yearly')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Financial-year comparison (years=2024-25,2025-26,…)' })
  yearly(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'yearly');
  }

  @Get('analytics/balances')
  @RequirePermissions('finance.read')
  @ApiOperation({
    summary: 'Opening / closing balance report per FY, closing status and carry-forward check',
  })
  balances(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'balances');
  }

  @Get('analytics/fund-accounts')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Fund-account-wise opening, flows and closing balance (LEGACY flagged)' })
  accounts(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'accounts');
  }

  @Get('analytics/sources')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Fund-source-wise receipts, spending and utilisation with its basis (D6)' })
  sources(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'sources');
  }

  @Get('analytics/fund-distribution')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Same as analytics/sources (dashboard name)' })
  distribution(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'sources');
  }

  @Get('analytics/scheme-utilization')
  @RequirePermissions('finance.read')
  @ApiOperation({
    summary: 'Scheme-wise sanctioned, released, available, spent, remaining and utilisation (D5, D6)',
  })
  schemes(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'schemes');
  }

  @Get('analytics/expense-categories')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Expense-category-wise analysis' })
  categories(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'categories');
  }

  @Get('analytics/project-expenditure')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Project-wise expenditure against the estimate' })
  projects(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(a, p, q, l, 'projects');
  }

  @Get('transactions')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Drill-down: posted ledger lines with internal details, paginated' })
  async transactions(
    @CurrentUser() a: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminTransactionsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    const ctx = await this.analytics.adminContext(a, p, q, l);
    const { data, page } = await this.analytics.transactions(ctx, q.page, q.pageSize, q.direction);
    return { data, meta: { ...(await this.analytics.meta(ctx)), page } };
  }
}

/**
 * Public analytics: PUBLISHED records only, labelled as such, with the publication date. No payee, voucher,
 * references, account details, workflow states, pending items or unpublished counts / amounts (D1, D8).
 */
@ApiTags('public: finance')
@Public()
@Controller({ path: 'public/panchayats/:gramPanchayatId/finance', version: '1' })
export class FinancePublicController {
  constructor(private readonly analytics: FinanceAnalyticsService) {}

  private async run(id: string, q: PublicAnalyticsQueryDto, lang: LanguageCode, e: Endpoint) {
    return respond(this.analytics, await this.analytics.publicContext(id, q, lang), e);
  }

  @Get('analytics/summary')
  @ApiOperation({ summary: 'Published summary: opening, income, expenses, published balance, utilisation' })
  summary(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(id, q, l, 'summary');
  }

  @Get('analytics/daily')
  @ApiOperation({ summary: 'Published daily income / expenses with balances' })
  daily(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(id, q, l, 'daily');
  }

  @Get('analytics/running-balance')
  @ApiOperation({ summary: 'Published daily running balance' })
  running(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(id, q, l, 'running');
  }

  @Get('analytics/monthly')
  @ApiOperation({ summary: 'Published monthly income / expenses' })
  monthly(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(id, q, l, 'monthly');
  }

  @Get('analytics/yearly')
  @ApiOperation({ summary: 'Published financial-year comparison' })
  yearly(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(id, q, l, 'yearly');
  }

  @Get('analytics/balances')
  @ApiOperation({ summary: 'Published opening / closing balance per FY' })
  balances(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(id, q, l, 'balances');
  }

  @Get('analytics/fund-distribution')
  @ApiOperation({ summary: 'Published fund-source-wise receipts and spending' })
  sources(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(id, q, l, 'sources');
  }

  @Get('analytics/scheme-utilization')
  @ApiOperation({ summary: 'Published scheme-wise utilisation' })
  schemes(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(id, q, l, 'schemes');
  }

  @Get('analytics/expense-categories')
  @ApiOperation({ summary: 'Published expense-category-wise analysis' })
  categories(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(id, q, l, 'categories');
  }

  @Get('analytics/project-expenditure')
  @ApiOperation({ summary: 'Published project-wise expenditure' })
  projects(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicAnalyticsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    return this.run(id, q, l, 'projects');
  }

  @Get('transactions')
  @ApiOperation({ summary: 'Published income and expense lines (public fields only)' })
  async transactions(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Query() q: PublicTransactionsQueryDto,
    @Lang() l: LanguageCode,
  ) {
    const ctx = await this.analytics.publicContext(id, q, l);
    const { data, page } = await this.analytics.transactions(ctx, q.page, q.pageSize, q.direction);
    return { data, meta: { ...(await this.analytics.meta(ctx)), page } };
  }
}
