import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { type Job, type Queue } from 'bullmq';
import { AppConfigService } from '../../config/app-config.service';
import { FinanceReconciliationService } from './reconciliation.service';

export const FINANCE_RECONCILIATION_QUEUE = 'finance-reconciliation';
const SCHEDULER_ID = 'finance-reconciliation-nightly';

/** Registers the nightly schedule (idempotent upsert; removed when the setting is "off"). */
@Injectable()
export class FinanceReconciliationScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(FinanceReconciliationScheduler.name);

  constructor(
    @InjectQueue(FINANCE_RECONCILIATION_QUEUE) private readonly queue: Queue,
    private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const pattern = this.config.get('FINANCE_RECONCILIATION_CRON');
    if (pattern === 'off') {
      await this.queue.removeJobScheduler(SCHEDULER_ID);
      return;
    }
    await this.queue.upsertJobScheduler(
      SCHEDULER_ID,
      { pattern, tz: 'Asia/Kolkata' },
      { name: 'reconcile', data: {}, opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } } },
    );
    this.logger.log(`Finance reconciliation scheduled (${pattern}, Asia/Kolkata)`);
  }
}

/** Worker: runs the read-only reconciliation over all Panchayats and stores the report in the audit log. */
@Processor(FINANCE_RECONCILIATION_QUEUE)
export class FinanceReconciliationProcessor extends WorkerHost {
  constructor(private readonly reconciliation: FinanceReconciliationService) {
    super();
  }

  async process(job: Job<{ gramPanchayatId?: string }>): Promise<{ ok: boolean; discrepancies: number }> {
    const report = await this.reconciliation.runAndStore(
      job.data.gramPanchayatId ?? null,
      null,
      `job:${job.id}`,
    );
    return { ok: report.ok, discrepancies: report.discrepancies.length };
  }
}
