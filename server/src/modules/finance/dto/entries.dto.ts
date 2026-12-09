import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { ContentStatus, PaymentMode, PublicationStatus, RevenueType } from '../../../generated/prisma/enums';
import { Amount, FinancialYear, IsoDate, LocalizedTextDto } from './common.dto';

const ENTRY_TYPES = ['ORIGINAL', 'ADJUSTMENT'] as const;
type CreatableEntryType = (typeof ENTRY_TYPES)[number];

/** ORIGINAL, or an authorised ADJUSTMENT (reason + evidence document required; REVERSALs use /reversal). */
class CorrectionFields {
  @ApiPropertyOptional({
    enum: ENTRY_TYPES,
    default: 'ORIGINAL',
    description: 'ADJUSTMENT = standalone correction; needs correctionReason and an evidence document',
  })
  @IsOptional()
  @IsIn(ENTRY_TYPES)
  entryType?: CreatableEntryType;

  @ApiPropertyOptional({ description: 'Required for ADJUSTMENT' })
  @ValidateIf((o: CorrectionFields) => o.entryType === 'ADJUSTMENT' || o.correctionReason !== undefined)
  @IsString()
  @Length(3, 1000)
  correctionReason?: string;
}

// ----- allocations (sanctions; never income) -----
export class CreateAllocationDto {
  @ApiProperty()
  @IsUUID()
  gramPanchayatId!: string;

  @ApiProperty({ example: '2026-27' })
  @FinancialYear()
  financialYear!: string;

  @ApiProperty()
  @IsUUID()
  fundSourceId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  schemeId?: string;

  @ApiProperty({ example: '2400000.00' })
  @Amount()
  sanctionedAmount!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  orderNumber?: string;

  @ApiPropertyOptional({ example: '2026-04-10' })
  @IsOptional()
  @IsoDate()
  orderDate?: string;

  @ApiPropertyOptional({ type: LocalizedTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalizedTextDto)
  purpose?: LocalizedTextDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  documentFileId?: string;
}
export class UpdateAllocationDto extends PartialType(
  OmitType(CreateAllocationDto, ['gramPanchayatId'] as const),
) {}

// ----- grant releases (income on receivedOn) -----
export class CreateReleaseDto extends CorrectionFields {
  @ApiProperty()
  @IsUUID()
  allocationId!: string;

  @ApiProperty({ description: 'Account credited' })
  @IsUUID()
  fundAccountId!: string;

  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  @Max(99)
  installmentNumber!: number;

  @ApiProperty({ example: '1200000.00' })
  @Amount()
  amount!: string;

  @ApiProperty({ example: '2026-04-15', description: 'Date released by the government (information only)' })
  @IsoDate()
  releasedOn!: string;

  @ApiPropertyOptional({
    example: '2026-04-18',
    description: 'Date credited to the fund account (D2); decides day, month and FY. Required to post.',
  })
  @IsOptional()
  @IsoDate()
  receivedOn?: string;

