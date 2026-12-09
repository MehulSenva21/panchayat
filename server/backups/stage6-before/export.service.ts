import { HttpStatus, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { type Principal, type RequestMeta } from '../../../common/auth/principal';
import { AppException } from '../../../common/errors/app.exception';
import { ErrorCode } from '../../../common/errors/error-codes';
import { type LanguageCode, resolveLocalized } from '../../../common/i18n/localized-text';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { type EffectivePermissions } from '../../access/effective-permissions';
import { PermissionService } from '../../access/permission.service';
import { AuditService } from '../../audit/audit.service';
import { type AnalyticsContext, FinanceAnalyticsService } from '../analytics.service';
import { type AdminExportQueryDto, type PublicExportQueryDto } from '../dto/export.dto';
import { financialYearRange } from '../fiscal';
import { renderCsv } from './csv-renderer';
import { dmy, indiaDateTime } from './format';
import { renderPdf } from './pdf-renderer';
import {
  buildBalances,
  buildCategories,
  buildFundAccounts,
  buildFundSources,
  buildProjects,
  buildSchemes,
  buildSeries,
  buildTransactions,
  buildYearly,
  type Built,
} from './report-builders';
import {
  ADMIN_ONLY_REPORTS,
  type Bilingual,
  ENUM_LABELS,
  type ExportFormat,
  INFO,
  NOTES,
  type ReportDocument,
  type ReportName,
  REPORTS,
  TITLES,
} from './report-model';

export interface ExportFile {
  body: Buffer;
  contentType: string;
  fileName: string;
  reportId: string;
  sha256: string;
  page?: ReportDocument['page'];
}

/** Keys that must never appear in a public export (D8); checked on every public report as a second guard. */
const PRIVATE_KEYS = [
  'payeeName',
  'voucherNumber',
  'reference',
  'fundAccount',
  'publicationStatus',
  'postedAt',
];

type ExportQuery = AdminExportQueryDto | PublicExportQueryDto;

/**
 * CSV / PDF financial reports. Every figure comes from FinanceAnalyticsService (the dashboard's single calculation
 * path) with the caller's own context: admin exports see what the admin dashboard shows to that user (scope, D7
 * fund-account limit), public exports see only what the public dashboard shows (published records, public fields).
 */
@Injectable()
export class FinanceExportService {
  constructor(
    private readonly analytics: FinanceAnalyticsService,
    private readonly prisma: PrismaService,
    private readonly permissionService: PermissionService,
    private readonly audit: AuditService,
  ) {}

  async admin(
    actor: Principal,
    permissions: EffectivePermissions,
    report: string,
    query: AdminExportQueryDto,
    lang: LanguageCode,
    meta: RequestMeta,
  ): Promise<ExportFile> {
    const name = this.reportName(report, 'ADMIN');
    const ctx = await this.analytics.adminContext(actor, permissions, query, lang);
    const place = await this.permissionService.placeOfScope(ctx.filter.scope.level, ctx.filter.scope.id);
    if (!permissions.covers('reports.read', place)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.OUT_OF_SCOPE,
        'Your reports.read permission does not cover this scope',
      );
    }
    const user = await this.prisma.user.findUnique({
      where: { id: actor.userId },
      select: { fullName: true },
    });
    const generatedBy = `${user?.fullName ?? 'User'} (${actor.userId})`;
    const file = await this.export(ctx, name, query, generatedBy);
    await this.audit.record(
      {
        actorId: actor.userId,
        action: 'finance.export',
        entityType: 'finance_export',
        entityId: file.reportId,
        gramPanchayatId: ctx.filter.scope.level === 'PANCHAYAT' ? ctx.filter.scope.id : null,
        changes: {
          report: name,
          format: query.format,
          scope: ctx.filter.scope,
          period: { from: ctx.filter.from, to: ctx.filter.to },
          filters: {
            fundAccountId: ctx.filter.fundAccountId ?? null,
            fundSourceId: ctx.filter.fundSourceId ?? null,
            schemeId: ctx.filter.schemeId ?? null,
            categoryId: ctx.filter.categoryId ?? null,
            projectId: ctx.filter.projectId ?? null,
            direction: query.direction ?? null,
          },
          page: file.page ?? null,
          sha256: file.sha256,
        },
      },
      meta,
    );
    return file;
  }

  async public(
    gramPanchayatId: string,
    report: string,
    query: PublicExportQueryDto,
    lang: LanguageCode,
  ): Promise<ExportFile> {
    const name = this.reportName(report, 'PUBLIC');
    const ctx = await this.analytics.publicContext(gramPanchayatId, query, lang);
    const by: Bilingual = { en: 'Public transparency portal', gu: 'જાહેર પારદર્શિતા પોર્ટલ' };
    return this.export(ctx, name, query, by[lang]);
  }

  private reportName(report: string, audience: 'ADMIN' | 'PUBLIC'): ReportName {
    if (!(REPORTS as readonly string[]).includes(report)) {
      throw AppException.badRequest(
        `Unknown report. Available: ${REPORTS.filter((r) => audience === 'ADMIN' || !ADMIN_ONLY_REPORTS.includes(r)).join(', ')}`,
        undefined,
        ErrorCode.VALIDATION_FAILED,
      );
    }
    const name = report as ReportName;
    if (audience === 'PUBLIC' && ADMIN_ONLY_REPORTS.includes(name)) throw AppException.notFound('Report');
    return name;
  }

  // ----- building -----

  private async build(ctx: AnalyticsContext, name: ReportName, query: ExportQuery) {
    const admin = ctx.audience === 'ADMIN';
    const lang = ctx.lang;
    const a = this.analytics;
    let page: ReportDocument['page'];
    let built: Built;
    let years: string[] | null = null;
    switch (name) {
      case 'daily':
        built = buildSeries(await a.daily(ctx), 'date', admin, lang);
        break;
      case 'monthly':
        built = buildSeries(await a.monthly(ctx), 'month', admin, lang);
        break;
      case 'yearly': {
        const data = await a.yearly(ctx);
        years = data.items.map((i) => i.financialYear);
        built = buildYearly(data, lang);
        break;
      }
      case 'balances': {
        const [summary, balances] = await Promise.all([a.summary(ctx), a.balances(ctx)]);
        years = balances.items.map((i) => i.financialYear);
        built = buildBalances(summary, balances, admin, lang);
        break;
      }
      case 'fund-accounts':
        built = buildFundAccounts(await a.fundAccounts(ctx), lang);
        break;
      case 'fund-sources':
        built = buildFundSources(await a.sources(ctx), lang);
        break;
      case 'schemes':
        built = buildSchemes(await a.schemes(ctx), lang);
        break;
      case 'expense-categories':
        built = buildCategories(await a.categories(ctx), lang);
        break;
      case 'projects':
        built = buildProjects(await a.projects(ctx), lang);
        break;
      case 'transactions': {
        const [summary, lines] = await Promise.all([
          a.summary(ctx),
          a.transactions(ctx, query.page, query.pageSize, query.direction),
        ]);
        page = lines.page;
        built = buildTransactions(summary, lines.data, admin, lang);
        break;
      }
    }
    if (!admin) this.assertPublicOnly(built);
    return { built, page, years };
  }

  /** D8 second guard: a public report never carries a private column. */
  private assertPublicOnly(built: Built) {
    for (const section of built.sections) {
      const leaked = section.columns.find((c) => PRIVATE_KEYS.includes(c.key));
      if (leaked) throw new Error(`Private column ${leaked.key} in a public export`);
    }
  }

  private async export(
    ctx: AnalyticsContext,
    name: ReportName,
    query: ExportQuery,
    generatedBy: string,
  ): Promise<ExportFile> {
    const [{ built, page, years }, meta, filters] = await Promise.all([
      this.build(ctx, name, query),
      this.analytics.meta(ctx),
      this.filterText(ctx, query),
    ]);
    const lang = ctx.lang;
    const generatedAt = new Date();
    const reportId = randomUUID();
    const f = ctx.filter;
    const admin = ctx.audience === 'ADMIN';
    const label = (group: string, value: string | null) =>
      value === null ? null : (ENUM_LABELS[group][value]?.[lang] ?? value);
    const info: ReportDocument['info'] = [
      { label: ENUM_LABELS.scopeLevel[f.scope.level], value: ctx.scopeName ?? f.scope.id },
      {
        label: INFO.financialYear,
        value: (years ?? financialYearRange(f.from, f.to)).join(', '),
      },
      ...(name === 'yearly' || name === 'balances'
        ? []
        : [{ label: INFO.period, value: `${dmy(f.from)} – ${dmy(f.to)}` }]),
      { label: INFO.filters, value: filters },
      { label: INFO.basis, value: label('basis', f.basis)! },
      ...(admin
        ? []
        : [
            {
              label: INFO.publishedThrough,
              value: meta.coverage?.publishedThrough ? dmy(meta.coverage.publishedThrough) : '—',
            },
            {
              label: INFO.lastPublishedAt,
              value: meta.coverage?.lastPublishedAt
                ? indiaDateTime(meta.coverage.lastPublishedAt, 'dmy')
                : '—',
            },
          ]),
      ...(meta.openingBalanceStatus
        ? [{ label: INFO.openingStatus, value: label('openingStatus', meta.openingBalanceStatus)! }]
        : []),
      { label: INFO.currency, value: lang === 'gu' ? 'ભારતીય રૂપિયો (₹, INR)' : 'Indian Rupee (₹, INR)' },
      ...(page
        ? [
            {
              label: INFO.rows,
              value:
                page.total === 0
                  ? '0'
                  : `${(page.page - 1) * page.pageSize + 1}–${Math.min(page.page * page.pageSize, page.total)} / ${page.total} (${lang === 'gu' ? 'પાનું' : 'page'} ${page.page} / ${Math.max(page.totalPages, 1)})`,
            },
          ]
        : []),
      { label: INFO.generatedAt, value: indiaDateTime(generatedAt, 'dmy') },
      { label: INFO.generatedBy, value: generatedBy },
      { label: INFO.reportId, value: reportId },
      ...(admin ? [{ label: INFO.ledgerVersion, value: meta.ledgerVersion }] : []),
    ];
    const scopeSlug = `${f.scope.level.toLowerCase()}-${f.scope.id.slice(0, 8)}`;
    const doc: ReportDocument = {
      report: name,
      title: TITLES[name],
      audience: ctx.audience,
      lang,
      info,
      sections: built.sections,
      notes: [admin ? NOTES.postedOnly : NOTES.publishedOnly, ...built.notes],
      reportId,
      generatedAt,
      page,
      fileName: `gp-finance-${name}-${scopeSlug}-${f.from}_${f.to}${page ? `-p${page.page}` : ''}${admin ? '-internal' : ''}`,
    };
    const format: ExportFormat = query.format;
    const body = format === 'csv' ? renderCsv(doc, query.amountFormat) : await renderPdf(doc);
    return {
      body,
      contentType: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf',
      fileName: `${doc.fileName}.${format}`,
      reportId,
      sha256: createHash('sha256').update(body).digest('hex'),
      page,
    };
  }

  /** "Funding source: 15th FC; Scheme: SBM-G" in the report language (names, not IDs). */
  private async filterText(ctx: AnalyticsContext, query: ExportQuery): Promise<string> {
    const f = ctx.filter;
    const lang = ctx.lang;
    const parts: string[] = [];
    const add = (label: Bilingual, value: unknown) => {
      if (value) parts.push(`${label[lang]}: ${resolveLocalized(value, lang)}`);
    };
    const [account, source, scheme, category, project] = await Promise.all([
      f.fundAccountId
        ? this.prisma.fundAccount.findUnique({
            where: { id: f.fundAccountId },
            select: { code: true, name: true },
          })
        : null,
      f.fundSourceId
        ? this.prisma.fundSource.findUnique({ where: { id: f.fundSourceId }, select: { name: true } })
        : null,
      f.schemeId
        ? this.prisma.scheme.findUnique({ where: { id: f.schemeId }, select: { name: true } })
        : null,
      f.categoryId
        ? this.prisma.expenseCategory.findUnique({ where: { id: f.categoryId }, select: { name: true } })
        : null,
      f.projectId
        ? this.prisma.project.findUnique({ where: { id: f.projectId }, select: { title: true } })
        : null,
    ]);
    if (account)
      parts.push(
        `${{ en: 'Fund account', gu: 'ભંડોળ ખાતું' }[lang]}: ${account.code} ${resolveLocalized(account.name, lang) ?? ''}`.trim(),
      );
    add({ en: 'Funding source', gu: 'ભંડોળ સ્ત્રોત' }, source?.name);
    add({ en: 'Scheme', gu: 'યોજના' }, scheme?.name);
    add({ en: 'Expense category', gu: 'ખર્ચનો પ્રકાર' }, category?.name);
    add({ en: 'Work', gu: 'કામ' }, project?.title);
    if (query.direction)
      parts.push(
        `${{ en: 'Direction', gu: 'દિશા' }[lang]}: ${ENUM_LABELS.direction[query.direction]?.[lang] ?? query.direction}`,
      );
    if (ctx.audience === 'ADMIN' && f.allowedAccountIds) {
      parts.push(
        lang === 'gu'
          ? `તમારા માટે મંજૂર ${f.allowedAccountIds.length} ભંડોળ ખાતાં સુધી મર્યાદિત`
          : `Limited to the ${f.allowedAccountIds.length} fund account(s) you may view`,
      );
    }
    return parts.length > 0 ? parts.join('; ') : lang === 'gu' ? 'કોઈ નહીં' : 'None';
  }
}
