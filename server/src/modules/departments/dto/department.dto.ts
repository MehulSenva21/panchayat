import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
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

/** Departments sit at a national, state, district or taluka level. */
export const DEPARTMENT_LEVELS = ['NATIONAL', 'STATE', 'DISTRICT', 'TALUKA'] as const;
export type DepartmentLevel = (typeof DEPARTMENT_LEVELS)[number];
export const DEPARTMENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;
const PHONE = /^\+?[0-9][0-9 -]{5,18}$/;

/** Name in English and/or Gujarati; at least one is required (checked by the service). */
export class DepartmentNameDto {
  @ApiPropertyOptional({ example: 'Water Supply' })
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @Length(1, 200)
  en?: string;

  @ApiPropertyOptional({ example: 'પાણી પુરવઠા' })
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @Length(1, 200)
  gu?: string;
}

export class DepartmentTextDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @MaxLength(2000)
  en?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @MaxLength(2000)
  gu?: string;
}

class DepartmentContactFields {
  @ApiPropertyOptional({ nullable: true, example: '+91 2762 222222' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Transform(trim)
  @Matches(PHONE, { message: 'phone: digits, spaces and dashes, optionally starting with +' })
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Transform(trim)
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'https://example.gov.in' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Transform(trim)
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(500)
  website?: string | null;

  @ApiPropertyOptional({ type: DepartmentTextDto, nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @ValidateNested()
  @Type(() => DepartmentTextDto)
  description?: DepartmentTextDto | null;
}

export class CreateDepartmentDto extends DepartmentContactFields {
  @ApiProperty({ example: 'WATER-SUPPLY', description: 'Unique; upper-case letters, digits, "_" and "-"' })
  @Transform(toUpper)
  @Matches(DEPARTMENT_CODE, { message: 'code: up to 64 upper-case letters, digits, "_" or "-"' })
  code!: string;

  @ApiProperty({ type: DepartmentNameDto })
  @ValidateNested()
  @Type(() => DepartmentNameDto)
  name!: DepartmentNameDto;

  @ApiProperty({ enum: DEPARTMENT_LEVELS, description: 'Where the department works' })
  @IsIn(DEPARTMENT_LEVELS)
  level!: DepartmentLevel;

  @ApiPropertyOptional({ description: 'The state, district or taluka; omit for NATIONAL' })
  @ValidateIf((o: CreateDepartmentDto) => o.level !== 'NATIONAL')
  @IsUUID()
  scopeId?: string;
}

export class UpdateDepartmentDto extends DepartmentContactFields {
  @ApiPropertyOptional({ type: DepartmentNameDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DepartmentNameDto)
  name?: DepartmentNameDto;

  @ApiPropertyOptional({ description: 'false deactivates it (not offered in forms; officers keep it)' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ enum: DEPARTMENT_LEVELS, description: 'Changing the level or area needs a reason' })
  @IsOptional()
  @IsIn(DEPARTMENT_LEVELS)
  level?: DepartmentLevel;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  scopeId?: string;

  @ApiPropertyOptional({ description: 'Required when the level or area changes (kept in the history)' })
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @Length(3, 1000)
  reason?: string;
}

export class DepartmentListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Part of the name (English or Gujarati) or code' })
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: ['all', 'active', 'inactive'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'active', 'inactive'])
  status: 'all' | 'active' | 'inactive' = 'all';

  @ApiPropertyOptional({ enum: DEPARTMENT_LEVELS })
  @IsOptional()
  @IsIn(DEPARTMENT_LEVELS)
  level?: DepartmentLevel;

  @ApiPropertyOptional({
    description: 'Departments of this state (state level, or a district / taluka in it)',
  })
  @IsOptional()
  @IsUUID()
  stateId?: string;
}

/** Departments that may work at a place (for officer forms): active, confirmed, covering the place. */
export class DepartmentOptionsQueryDto {
  @ApiPropertyOptional()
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
}
