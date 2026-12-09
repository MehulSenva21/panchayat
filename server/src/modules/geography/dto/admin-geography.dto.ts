import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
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
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';

/** Same normalisation as the database CHECKs: Unicode NFC, trimmed. */
const nfc = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.normalize('NFC').trim() : value;

/** District, taluka and village codes (DB CHECK). */
export const PLACE_CODE = /^[A-Z0-9][A-Z0-9-]{0,15}$/;
const toUpper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

/** A place name in English and/or Gujarati; at least one is required (checked by the service). */
export class PlaceNameDto {
  @ApiPropertyOptional({ example: 'Mehsana' })
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @Length(1, 150)
  en?: string;

  @ApiPropertyOptional({ example: 'મહેસાણા' })
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @Length(1, 150)
  gu?: string;
}

/** Optional description in English and/or Gujarati. */
export class PlaceTextDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @MaxLength(1000)
  en?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @MaxLength(1000)
  gu?: string;
}

class PlaceFieldsDto {
  @ApiProperty({ type: PlaceNameDto })
  @ValidateNested()
  @Type(() => PlaceNameDto)
  name!: PlaceNameDto;

  @ApiPropertyOptional({ type: PlaceTextDto, nullable: true, description: 'null clears it' })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @ValidateNested()
  @Type(() => PlaceTextDto)
  description?: PlaceTextDto | null;
}

