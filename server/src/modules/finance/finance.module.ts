import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { FinanceAnalyticsService } from './analytics.service';
import { FinanceEntriesService } from './entries.service';
import { FinanceAccessService } from './finance-access.service';
import { FinanceAdminAnalyticsController, FinancePublicController } from './finance-analytics.controller';
import { FinanceEntriesController } from './finance-entries.controller';
import { FinanceAdminExportController, FinancePublicExportController } from './finance-export.controller';
import { FinanceExportService } from './export/export.service';
import { FinanceSetupController } from './finance-setup.controller';
import {
  FINANCE_RECONCILIATION_QUEUE,
  FinanceReconciliationProcessor,
  FinanceReconciliationScheduler,
} from './reconciliation.processor';
import { FinanceReconciliationService } from './reconciliation.service';
import { FinanceSetupService } from './setup.service';
import { FinanceVerificationPolicy } from './verification-policy';
import { FinanceWorkflowService } from './workflow.service';

/**
 * Stage 7 finance: entry and posting workflow, fund accounts and year closings, admin and public analytics over the
 * daily rollup, CSV / PDF exports from the same analytics, and the nightly read-only reconciliation (docs/FINANCE-BACKEND.md).
 */
@Module({
  imports: [BullModule.registerQueue({ name: FINANCE_RECONCILIATION_QUEUE })],
  // Order matters: the specific /admin/finance/* routes are registered before the generic /:collection routes.
  controllers: [
    FinanceSetupController,
    FinanceAdminAnalyticsController,
    FinanceAdminExportController,
    FinanceEntriesController,
    FinancePublicController,
    FinancePublicExportController,
  ],
  providers: [
    FinanceAccessService,
    FinanceVerificationPolicy,
    FinanceWorkflowService,
    FinanceEntriesService,
    FinanceSetupService,
    FinanceAnalyticsService,
    FinanceExportService,
    FinanceReconciliationService,
    FinanceReconciliationScheduler,
    FinanceReconciliationProcessor,
  ],
  exports: [FinanceReconciliationService],
})
export class FinanceModule {}
