import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaClient } from '../../generated/prisma/client';
import { GUJARATI_PROBE, unicodeSupportProblems } from './database-checks';

/**
 * Every application connection runs its session in UTC, whatever the server or database default is.
 * The Prisma pg adapter sends DateTime parameters as UTC wall-clock text without an offset, and
 * PostgreSQL reads such text in the session time zone: on a server left at Asia/Kolkata (initdb copies
 * the machine's zone) every stored instant would land 5 h 30 min early. Sent as a libpq startup
 * parameter, so it applies from the first statement of every pooled connection and outranks
 * ALTER DATABASE / ALTER ROLE settings.
 */
export const SESSION_TIME_ZONE = 'UTC';
export const SESSION_OPTIONS = `-c TimeZone=${SESSION_TIME_ZONE}`;

/** Single shared Prisma client (node-postgres driver adapter, Prisma 7). */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor(config: AppConfigService) {
    super({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL'),
        max: config.get('DATABASE_POOL_MAX'),
        options: SESSION_OPTIONS,
      }),
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    await this.assertUnicodeSupport();
    await this.assertSessionTimeZone();
    this.logger.log('Database connection ready');
  }

  /** Refuses to start if the session time zone did not take (e.g. a pooler that drops startup options). */
  async assertSessionTimeZone(): Promise<void> {
    const [row] = await this.$queryRaw<{ zone: string }[]>`SELECT current_setting('TimeZone') AS zone`;
    if (row.zone !== SESSION_TIME_ZONE) {
      throw new Error(
        `Database session time zone is ${row.zone}, expected ${SESSION_TIME_ZONE}: timestamps would be stored shifted`,
      );
    }
  }

  /** Refuses to start on a database that would corrupt or fail to search Gujarati text. */
  async assertUnicodeSupport(): Promise<void> {
    const [row] = await this.$queryRaw<{ encoding: string; echoed: string; has_trgm: boolean }[]>`
      SELECT pg_encoding_to_char(d.encoding)::text AS encoding,
             ${GUJARATI_PROBE}::text AS echoed,
             EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') AS has_trgm
        FROM pg_database d WHERE d.datname = current_database()`;
    let trigramSimilarity: number | null = null;
    if (row.has_trgm) {
      const [sim] = await this.$queryRaw<{ value: number }[]>`
        SELECT similarity(${GUJARATI_PROBE}::text, ${GUJARATI_PROBE}::text)::float8 AS value`;
      trigramSimilarity = sim.value;
    }
    const problems = unicodeSupportProblems({
      encoding: row.encoding,
      echoed: row.echoed,
      trigramSimilarity,
    });
    if (problems.length > 0) {
      throw new Error(`Database is not ready for Gujarati content: ${problems.join('; ')}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /** Lightweight connectivity check used by the readiness probe. */
  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }
}
