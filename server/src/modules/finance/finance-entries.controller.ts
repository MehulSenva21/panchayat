import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { CurrentUser, ReqMeta } from '../../common/decorators/current-user.decorator';
import { type EffectivePermissions } from '../access/effective-permissions';
import { Permissions, RequirePermissions } from '../access/permissions.decorator';
import { COLLECTIONS, specOf } from './collections';
import { CommentDto, ReasonDto, RejectDto } from './dto/common.dto';
import {
  CreateAllocationDto,
  CreateExpenseDto,
  CreateReceiptDto,
  CreateReleaseDto,
  CreateTransferDto,
  EntryListQueryDto,
  ReversalDto,
  UpdateAllocationDto,
  UpdateExpenseDto,
  UpdateReceiptDto,
  UpdateReleaseDto,
  UpdateTransferDto,
} from './dto/entries.dto';
import { FinanceEntriesService } from './entries.service';
import { FinanceWorkflowService, type WorkflowAction } from './workflow.service';

const COLLECTION_PARAM = { name: 'collection', enum: COLLECTIONS };

/**
 * Admin finance entry (DESIGN §6.1). Entries are created as DRAFT; ADJUSTMENT = `entryType: "ADJUSTMENT"` with a
 * reason and an evidence document. Posting, publication and corrections use the workflow routes below.
 */
@ApiTags('admin: finance entries')
@ApiBearerAuth('access-token')
@Controller({ path: 'admin/finance', version: '1' })
export class FinanceEntriesController {
  constructor(
    private readonly entries: FinanceEntriesService,
    private readonly workflow: FinanceWorkflowService,
  ) {}

  // ----- typed create / edit routes (one per record type, for exact request schemas) -----

