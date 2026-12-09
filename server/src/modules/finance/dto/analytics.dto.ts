import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
import { MAX_PAGE_SIZE } from '../../../common/dto/pagination.dto';
import { FinancialYear, IsoDate } from './common.dto';

/** Period and dimension filters shared by admin and public analytics (FINANCE-DASHBOARD §3.1). */
export class PublicAnalyticsQueryDto {
  @ApiPropertyOptional({ enum: ['en', 'gu'], description: 'Response language (or Accept-Language)' })
  @IsOptional()
  @IsIn(['en', 'gu'])
  lang?: 'en' | 'gu';

  @ApiPropertyOptional({ example: '2026-27', description: 'Default: the current financial year' })
  @IsOptional()
  @FinancialYear()
  financialYear?: string;

  @ApiPropertyOptional({ example: '2026-05', description: 'One calendar month (overrides financialYear)' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must look like 2026-05' })
  month?: string;

  @ApiPropertyOptional({
    example: '2026-04-01',
    description: 'Date range start (with `to`; overrides the others)',
  })
  @IsOptional()
  @IsoDate()
  from?: string;

  @ApiPropertyOptional({ example: '2026-06-30' })
  @IsOptional()
  @IsoDate()
  to?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  fundSourceId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  schemeId?: string;

  @ApiPropertyOptional({ description: 'Expense category' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ example: '2024-25,2025-26,2026-27', description: 'yearly / balances only (max 10)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}(,\d{4}-\d{2}){0,9}$/, {
    message: 'years must be a comma-separated list like 2025-26,2026-27',
  })
  years?: string;
}

export class AdminAnalyticsQueryDto extends PublicAnalyticsQueryDto {
  @ApiPropertyOptional({ description: 'Panchayat (or use scopeLevel + scopeId)' })
  @IsOptional()
  @IsUUID()
  gramPanchayatId?: string;

  @ApiPropertyOptional({ enum: ['PANCHAYAT', 'TALUKA', 'DISTRICT', 'STATE'] })
  @IsOptional()
  @IsIn(['PANCHAYAT', 'TALUKA', 'DISTRICT', 'STATE'])
  scopeLevel?: 'PANCHAYAT' | 'TALUKA' | 'DISTRICT' | 'STATE';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  scopeId?: string;

  @ApiPropertyOptional({ description: 'Admin only' })
  @IsOptional()
  @IsUUID()
  fundAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  projectId?: string;
}

const DIRECTIONS = ['INCOME', 'EXPENSE', 'TRANSFER_IN', 'TRANSFER_OUT'] as const;

export class AdminTransactionsQueryDto extends AdminAnalyticsQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize: number = 20;

  @ApiPropertyOptional({ enum: DIRECTIONS })
  @IsOptional()
  @IsIn(DIRECTIONS)
  direction?: (typeof DIRECTIONS)[number];
}

export class PublicTransactionsQueryDto extends PublicAnalyticsQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize: number = 20;

  @ApiPropertyOptional({ enum: ['INCOME', 'EXPENSE'] })
  @IsOptional()
  @IsIn(['INCOME', 'EXPENSE'])
  direction?: 'INCOME' | 'EXPENSE';
}
