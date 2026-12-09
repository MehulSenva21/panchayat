import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { CurrentUser, ReqMeta } from '../../common/decorators/current-user.decorator';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { Lang } from '../../common/i18n/lang.decorator';
import { type LanguageCode } from '../../common/i18n/localized-text';
import { type EffectivePermissions } from '../access/effective-permissions';
import { Permissions, RequirePermissions } from '../access/permissions.decorator';
import {
  CategoryListQueryDto,
  CategoryOrderDto,
  CloseFundAccountDto,
  CreateCategoryDto,
  CreateFundAccountDto,
  CreateOpeningBalanceDto,
  CreateYearClosingDto,
  FundAccountListQueryDto,
  PublicationDto,
  RoleAssignmentFundAccountsDto,
  StatementQueryDto,
  UpdateCategoryDto,
  UpdateFundAccountDto,
  YearClosingListQueryDto,
  YearClosingRequestDto,
} from './dto/setup.dto';
import { FinanceEntriesService } from './entries.service';
import { FinanceAccessService } from './finance-access.service';
import { FinanceReconciliationService } from './reconciliation.service';
import { FinanceSetupService } from './setup.service';

class ReconciliationQueryDto {
  @ApiPropertyOptional({ description: 'Omit for every Panchayat (national finance.read needed)' })
  @IsOptional()
  @IsUUID()
  gramPanchayatId?: string;
}

/** Fund accounts, opening balances, categories, D7 limits, year closings, bulk publication and reconciliation. */
@ApiTags('admin: finance setup')
@ApiBearerAuth('access-token')
@Controller({ path: 'admin', version: '1' })
export class FinanceSetupController {
  constructor(
    private readonly setup: FinanceSetupService,
    private readonly entries: FinanceEntriesService,
    private readonly reconciliation: FinanceReconciliationService,
    private readonly access: FinanceAccessService,
  ) {}

  // ----- fund accounts -----

  @Get('finance/fund-accounts')
  @RequirePermissions('finance.read')
  @ApiOperation({
    summary: 'Fund accounts of a Panchayat with current posted balance (masked account numbers only)',
  })
  async listAccounts(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: FundAccountListQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return { data: await this.setup.listAccounts(actor, p, q.gramPanchayatId, lang) };
  }

