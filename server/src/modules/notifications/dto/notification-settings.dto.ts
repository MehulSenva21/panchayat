import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsUUID, Max, Min, ValidateIf } from 'class-validator';
import { NotificationTargetLevel } from '../../../generated/prisma/enums';

export class NotificationSettingsDto {
  @ApiProperty({ description: 'Master switch for push (the in-app inbox is always kept)' })
  @IsBoolean()
  pushEnabled!: boolean;

  @ApiPropertyOptional({ nullable: true, description: 'Minutes after midnight (IST), e.g. 1320 = 22:00' })
  @ValidateIf((o: NotificationSettingsDto) => o.quietHoursStart !== null || o.quietHoursEnd !== null)
  @IsInt()
  @Min(0)
  @Max(1439)
  quietHoursStart!: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'Minutes after midnight (IST), e.g. 360 = 06:00' })
  @ValidateIf((o: NotificationSettingsDto) => o.quietHoursStart !== null || o.quietHoursEnd !== null)
  @IsInt()
  @Min(0)
  @Max(1439)
  quietHoursEnd!: number | null;
}

export class NotificationPreferenceDto {
  @ApiProperty()
  @IsBoolean()
  pushEnabled!: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  inAppEnabled?: boolean;
}

const PLACE_LEVELS = [
  NotificationTargetLevel.PANCHAYAT,
  NotificationTargetLevel.VILLAGE,
  NotificationTargetLevel.WARD,
  NotificationTargetLevel.LOCALITY,
] as const;

export class CreateSubscriptionDto {
  @ApiProperty({ enum: PLACE_LEVELS })
  @IsIn(PLACE_LEVELS)
  level!: (typeof PLACE_LEVELS)[number];

  @ApiProperty({ description: 'Id of the Panchayat, village, ward or locality to follow' })
  @IsUUID()
  placeId!: string;
}
