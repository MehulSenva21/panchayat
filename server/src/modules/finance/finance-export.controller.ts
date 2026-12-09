import { Controller, Get, Param, ParseUUIDPipe, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiProduces, ApiTags } from '@nestjs/swagger';
import { type Response } from 'express';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { CurrentUser, ReqMeta } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Lang } from '../../common/i18n/lang.decorator';
import { type LanguageCode } from '../../common/i18n/localized-text';
import { type EffectivePermissions } from '../access/effective-permissions';
import { Permissions, RequirePermissions } from '../access/permissions.decorator';
import { AdminExportQueryDto, PublicExportQueryDto } from './dto/export.dto';
import { type ExportFile, FinanceExportService } from './export/export.service';
import { ADMIN_ONLY_REPORTS, REPORTS } from './export/report-model';

function send(res: Response, file: ExportFile, cache: string): StreamableFile {
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
  res.setHeader('Cache-Control', cache);
  res.setHeader('X-Report-Id', file.reportId);
  res.setHeader('X-Content-SHA256', file.sha256);
  if (file.page) {
    res.setHeader('X-Total-Count', String(file.page.total));
    res.setHeader('X-Page', String(file.page.page));
    res.setHeader('X-Total-Pages', String(file.page.totalPages));
  }
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Disposition, X-Report-Id, X-Content-SHA256, X-Total-Count, X-Page, X-Total-Pages',
  );
  return new StreamableFile(file.body);
}

const REPORT_DESCRIPTION =
  'daily | monthly | yearly | balances | fund-accounts (admin) | fund-sources | schemes | expense-categories | projects | transactions';

/** Admin CSV / PDF exports: the admin dashboard figures for the caller's scope and fund-account limit (D7). */
@ApiTags('admin: finance exports')
@ApiBearerAuth('access-token')
@Controller({ path: 'admin/finance/exports', version: '1' })
export class FinanceAdminExportController {
  constructor(private readonly exports: FinanceExportService) {}

  @Get(':report')
  @RequirePermissions('finance.read', 'reports.read')
  @ApiParam({ name: 'report', enum: REPORTS, description: REPORT_DESCRIPTION })
  @ApiProduces('text/csv', 'application/pdf')
  @ApiOperation({
    summary:
      'Download a financial report as CSV (UTF-8 with BOM) or PDF; same filters as the admin analytics',
  })
  async export(
    @Param('report') report: string,
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Query() q: AdminExportQueryDto,
    @Lang() lang: LanguageCode,
    @ReqMeta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ) {
    return send(res, await this.exports.admin(actor, p, report, q, lang, meta), 'private, no-store');
  }
}

/** Public CSV / PDF exports: published records only, public fields only (D1, D8). */
@ApiTags('public: finance')
@Public()
@Controller({ path: 'public/panchayats/:gramPanchayatId/finance/exports', version: '1' })
export class FinancePublicExportController {
  constructor(private readonly exports: FinanceExportService) {}

  @Get(':report')
  @ApiParam({
    name: 'report',
    enum: REPORTS.filter((r) => !ADMIN_ONLY_REPORTS.includes(r)),
  })
  @ApiProduces('text/csv', 'application/pdf')
  @ApiOperation({ summary: 'Download a published financial report as CSV (UTF-8 with BOM) or PDF' })
  async export(
    @Param('gramPanchayatId', ParseUUIDPipe) id: string,
    @Param('report') report: string,
    @Query() q: PublicExportQueryDto,
    @Lang() lang: LanguageCode,
    @Res({ passthrough: true }) res: Response,
  ) {
    return send(res, await this.exports.public(id, report, q, lang), 'public, max-age=60');
  }
}