  @ApiPropertyOptional({ description: 'PFMS / UTR reference (never shown publicly)' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  transactionReference?: string;

  @ApiPropertyOptional({ description: 'Evidence; required for ADJUSTMENT' })
  @IsOptional()
  @IsUUID()
  documentFileId?: string;
}
export class UpdateReleaseDto extends PartialType(
  OmitType(CreateReleaseDto, ['allocationId', 'entryType'] as const),
) {}

// ----- own-source revenue receipts (income on receivedOn) -----
export class CreateReceiptDto extends CorrectionFields {
  @ApiProperty()
  @IsUUID()
  gramPanchayatId!: string;

  @ApiProperty({ enum: RevenueType })
  @IsIn(Object.values(RevenueType))
  revenueType!: RevenueType;

  @ApiProperty({ description: 'Account the money was received into' })
  @IsUUID()
  fundAccountId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  fundSourceId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  schemeId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  accountHeadId?: string;

  @ApiProperty({ example: '185000.00' })
  @Amount()
  amount!: string;

  @ApiProperty({ example: '2026-04-30', description: 'Date actually received (D2)' })
  @IsoDate()
  receivedOn!: string;

  @ApiPropertyOptional({
    example: '2026-04-01',
    description: 'Collection period start (default: receivedOn)',
  })
  @IsOptional()
  @IsoDate()
  periodStart?: string;

  @ApiPropertyOptional({ example: '2026-04-30', description: 'Collection period end (default: receivedOn)' })
  @IsOptional()
  @IsoDate()
  periodEnd?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  referenceNumber?: string;

  @ApiPropertyOptional({ type: LocalizedTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalizedTextDto)
  description?: LocalizedTextDto;

  @ApiPropertyOptional({ description: 'Receipt / challan scan; required for ADJUSTMENT' })
  @IsOptional()
  @IsUUID()
  documentFileId?: string;
}
export class UpdateReceiptDto extends PartialType(
  OmitType(CreateReceiptDto, ['gramPanchayatId', 'entryType'] as const),
) {}

// ----- expenses (payments, counted on paymentDate) -----
export class CreateExpenseDto extends CorrectionFields {
  @ApiProperty()
  @IsUUID()
  gramPanchayatId!: string;

  @ApiProperty({ description: 'Account paid from' })
  @IsUUID()
  fundAccountId!: string;

  @ApiProperty({ description: 'Active expense category (D4)' })
  @IsUUID()
  categoryId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  fundSourceId?: string;

  @ApiPropertyOptional({ description: "Filled from the project's scheme when omitted (D5)" })
  @IsOptional()
  @IsUUID()
  schemeId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  budgetLineId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  accountHeadId?: string;

  @ApiProperty({
    type: LocalizedTextDto,
    description: 'Purpose of the payment (shown publicly once published)',
  })
  @ValidateNested()
  @Type(() => LocalizedTextDto)
  description!: LocalizedTextDto;

  @ApiProperty({ example: '450000.00' })
  @Amount()
  amount!: string;

  @ApiProperty({ example: '2026-04-25', description: 'Date paid (cash basis, D9)' })
  @IsoDate()
  paymentDate!: string;

  @ApiPropertyOptional({ enum: PaymentMode, default: 'PFMS' })
  @IsOptional()
  @IsIn(Object.values(PaymentMode))
  paymentMode?: PaymentMode;

  @ApiPropertyOptional({ description: 'Unique per Panchayat and FY (never shown publicly)' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  voucherNumber?: string;

  @ApiPropertyOptional({ description: 'PFMS / UTR / cheque number (never shown publicly)' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  transactionReference?: string;

  @ApiPropertyOptional({ description: 'Never shown publicly (D8)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  payeeName?: string;

  @ApiPropertyOptional({ example: '2026-04-20' })
  @IsOptional()
  @IsoDate()
  invoiceDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  invoiceNumber?: string;

  @ApiPropertyOptional({ description: 'Bill scan; required for ADJUSTMENT' })
  @IsOptional()
  @IsUUID()
  billFileId?: string;
}
export class UpdateExpenseDto extends PartialType(
  OmitType(CreateExpenseDto, ['gramPanchayatId', 'entryType'] as const),
) {}

// ----- fund transfers (between two accounts of one Panchayat; never income or expense) -----
export class CreateTransferDto extends CorrectionFields {
  @ApiProperty()
  @IsUUID()
  gramPanchayatId!: string;

  @ApiProperty()
  @IsUUID()
  fromFundAccountId!: string;

  @ApiProperty()
  @IsUUID()
  toFundAccountId!: string;

  @ApiProperty({ example: '200000.00' })
  @Amount()
  amount!: string;

  @ApiProperty({ example: '2026-06-01' })
  @IsoDate()
  transferredOn!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  transactionReference?: string;

  @ApiPropertyOptional({ type: LocalizedTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalizedTextDto)
  description?: LocalizedTextDto;

  @ApiPropertyOptional({ description: 'Deposit slip; required for ADJUSTMENT' })
  @IsOptional()
  @IsUUID()
  documentFileId?: string;
}
export class UpdateTransferDto extends PartialType(
  OmitType(CreateTransferDto, ['gramPanchayatId', 'entryType'] as const),
) {}

// ----- reversal -----
export class ReversalDto {
  @ApiProperty({ example: 'Amount entered as 48,000 instead of 40,800' })
  @IsString()
  @Length(3, 1000)
  reason!: string;

  @ApiPropertyOptional({ description: 'Evidence document' })
  @IsOptional()
  @IsUUID()
  documentFileId?: string;
}

// ----- lists -----
export class EntryListQueryDto extends PaginationQueryDto {
  @ApiProperty()
  @IsUUID()
  gramPanchayatId!: string;

  @ApiPropertyOptional({ enum: ['DRAFT', 'SUBMITTED', 'VERIFIED', 'APPROVED', 'POSTED'] })
  @IsOptional()
  @IsIn(['DRAFT', 'SUBMITTED', 'VERIFIED', 'APPROVED', 'POSTED'])
  postingStatus?: ContentStatus;

  @ApiPropertyOptional({ enum: PublicationStatus })
  @IsOptional()
  @IsIn(Object.values(PublicationStatus))
  publicationStatus?: PublicationStatus;

  @ApiPropertyOptional({ example: '2026-27' })
  @IsOptional()
  @FinancialYear()
  financialYear?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  fundAccountId?: string;

  @ApiPropertyOptional({ enum: ['ORIGINAL', 'REVERSAL', 'ADJUSTMENT'] })
  @IsOptional()
  @IsIn(['ORIGINAL', 'REVERSAL', 'ADJUSTMENT'])
  entryType?: 'ORIGINAL' | 'REVERSAL' | 'ADJUSTMENT';
}
