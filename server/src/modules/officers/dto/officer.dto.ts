import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';

const nfc = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.normalize('NFC').trim() : value;
const toUpper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export const JURISDICTION_LEVELS = ['NATIONAL', 'STATE', 'DISTRICT', 'TALUKA', 'PANCHAYAT'] as const;
export type JurisdictionLevel = (typeof JURISDICTION_LEVELS)[number];
export const OFFICER_STATUSES = ['ACTIVE', 'ON_LEAVE', 'INACTIVE', 'RETIRED'] as const;
export type OfficerStatusValue = (typeof OFFICER_STATUSES)[number];
export const EMPLOYMENT_TYPES = ['PERMANENT', 'CONTRACT', 'DEPUTATION', 'OUTSOURCED'] as const;
export const EMPLOYEE_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$/;
const CODE = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;
const PHONE = /^\+?[0-9][0-9 -]{5,18}$/;

function localizedDto(max: number) {
  class LocalizedDto {
    @ApiPropertyOptional()
    @IsOptional()
    @Transform(nfc)
    @IsString()
    @Length(1, max)
    en?: string;

    @ApiPropertyOptional()
    @IsOptional()
    @Transform(nfc)
    @IsString()
    @Length(1, max)
    gu?: string;
  }
  return LocalizedDto;
}

/** Short text in English and/or Gujarati (names, designations); one language is required. */
export class ShortTextDto extends localizedDto(200) {}
/** Longer text in English and/or Gujarati (addresses, responsibilities, descriptions). */
export class LongTextDto extends localizedDto(2000) {}

// ----- officer types --------------------------------------------------------------------------

export class CreateOfficerTypeDto {
  @ApiProperty({ example: 'ENGINEER' })
  @Transform(toUpper)
  @Matches(CODE, { message: 'code: up to 64 upper-case letters, digits, "_" or "-"' })
  code!: string;

  @ApiProperty({ type: ShortTextDto })
  @ValidateNested()
  @Type(() => ShortTextDto)
  name!: ShortTextDto;

