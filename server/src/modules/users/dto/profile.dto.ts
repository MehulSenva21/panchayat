import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ConsentPurpose, DevicePlatform, Gender } from '../../../generated/prisma/enums';

/** Trims and converts to Unicode NFC, so the same Gujarati name is always stored the same way. */
const normalizeText = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.normalize('NFC').trim() : value;

export class HomePlaceDto {
  @ApiPropertyOptional({
    nullable: true,
    description:
      'null clears the whole home place. May be left out when villageId is given: the home ' +
      'Panchayat is then the village’s Gram Panchayat.',
  })
  @IsOptional()
  @IsUUID()
  gramPanchayatId?: string | null;

  @ApiPropertyOptional({ description: 'Required when gramPanchayatId is left out' })
  @IsOptional()
  @IsUUID()
  villageId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  wardId?: string;

  @ApiPropertyOptional({ description: 'Falia, society, street ...' })
  @IsOptional()
  @IsUUID()
  localityId?: string;
}

export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'રમેશભાઈ પટેલ' })
  @IsOptional()
  @Transform(normalizeText)
  @IsString()
  @Length(1, 150)
  fullName?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ enum: Gender, nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsEnum(Gender)
  gender?: Gender | null;

  @ApiPropertyOptional({ example: 'gu' })
  @IsOptional()
  @Matches(/^[a-z]{2,3}$/)
  preferredLanguageCode?: string;

  @ApiPropertyOptional({ type: HomePlaceDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => HomePlaceDto)
  home?: HomePlaceDto;

  @ApiPropertyOptional({
    nullable: true,
    example: '12, Panchayat Road, near the school',
    description:
      'House, street and area; the village and Panchayat come from the home place. null clears it.',
  })
  @IsOptional()
  @Transform(normalizeText)
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  @Length(1, 300)
  addressLine?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    example: '382010',
    description: 'Six-digit Indian PIN code; null clears it',
  })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Matches(/^[1-9][0-9]{5}$/, { message: 'pinCode must be a six-digit PIN code' })
  pinCode?: string | null;
}

export class RecordConsentDto {
  @ApiProperty({ enum: ConsentPurpose })
  @IsEnum(ConsentPurpose)
  purpose!: ConsentPurpose;

  @ApiProperty({ example: '1.0' })
  @IsString()
  @Length(1, 32)
  version!: string;

  @ApiProperty({ description: 'false withdraws consent' })
  @IsBoolean()
  granted!: boolean;
}

export class RegisterDeviceDto {
  @ApiProperty({ description: 'FCM registration token' })
  @IsString()
  @Length(20, 512)
  token!: string;

  @ApiProperty({ enum: DevicePlatform })
  @IsEnum(DevicePlatform)
  platform!: DevicePlatform;

  @ApiPropertyOptional({ example: '1.4.0' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  appVersion?: string;

  @ApiPropertyOptional({ example: 'gu', description: 'Language for push texts on this device' })
  @IsOptional()
  @Matches(/^[a-z]{2,3}$/)
  languageCode?: string;
}

export class UpdateDeviceDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  pushEnabled?: boolean;

  @ApiPropertyOptional({ example: 'en' })
  @IsOptional()
  @Matches(/^[a-z]{2,3}$/)
  languageCode?: string;
}

export class DeleteAccountDto {
  @ApiProperty({ description: 'The account’s mobile number, typed again to confirm' })
  @IsString()
  @Length(6, 20)
  confirmPhone!: string;

  @ApiProperty({
    example: '123456',
    description: 'One-time code sent by POST /citizen/me/deletion-code (a sign-in code is not accepted)',
  })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;
}
