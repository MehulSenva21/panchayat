import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { PermissionEffect, Role, ScopeLevel, UserStatus } from '../../../generated/prisma/enums';

const PERMISSION_KEY = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

class ScopedDto {
  @ApiProperty({ enum: ScopeLevel })
  @IsEnum(ScopeLevel)
  scopeLevel!: ScopeLevel;

  @ApiPropertyOptional({ description: 'Id of the state, district, taluka or Panchayat; omit for NATIONAL' })
  @ValidateIf((o: ScopedDto) => o.scopeLevel !== 'NATIONAL')
  @IsUUID()
  scopeId?: string;
}

export class AssignRoleDto extends ScopedDto {
  @ApiProperty()
  @IsUUID()
  userId!: string;

  @ApiProperty({ enum: Role })
  @IsEnum(Role)
  role!: Role;

  @ApiPropertyOptional({ description: 'Required for DEPARTMENT_OFFICER, not allowed for other roles' })
  @IsOptional()
  @IsUUID()
  departmentId?: string;
}

export class RevokeDto {
  @ApiProperty({ example: 'Transferred to another taluka' })
  @IsString()
  @Length(3, 300)
  reason!: string;
}

export class GrantPermissionDto extends ScopedDto {
  @ApiProperty()
  @IsUUID()
  userId!: string;

  @ApiProperty({ example: 'localization.rules.manage' })
  @Matches(PERMISSION_KEY)
  @MaxLength(96)
  permission!: string;

  @ApiProperty({ example: 'Authorised by DDO order 12/2026' })
  @IsString()
  @Length(3, 500)
  reason!: string;

  @ApiPropertyOptional({ description: 'ISO-8601; omit for no expiry' })
  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}

export class SetRolePermissionDto {
  @ApiProperty({ enum: Role })
  @IsEnum(Role)
  role!: Role;

  @ApiProperty({ example: 'finance.publish' })
  @Matches(PERMISSION_KEY)
  @MaxLength(96)
  permissionKey!: string;

  @ApiPropertyOptional({ description: 'State override; omit for the platform default' })
  @IsOptional()
  @IsUUID()
  stateId?: string;

  @ApiProperty({ enum: PermissionEffect })
  @IsEnum(PermissionEffect)
  effect!: PermissionEffect;
}

export class RolePermissionQueryDto {
  @ApiPropertyOptional({ enum: Role })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @ApiPropertyOptional({ description: 'Include this state’s overrides' })
  @IsOptional()
  @IsUUID()
  stateId?: string;
}

export class UserLookupQueryDto {
  @ApiProperty({ example: '+919876543210' })
  @IsString()
  @Length(6, 20)
  phone!: string;
}

export class SetUserStatusDto extends RevokeDto {
  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'] })
  @IsIn([UserStatus.ACTIVE, UserStatus.SUSPENDED])
  status!: 'ACTIVE' | 'SUSPENDED';
}

/**
 * Appoints an official by mobile number: the existing account of that number gets the role, or,
 * when the number has none, an account is created for it (the person accepts the terms at their
 * first sign-in). Never creates a second account for a number.
 */
export class AppointOfficialDto extends ScopedDto {
  @ApiProperty({ example: '+919876543210', description: 'Indian mobile number of the official' })
  @IsString()
  @MaxLength(20)
  phone!: string;

  @ApiPropertyOptional({
    example: 'Meena Desai',
    description: 'Required when the number has no account yet; an existing account keeps its own name',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.normalize('NFC').trim() : value,
  )
  @IsString()
  @Length(1, 150)
  fullName?: string;

  @ApiProperty({ enum: Role })
  @IsEnum(Role)
  role!: Role;

  @ApiPropertyOptional({ description: 'Required for DEPARTMENT_OFFICER, not allowed for other roles' })
  @IsOptional()
  @IsUUID()
  departmentId?: string;
}