  @ApiPropertyOptional({ type: LongTextDto, nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @ValidateNested()
  @Type(() => LongTextDto)
  description?: LongTextDto | null;
}

export class UpdateOfficerTypeDto {
  @ApiPropertyOptional({ type: ShortTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ShortTextDto)
  name?: ShortTextDto;

  @ApiPropertyOptional({ type: LongTextDto, nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @ValidateNested()
  @Type(() => LongTextDto)
  description?: LongTextDto | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class OfficerTypeListQueryDto {
  @ApiPropertyOptional({ enum: ['all', 'active', 'inactive'], default: 'active' })
  @IsOptional()
  @IsIn(['all', 'active', 'inactive'])
  status: 'all' | 'active' | 'inactive' = 'active';
}

// ----- officers -------------------------------------------------------------------------------

class OfficerProfileFields {
  @ApiPropertyOptional({ nullable: true, example: '+91 2762 222222', description: 'Office number' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Transform(trim)
  @Matches(PHONE, { message: 'officePhone: digits, spaces and dashes, optionally starting with +' })
  officePhone?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Office email address' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Transform(lower)
  @IsEmail()
  @MaxLength(254)
  officeEmail?: string | null;

  @ApiPropertyOptional({ type: LongTextDto, nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @ValidateNested()
  @Type(() => LongTextDto)
  officeAddress?: LongTextDto | null;

  @ApiPropertyOptional({ type: LongTextDto, nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @ValidateNested()
  @Type(() => LongTextDto)
  responsibilities?: LongTextDto | null;

  @ApiPropertyOptional({ nullable: true, example: '2024-06-01' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString({ strict: true })
  joiningDate?: string | null;

  @ApiPropertyOptional({ enum: EMPLOYMENT_TYPES })
  @IsOptional()
  @IsIn(EMPLOYMENT_TYPES)
  employmentType?: (typeof EMPLOYMENT_TYPES)[number];
}

export class CreateOfficerDto extends OfficerProfileFields {
  @ApiProperty({ example: 'GJ/RB/2024/0012', description: 'Unique employee ID' })
  @Transform(trim)
  @Matches(EMPLOYEE_ID, { message: 'employeeId: letters, digits, "/", "_", "." and "-" (up to 64)' })
  employeeId!: string;

  @ApiProperty({ type: ShortTextDto })
  @ValidateNested()
  @Type(() => ShortTextDto)
  name!: ShortTextDto;

  @ApiProperty()
  @IsUUID()
  departmentId!: string;

  @ApiProperty()
  @IsUUID()
  officerTypeId!: string;

  @ApiProperty({ type: ShortTextDto })
  @ValidateNested()
  @Type(() => ShortTextDto)
  designation!: ShortTextDto;

  @ApiProperty({ enum: JURISDICTION_LEVELS, description: 'Where the officer is posted' })
  @IsIn(JURISDICTION_LEVELS)
  jurisdictionLevel!: JurisdictionLevel;

  @ApiPropertyOptional({ description: 'The state, district, taluka or Gram Panchayat; omit for NATIONAL' })
  @ValidateIf((o: CreateOfficerDto) => o.jurisdictionLevel !== 'NATIONAL')
  @IsUUID()
  scopeId?: string;
}

/** Profile fields, designation, type and status. The department and posting change by transfer. */
export class UpdateOfficerDto extends OfficerProfileFields {
  @ApiPropertyOptional({ type: ShortTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ShortTextDto)
  name?: ShortTextDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  officerTypeId?: string;

  @ApiPropertyOptional({ type: ShortTextDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ShortTextDto)
  designation?: ShortTextDto;

  @ApiPropertyOptional({ enum: OFFICER_STATUSES })
  @IsOptional()
  @IsIn(OFFICER_STATUSES)
  status?: OfficerStatusValue;
}

export class TransferOfficerDto {
  @ApiPropertyOptional({ description: 'The new department (default: unchanged)' })
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @ApiProperty({ enum: JURISDICTION_LEVELS })
  @IsIn(JURISDICTION_LEVELS)
  jurisdictionLevel!: JurisdictionLevel;

  @ApiPropertyOptional()
  @ValidateIf((o: TransferOfficerDto) => o.jurisdictionLevel !== 'NATIONAL')
  @IsUUID()
  scopeId?: string;

  @ApiPropertyOptional({ type: ShortTextDto, description: 'The new designation (default: unchanged)' })
  @IsOptional()
  @ValidateNested()
  @Type(() => ShortTextDto)
  designation?: ShortTextDto;

  @ApiProperty({ description: 'Kept in the assignment history' })
  @Transform(nfc)
  @IsString()
  @Length(3, 1000)
  reason!: string;

  @ApiPropertyOptional({ example: '2026-12-15', description: 'Default: today' })
  @IsOptional()
  @IsDateString({ strict: true })
  effectiveFrom?: string;
}

export class OfficerListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Part of the name (English or Gujarati) or employee ID' })
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: ['all', ...OFFICER_STATUSES], default: 'all' })
  @IsOptional()
  @IsIn(['all', ...OFFICER_STATUSES])
  status: 'all' | OfficerStatusValue = 'all';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  officerTypeId?: string;

  @ApiPropertyOptional({ description: 'Officers posted in this state (at any level below it)' })
  @IsOptional()
  @IsUUID()
  stateId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  districtId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  talukaId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  gramPanchayatId?: string;
}

export class GiveAccountDto {
  @ApiProperty({ example: '+919876543210', description: "The officer's own mobile number, used to sign in" })
  @IsString()
  @MaxLength(20)
  phone!: string;
}

export class RemoveAccountDto {
  @ApiProperty({ description: 'Why sign-in access is removed (kept with the revoked role)' })
  @Transform(nfc)
  @IsString()
  @Length(3, 300)
  reason!: string;
}