  @Post('allocations')
  @RequirePermissions('finance.create')
  @ApiOperation({ summary: 'Record a sanction (fund allocation) as DRAFT; never income' })
  createAllocation(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateAllocationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.create(actor, p, 'allocations', { ...dto }, meta));
  }

  @Patch('allocations/:id')
  @RequirePermissions('finance.create')
  @ApiOperation({ summary: 'Edit a draft allocation' })
  updateAllocation(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAllocationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.update(actor, p, 'allocations', id, { ...dto }, meta));
  }

  @Post('releases')
  @RequirePermissions('finance.create')
  @ApiOperation({ summary: 'Record a grant release (income on receivedOn) as DRAFT' })
  createRelease(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateReleaseDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.create(actor, p, 'releases', { ...dto }, meta));
  }

  @Patch('releases/:id')
  @RequirePermissions('finance.create')
  @ApiOperation({ summary: 'Edit a draft grant release' })
  updateRelease(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateReleaseDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.update(actor, p, 'releases', id, { ...dto }, meta));
  }

  @Post('receipts')
  @RequirePermissions('finance.create')
  @ApiOperation({ summary: 'Record own-source income (aggregate, no taxpayer data) as DRAFT' })
  createReceipt(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateReceiptDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.create(actor, p, 'receipts', { ...dto }, meta));
  }

  @Patch('receipts/:id')
  @RequirePermissions('finance.create')
  @ApiOperation({ summary: 'Edit a draft receipt' })
  updateReceipt(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateReceiptDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.update(actor, p, 'receipts', id, { ...dto }, meta));
  }

  @Post('expenses')
  @RequirePermissions('finance.create')
  @ApiOperation({ summary: 'Record a payment (expense, cash basis) as DRAFT' })
  createExpense(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateExpenseDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.create(actor, p, 'expenses', { ...dto }, meta));
  }

  @Patch('expenses/:id')
  @RequirePermissions('finance.create')
  @ApiOperation({ summary: 'Edit a draft expense' })
  updateExpense(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateExpenseDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.update(actor, p, 'expenses', id, { ...dto }, meta));
  }

  @Post('transfers')
  @RequirePermissions('finance.transfer')
  @ApiOperation({ summary: 'Record a transfer between two fund accounts as DRAFT (never income or expense)' })
  createTransfer(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateTransferDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.create(actor, p, 'transfers', { ...dto }, meta));
  }

  @Patch('transfers/:id')
  @RequirePermissions('finance.transfer')
  @ApiOperation({ summary: 'Edit a draft transfer' })
  updateTransfer(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTransferDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.update(actor, p, 'transfers', id, { ...dto }, meta));
  }

  // ----- generic reads -----

  @Get(':collection')
  @RequirePermissions('finance.read')
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({ summary: 'List records of one type (all workflow states; drafts and pending included)' })
  list(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') collection: string,
    @Query() query: EntryListQueryDto,
  ) {
    return this.entries.list(actor, p, specOf(collection).collection, query);
  }

  @Get(':collection/:id')
  @RequirePermissions('finance.read')
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({ summary: 'One record (with its reversal, if any)' })
  get(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') collection: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.wrap(this.entries.get(actor, p, specOf(collection).collection, id));
  }

  @Get(':collection/:id/history')
  @RequirePermissions('finance.read')
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({ summary: 'Workflow steps and audit log of one record' })
  history(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') collection: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.wrap(this.entries.history(actor, p, specOf(collection).collection, id));
  }

  @Delete(':collection/:id')
  @RequirePermissions()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({ summary: 'Delete a DRAFT (soft delete); posted records are never deleted' })
  async remove(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') collection: string,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.entries.remove(actor, p, specOf(collection).collection, id, meta);
  }

  // ----- corrections -----

  @Post(':collection/:id/reversal')
  @RequirePermissions()
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({
    summary:
      'Create a DRAFT reversal of a POSTED record (same amount, date and dimensions); then submit / approve / post it',
  })
  reverse(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') collection: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReversalDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.wrap(this.entries.reverse(actor, p, specOf(collection).collection, id, dto, meta));
  }

  // ----- workflow (D1) -----

  @Post(':collection/:id/submit')
  @RequirePermissions()
  @HttpCode(HttpStatus.OK)
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({
    summary: 'DRAFT → SUBMITTED (finance.create; transfers finance.transfer; closings finance.year.close)',
  })
  submit(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') c: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CommentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.step(actor, p, c, id, 'submit', dto.comment, meta);
  }

  @Post(':collection/:id/verify')
  @RequirePermissions('content.verify')
  @HttpCode(HttpStatus.OK)
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({ summary: 'SUBMITTED → VERIFIED (optional step; not by the submitter)' })
  verify(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') c: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CommentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.step(actor, p, c, id, 'verify', dto.comment, meta);
  }

  @Post(':collection/:id/approve')
  @RequirePermissions('finance.approve')
  @HttpCode(HttpStatus.OK)
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({
    summary: 'SUBMITTED / VERIFIED → APPROVED (approver ≠ submitter: SELF_APPROVAL_NOT_ALLOWED)',
  })
  approve(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') c: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CommentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.step(actor, p, c, id, 'approve', dto.comment, meta);
  }

  @Post(':collection/:id/reject')
  @RequirePermissions('finance.approve')
  @HttpCode(HttpStatus.OK)
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({ summary: 'Back to DRAFT with a comment (rejected entries are never counted)' })
  reject(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') c: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.step(actor, p, c, id, 'reject', dto.comment, meta);
  }

  @Post(':collection/:id/post')
  @RequirePermissions('finance.post')
  @HttpCode(HttpStatus.OK)
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({
    summary:
      'APPROVED → POSTED: the official, immutable accounting record. Runs the D5 / D10 / sanction / closed-year rules.',
  })
  post(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') c: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CommentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.step(actor, p, c, id, 'post', dto.comment, meta);
  }

  @Post(':collection/:id/publish')
  @RequirePermissions('finance.publish')
  @HttpCode(HttpStatus.OK)
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({ summary: 'Make a POSTED record public (never changes admin totals)' })
  publish(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') c: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CommentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.step(actor, p, c, id, 'publish', dto.comment, meta);
  }

  @Post(':collection/:id/unpublish')
  @RequirePermissions('finance.publish')
  @HttpCode(HttpStatus.OK)
  @ApiParam(COLLECTION_PARAM)
  @ApiOperation({ summary: 'Withdraw a POSTED record from public view (reason required)' })
  unpublish(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('collection') c: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.step(actor, p, c, id, 'unpublish', dto.reason, meta);
  }

  private step(
    actor: Principal,
    p: EffectivePermissions,
    collection: string,
    id: string,
    action: WorkflowAction,
    comment: string | undefined,
    meta: RequestMeta,
  ) {
    return this.wrap(this.workflow.transition(actor, p, collection, id, action, comment, meta));
  }

  private async wrap(result: Promise<unknown>) {
    return { data: await result };
  }
}