  @Post('finance/fund-accounts')
  @RequirePermissions('finance.accounts.manage')
  @ApiOperation({ summary: 'Open a fund account (bank / PFMS / treasury / cash)' })
  async createAccount(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateFundAccountDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.createAccount(actor, p, dto, meta) };
  }

  @Patch('finance/fund-accounts/:id')
  @RequirePermissions('finance.accounts.manage')
  @ApiOperation({
    summary: 'Rename / reorder; code, first FY and dedication are frozen once the account is used',
  })
  async updateAccount(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFundAccountDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.updateAccount(actor, p, id, dto, meta) };
  }

  @Post('finance/fund-accounts/:id/close')
  @RequirePermissions('finance.accounts.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close an account (zero balance and nothing pending required)' })
  async closeAccount(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseFundAccountDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.closeAccount(actor, p, id, dto, meta) };
  }

  @Get('finance/fund-accounts/:id/statement')
  @RequirePermissions('finance.read')
  @ApiOperation({
    summary: 'Account statement for a FY: opening, posted lines with running balance, closing',
  })
  async statement(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: StatementQueryDto,
  ) {
    return { data: await this.setup.statement(actor, p, id, q.financialYear) };
  }

  @Get('finance/fund-accounts/:id/opening-balances')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'INITIAL and CARRY_FORWARD opening balances, every version' })
  async openingBalances(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return { data: await this.setup.listOpeningBalances(actor, p, id) };
  }

  @Post('finance/fund-accounts/:id/opening-balances')
  @RequirePermissions('finance.create')
  @ApiOperation({
    summary: 'INITIAL opening balance (DRAFT, reason + evidence); a correction supersedes the posted version',
  })
  async createOpeningBalance(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateOpeningBalanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.createOpeningBalance(actor, p, id, dto, meta) };
  }

  @Put('role-assignments/:id/fund-accounts')
  @RequirePermissions('roles.assign', 'finance.accounts.manage')
  @ApiOperation({ summary: 'D7: limit a Panchayat role assignment to some fund accounts (empty list = all)' })
  async setAssignmentAccounts(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RoleAssignmentFundAccountsDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.setAssignmentAccounts(actor, p, id, dto.fundAccountIds, meta) };
  }

  // ----- expense categories (D4) -----

  @Get('finance/expense-categories')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Platform categories plus one state’s, in display order' })
  async categories(@Query() q: CategoryListQueryDto, @Lang() lang: LanguageCode) {
    return { data: await this.setup.listCategories(q, lang) };
  }

  @Post('finance/expense-categories')
  @RequirePermissions('finance.categories.manage')
  @ApiOperation({ summary: 'Add a platform or state category (English and Gujarati names required)' })
  async createCategory(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateCategoryDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.createCategory(actor, p, dto, meta) };
  }

  @Put('finance/expense-categories/order')
  @RequirePermissions('finance.categories.manage')
  @ApiOperation({ summary: 'Reorder categories' })
  async orderCategories(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CategoryOrderDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.orderCategories(actor, p, dto.ids, meta) };
  }

  @Patch('finance/expense-categories/:id')
  @RequirePermissions('finance.categories.manage')
  @ApiOperation({ summary: 'Rename a category (code frozen once used)' })
  async updateCategory(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCategoryDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.updateCategory(actor, p, id, dto, meta) };
  }

  @Post('finance/expense-categories/:id/deactivate')
  @RequirePermissions('finance.categories.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate: kept on past expenses, not selectable for new ones' })
  async deactivate(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.setCategoryActive(actor, p, id, false, meta) };
  }

  @Post('finance/expense-categories/:id/reactivate')
  @RequirePermissions('finance.categories.manage')
  @HttpCode(HttpStatus.OK)
  async reactivate(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.setCategoryActive(actor, p, id, true, meta) };
  }

  // ----- year closing (D3) -----

  @Post('finance/year-closings/preview')
  @RequirePermissions('finance.year.close')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Totals per account and blockers for closing a FY; writes nothing' })
  async preview(@Permissions() p: EffectivePermissions, @Body() dto: YearClosingRequestDto) {
    return { data: await this.setup.previewClosing(p, dto.gramPanchayatId, dto.financialYear) };
  }

  @Post('finance/year-closings')
  @RequirePermissions('finance.year.close')
  @ApiOperation({
    summary:
      'Create the DRAFT closing from the ledger (re-closing: reason required); then submit / approve / post',
  })
  async createClosing(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateYearClosingDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.setup.createClosing(actor, p, dto, meta) };
  }

  @Get('finance/year-closings')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Closings of a Panchayat, every version, with isCurrent' })
  async closings(@Permissions() p: EffectivePermissions, @Query() q: YearClosingListQueryDto) {
    return { data: await this.setup.listClosings(p, q.gramPanchayatId) };
  }

  // ----- bulk publication (D1) -----

  @Post('finance/publications')
  @RequirePermissions('finance.publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Publish all posted, unpublished entries of a Panchayat dated up to a day' })
  async publish(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: PublicationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.entries.publishThrough(actor, p, dto.gramPanchayatId, dto.through, meta) };
  }

  // ----- reconciliation (read-only) -----

  @Get('finance/reconciliation')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Run the reconciliation checks now (read-only, not stored)' })
  async reconcile(@Permissions() p: EffectivePermissions, @Query() q: ReconciliationQueryDto) {
    await this.assertReconciliationScope(p, q.gramPanchayatId);
    return { data: await this.reconciliation.run(q.gramPanchayatId ?? null) };
  }

  @Post('finance/reconciliation/runs')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Run and store a reconciliation report in the audit log' })
  async runReconciliation(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() q: ReconciliationQueryDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.assertReconciliationScope(p, q.gramPanchayatId);
    return {
      data: await this.reconciliation.runAndStore(q.gramPanchayatId ?? null, actor.userId, meta.requestId),
    };
  }

  @Get('finance/reconciliation/runs')
  @RequirePermissions('finance.read')
  @ApiOperation({ summary: 'Stored reconciliation reports (nightly job and on-demand runs), latest first' })
  async reconciliationRuns(@Permissions() p: EffectivePermissions, @Query() q: ReconciliationQueryDto) {
    await this.assertReconciliationScope(p, q.gramPanchayatId);
    return { data: await this.reconciliation.storedRuns(q.gramPanchayatId ?? null) };
  }

  private async assertReconciliationScope(p: EffectivePermissions, gramPanchayatId?: string): Promise<void> {
    if (gramPanchayatId) {
      await this.access.assertPanchayat(p, 'finance.read', gramPanchayatId);
    } else if (!p.covers('finance.read', {})) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.OUT_OF_SCOPE,
        'A reconciliation of every Panchayat needs national finance.read',
      );
    }
  }
}
