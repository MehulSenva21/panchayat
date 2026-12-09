import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  AMOUNT_OR_ZERO_PATTERN,
  AMOUNT_MESSAGE,
  BilingualTextDto,
  FinancialYear,
  IsoDate,
  LocalizedTextDto,
} from './common.dto';

const ACCOUNT_KINDS = ['BANK', 'PFMS', 'TREASURY', 'CASH'] as const;

export class FundAccountListQueryDto {
  @ApiProperty()
  @IsUUID()
  gramPanchayatId!: string;
}

export class CreateFundAccountDto {
  @ApiProperty()
  @IsUUID()
  gramPanchayatId!: string;

  @ApiProperty({ example: 'OWN-BANK' })
  @Matches(/^[A-Z0-9][A-Z0-9_-]{0,31}$/, { message: 'code: 1-32 capital letters, digits, - or _' })
  code!: string;

  @ApiProperty({ type: BilingualTextDto })
  @ValidateNested()
  @Type(() => BilingualTextDto)
  name!: BilingualTextDto;

  @ApiProperty({ enum: ACCOUNT_KINDS, description: 'LEGACY accounts are created only by the v0.4 migration' })
  @IsIn(ACCOUNT_KINDS)
  kind!: (typeof ACCOUNT_KINDS)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  bankName?: string;

  @ApiPropertyOptional({ example: '4321', description: 'Last four digits only (D7)' })
  @IsOptional()
  @Matches(/^\d{4}$/, { message: 'accountNumberLast4 must be exactly four digits' })
  accountNumberLast4?: string;

  @ApiPropertyOptional({ description: 'Dedicate the account to one fund source' })
  @IsOptional()
  @IsUUID()
  fundSourceId?: string;

  @ApiPropertyOptional({ description: 'Dedicate the account to one scheme' })
  @IsOptional()
  @IsUUID()
  schemeId?: string;

  @ApiProperty({ example: '2026-27' })
  @FinancialYear()
  firstFinancialYear!: string;

  @ApiPropertyOptional({ example: '2026-04-01' })
  @IsOptional()
  @IsoDate()
  openedOn?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  displayOrder?: number;
}

export class UpdateFundAccountDto {
  @ApiPropertyOptional({ type: BilingualTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => BilingualTextDto)
  name?: BilingualTextDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  bankName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^\d{4}$/, { message: 'accountNumberLast4 must be exactly four digits' })
  accountNumberLast4?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  displayOrder?: number;

  @ApiPropertyOptional({ description: 'Frozen once the account is used' })
  @IsOptional()
  @Matches(/^[A-Z0-9][A-Z0-9_-]{0,31}$/)
  code?: string;
}

export class CloseFundAccountDto {
  @ApiProperty({ example: '2027-03-31' })
  @IsoDate()
  closedOn!: string;

  @ApiProperty()
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class StatementQueryDto {
  @ApiProperty({ example: '2026-27' })
  @FinancialYear()
  financialYear!: string;
}

export class CreateOpeningBalanceDto {
  @ApiProperty({ example: '300000.00', description: '>= 0' })
  @Matches(AMOUNT_OR_ZERO_PATTERN, { message: AMOUNT_MESSAGE })
  amount!: string;

  @ApiProperty({ example: 'Balance as per bank statement of 31-03-2026' })
  @IsString()
  @Length(3, 1000)
  reason!: string;

  @ApiProperty({ description: 'Bank statement / cash book page' })
  @IsUUID()
  evidenceFileId!: string;

  @ApiPropertyOptional({ description: 'Correction: the posted INITIAL version this one supersedes' })
  @IsOptional()
  @IsUUID()
  supersedesId?: string;
}

export class RoleAssignmentFundAccountsDto {
  @ApiProperty({ type: [String], description: 'Empty = all fund accounts of the Panchayat' })
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  fundAccountIds!: string[];
}

// ----- expense categories (D4) -----
export class CategoryListQueryDto {
  @ApiPropertyOptional({ description: 'Platform categories plus this state’s' })
  @IsOptional()
  @IsUUID()
  stateId?: string;

  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  includeInactive?: 'true' | 'false';
}

export class CreateCategoryDto {
  @ApiProperty({ example: 'ROAD_CONSTRUCTION' })
  @Matches(/^[A-Z][A-Z0-9_]{1,47}$/, { message: 'code: capital letters, digits and _' })
  code!: string;

  @ApiPropertyOptional({ description: 'Omit for a platform category' })
  @IsOptional()
  @IsUUID()
  stateId?: string;

  @ApiProperty({ type: BilingualTextDto })
  @ValidateNested()
  @Type(() => BilingualTextDto)
  name!: BilingualTextDto;

  @ApiPropertyOptional({ type: LocalizedTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalizedTextDto)
  description?: LocalizedTextDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  sortOrder?: number;
}

export class UpdateCategoryDto {
  @ApiPropertyOptional({ type: BilingualTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => BilingualTextDto)
  name?: BilingualTextDto;

  @ApiPropertyOptional({ type: LocalizedTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalizedTextDto)
  description?: LocalizedTextDto;

  @ApiPropertyOptional({ description: 'Frozen once the category is used' })
  @IsOptional()
  @Matches(/^[A-Z][A-Z0-9_]{1,47}$/)
  code?: string;
}

export class CategoryOrderDto {
  @ApiProperty({ type: [String], description: 'Category ids in display order' })
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  ids!: string[];
}

// ----- year closing (D3) -----
export class YearClosingRequestDto {
  @ApiProperty()
  @IsUUID()
  gramPanchayatId!: string;

  @ApiProperty({ example: '2026-27' })
  @FinancialYear()
  financialYear!: string;
}

export class CreateYearClosingDto extends YearClosingRequestDto {
  @ApiPropertyOptional({ description: 'Required for a re-closing (version > 1)' })
  @IsOptional()
  @IsString()
  @Length(3, 1000)
  reason?: string;
}

export class YearClosingListQueryDto {
  @ApiProperty()
  @IsUUID()
  gramPanchayatId!: string;
}

export class PublicationDto {
  @ApiProperty()
  @IsUUID()
  gramPanchayatId!: string;

  @ApiProperty({
    example: '2026-05-31',
    description: 'Publish all posted, unpublished entries dated up to this day',
  })
  @IsoDate()
  through!: string;
}