class PlaceUpdateDto {
  @ApiPropertyOptional({ type: PlaceNameDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlaceNameDto)
  name?: PlaceNameDto;

  @ApiPropertyOptional({ type: PlaceTextDto, nullable: true, description: 'null clears it' })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @ValidateNested()
  @Type(() => PlaceTextDto)
  description?: PlaceTextDto | null;

  @ApiPropertyOptional({ description: 'false deactivates (hidden from pickers; existing records keep it)' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

// ----- countries -----------------------------------------------------------------------

const COUNTRY_CODE = /^[A-Z]{2}$/;

export class CreateCountryDto extends PlaceFieldsDto {
  @ApiProperty({ example: 'IN', description: 'ISO 3166-1 alpha-2 code; unique' })
  @Transform(toUpper)
  @Matches(COUNTRY_CODE, { message: 'code: two letters (ISO 3166-1), e.g. IN' })
  code!: string;
}

export class UpdateCountryDto extends PlaceUpdateDto {
  @ApiPropertyOptional({ example: 'IN' })
  @IsOptional()
  @Transform(toUpper)
  @Matches(COUNTRY_CODE, { message: 'code: two letters (ISO 3166-1), e.g. IN' })
  code?: string;
}

// ----- states --------------------------------------------------------------------------

export class CreateStateDto extends PlaceFieldsDto {
  @ApiPropertyOptional({
    description: 'The country. May be left out while only one country exists (then that one).',
  })
  @IsOptional()
  @IsUUID()
  countryId?: string;

  @ApiProperty({ example: 'GJ', description: 'Short code used in ticket numbers; unique' })
  @Transform(toUpper)
  @Matches(/^[A-Z0-9]{1,8}$/, { message: 'code: up to 8 upper-case letters or digits' })
  code!: string;

  @ApiPropertyOptional({ example: 'gu', description: 'A registered language' })
  @IsOptional()
  @Matches(/^[a-z]{2,3}$/)
  defaultLanguageCode?: string;
}

export class UpdateStateDto extends PlaceUpdateDto {
  @ApiPropertyOptional({ example: 'GJ' })
  @IsOptional()
  @Transform(toUpper)
  @Matches(/^[A-Z0-9]{1,8}$/, { message: 'code: up to 8 upper-case letters or digits' })
  code?: string;

  @ApiPropertyOptional({ example: 'gu' })
  @IsOptional()
  @Matches(/^[a-z]{2,3}$/)
  defaultLanguageCode?: string;
}

// ----- districts and talukas -----------------------------------------------------------

export class CreateDistrictDto extends PlaceFieldsDto {
  @ApiProperty()
  @IsUUID()
  stateId!: string;

  @ApiPropertyOptional({ example: 'MSN', description: 'Unique within the state' })
  @IsOptional()
  @Transform(toUpper)
  @Matches(PLACE_CODE, { message: 'code: up to 16 upper-case letters, digits or dashes' })
  code?: string;
}

export class UpdateDistrictDto extends PlaceUpdateDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @Transform(toUpper)
  @Matches(PLACE_CODE, { message: 'code: up to 16 upper-case letters, digits or dashes' })
  code?: string | null;
}

export class CreateTalukaDto extends PlaceFieldsDto {
  @ApiProperty()
  @IsUUID()
  districtId!: string;

  @ApiPropertyOptional({ example: 'KADI', description: 'Unique within the district' })
  @IsOptional()
  @Transform(toUpper)
  @Matches(PLACE_CODE, { message: 'code: up to 16 upper-case letters, digits or dashes' })
  code?: string;
}

export class UpdateTalukaDto extends UpdateDistrictDto {}

// ----- Gram Panchayats -------------------------------------------------------------------

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export class CreatePanchayatDto {
  @ApiProperty()
  @IsUUID()
  talukaId!: string;

  @ApiProperty({ type: PlaceNameDto })
  @ValidateNested()
  @Type(() => PlaceNameDto)
  name!: PlaceNameDto;

  @ApiProperty({ example: 'daran', description: 'URL name, unique on the platform' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @Length(2, 180)
  @Matches(SLUG, { message: 'slug: lower-case words and dashes' })
  slug!: string;

  @ApiPropertyOptional({ description: 'Local Government Directory code' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99999999)
  lgdCode?: number;

  @ApiPropertyOptional({ description: '"Juth" Panchayat covering more than one village' })
  @IsOptional()
  @IsBoolean()
  isGroupPanchayat?: boolean;
}

export class UpdatePanchayatDto {
  @ApiPropertyOptional({ type: PlaceNameDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlaceNameDto)
  name?: PlaceNameDto;

  @ApiPropertyOptional()
  @IsOptional()
  @Length(2, 180)
  @Matches(SLUG, { message: 'slug: lower-case words and dashes' })
  slug?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isGroupPanchayat?: boolean;

  @ApiPropertyOptional({ description: 'Onboarded: visible on the public website and in pickers' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

// ----- villages ----------------------------------------------------------------------------

export class CreateVillageDto extends PlaceFieldsDto {
  @ApiPropertyOptional({
    description: 'The taluka of the village. Required unless gramPanchayatId is given (then its taluka).',
  })
  @IsOptional()
  @IsUUID()
  talukaId?: string;

  @ApiPropertyOptional({ description: 'Optional: the Gram Panchayat, in the same taluka' })
  @IsOptional()
  @IsUUID()
  gramPanchayatId?: string;

  @ApiPropertyOptional({ description: 'Unique within the taluka' })
  @IsOptional()
  @Transform(toUpper)
  @Matches(PLACE_CODE, { message: 'code: up to 16 upper-case letters, digits or dashes' })
  code?: string;

  @ApiPropertyOptional({ example: '382715' })
  @IsOptional()
  @Matches(/^[1-9][0-9]{5}$/, { message: 'pincode: six digits' })
  pincode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99999999)
  lgdCode?: number;
}

export class UpdateVillageDto extends PlaceUpdateDto {
  @ApiPropertyOptional({
    description:
      'Links a village that has no Gram Panchayat yet (one in its taluka). Once set it cannot be changed.',
  })
  @IsOptional()
  @IsUUID()
  gramPanchayatId?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @Transform(toUpper)
  @Matches(PLACE_CODE, { message: 'code: up to 16 upper-case letters, digits or dashes' })
  code?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @Matches(/^[1-9][0-9]{5}$/, { message: 'pincode: six digits' })
  pincode?: string | null;
}

// ----- listing -------------------------------------------------------------------------------

export class PlaceListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Part of the name (English or Gujarati) or the code' })
  @IsOptional()
  @Transform(nfc)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: ['all', 'active', 'inactive'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'active', 'inactive'])
  status: 'all' | 'active' | 'inactive' = 'all';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  countryId?: string;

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

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  gramPanchayatId?: string;
}
