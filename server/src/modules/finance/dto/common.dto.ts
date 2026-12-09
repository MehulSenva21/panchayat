import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

/** Money is sent as a decimal string with at most two decimals ("12500.50"), never a JSON number. */
export const AMOUNT_PATTERN = /^(?!0+(\.0{1,2})?$)\d{1,13}(\.\d{1,2})?$/;
export const AMOUNT_OR_ZERO_PATTERN = /^\d{1,13}(\.\d{1,2})?$/;
export const AMOUNT_MESSAGE =
  'amount must be a positive decimal string with at most two decimals, e.g. "12500.50"';
export const DATE_MESSAGE = 'must be a date in the form YYYY-MM-DD';
export const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const FY_MESSAGE = 'financialYear must look like 2026-27';
export const FINANCIAL_YEAR = /^\d{4}-\d{2}$/;

/** Bilingual text; both languages required (fund accounts, categories). */
export class BilingualTextDto {
  @ApiProperty({ example: 'Own funds (bank)' })
  @IsString()
  @Length(1, 300)
  en!: string;

  @ApiProperty({ example: 'પોતાનું ભંડોળ (બેંક)' })
  @IsString()
  @Length(1, 300)
  gu!: string;
}

/** Text in at least one language (descriptions). */
export class LocalizedTextDto {
  @ApiPropertyOptional({ example: 'Street light repairs, ward 2' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  en?: string;

  @ApiPropertyOptional({ example: 'વોર્ડ ૨ માં સ્ટ્રીટ લાઇટ સમારકામ' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  gu?: string;
}

export class ReasonDto {
  @ApiProperty({ example: 'Wrong amount entered; corrected entry follows' })
  @IsString()
  @Length(3, 1000)
  reason!: string;
}

export class CommentDto {
  @ApiPropertyOptional({ example: 'Checked against the bank statement' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;
}

export class RejectDto {
  @ApiProperty({ example: 'Bill copy missing' })
  @IsString()
  @Length(3, 2000)
  comment!: string;
}

export const Amount = () => Matches(AMOUNT_PATTERN, { message: AMOUNT_MESSAGE });
export const IsoDate = () => Matches(ISO_DATE, { message: `$property ${DATE_MESSAGE}` });
export const FinancialYear = () => Matches(FINANCIAL_YEAR, { message: FY_MESSAGE });
