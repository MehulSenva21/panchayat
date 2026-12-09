import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { EXPORT_FORMATS, type ExportFormat } from '../export/report-model';
import { AdminAnalyticsQueryDto, PublicAnalyticsQueryDto } from './analytics.dto';

/** Rows per file for the transaction detail export; larger selections are downloaded page by page. */
export const EXPORT_MAX_PAGE_SIZE = 5000;
export const EXPORT_DEFAULT_PAGE_SIZE = 1000;

const ADMIN_DIRECTIONS = ['INCOME', 'EXPENSE', 'TRANSFER_IN', 'TRANSFER_OUT'] as const;

export class AdminExportQueryDto extends AdminAnalyticsQueryDto {
  @ApiPropertyOptional({ enum: EXPORT_FORMATS, default: 'csv' })
  @IsOptional()
  @IsIn(EXPORT_FORMATS)
  format: ExportFormat = 'csv';

  @ApiPropertyOptional({
    enum: ['plain', 'inr'],
    default: 'plain',
    description: 'CSV only: plain decimals (spreadsheet sums work) or "₹15,28,550.00"',
  })
  @IsOptional()
  @IsIn(['plain', 'inr'])
  amountFormat: 'plain' | 'inr' = 'plain';

  @ApiPropertyOptional({ minimum: 1, default: 1, description: 'transactions only' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: EXPORT_MAX_PAGE_SIZE,
    default: EXPORT_DEFAULT_PAGE_SIZE,
    description: 'transactions only: rows per file',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(EXPORT_MAX_PAGE_SIZE)
  pageSize: number = EXPORT_DEFAULT_PAGE_SIZE;

  @ApiPropertyOptional({ enum: ADMIN_DIRECTIONS, description: 'transactions only' })
  @IsOptional()
  @IsIn(ADMIN_DIRECTIONS)
  direction?: (typeof ADMIN_DIRECTIONS)[number];
}

export class PublicExportQueryDto extends PublicAnalyticsQueryDto {
  @ApiPropertyOptional({ enum: EXPORT_FORMATS, default: 'csv' })
  @IsOptional()
  @IsIn(EXPORT_FORMATS)
  format: ExportFormat = 'csv';

  @ApiPropertyOptional({ enum: ['plain', 'inr'], default: 'plain' })
  @IsOptional()
  @IsIn(['plain', 'inr'])
  amountFormat: 'plain' | 'inr' = 'plain';

  @ApiPropertyOptional({ minimum: 1, default: 1, description: 'transactions only' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: EXPORT_MAX_PAGE_SIZE, default: EXPORT_DEFAULT_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(EXPORT_MAX_PAGE_SIZE)
  pageSize: number = EXPORT_DEFAULT_PAGE_SIZE;

  @ApiPropertyOptional({ enum: ['INCOME', 'EXPENSE'], description: 'transactions only' })
  @IsOptional()
  @IsIn(['INCOME', 'EXPENSE'])
  direction?: 'INCOME' | 'EXPENSE';
}
