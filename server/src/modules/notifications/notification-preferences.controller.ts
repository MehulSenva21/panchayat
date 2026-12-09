import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type Principal } from '../../common/auth/principal';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Lang } from '../../common/i18n/lang.decorator';
import { type LanguageCode } from '../../common/i18n/localized-text';
import { NotificationType } from '../../generated/prisma/enums';
import { RequirePermissions } from '../access/permissions.decorator';
import {
  CreateSubscriptionDto,
  NotificationPreferenceDto,
  NotificationSettingsDto,
} from './dto/notification-settings.dto';
import { NotificationPreferencesService } from './notification-preferences.service';

@ApiTags('citizen: notifications')
@ApiBearerAuth('access-token')
@RequirePermissions('profile.manage-own')
@Controller({ path: 'citizen/me', version: '1' })
export class NotificationPreferencesController {
  constructor(private readonly prefs: NotificationPreferencesService) {}

  @Get('notification-settings')
  async settings(@CurrentUser() principal: Principal) {
    return { data: await this.prefs.settings(principal.userId) };
  }

  @Put('notification-settings')
  @ApiOperation({ summary: 'Master push switch and quiet hours' })
  async updateSettings(@CurrentUser() principal: Principal, @Body() dto: NotificationSettingsDto) {
    return { data: await this.prefs.updateSettings(principal.userId, dto) };
  }

  @Get('notification-preferences')
  @ApiOperation({ summary: 'Push / in-app choice per notification type (SYSTEM is locked on)' })
  async preferences(@CurrentUser() principal: Principal) {
    return { data: await this.prefs.preferences(principal.userId) };
  }

  @Put('notification-preferences/:type')
  async updatePreference(
    @CurrentUser() principal: Principal,
    @Param('type', new ParseEnumPipe(NotificationType)) type: NotificationType,
    @Body() dto: NotificationPreferenceDto,
  ) {
    return { data: await this.prefs.updatePreference(principal.userId, type, dto) };
  }

  @Get('notification-subscriptions')
  @ApiOperation({ summary: 'Places I follow besides my home place' })
  async subscriptions(@CurrentUser() principal: Principal, @Lang() lang: LanguageCode) {
    return { data: await this.prefs.subscriptions(principal.userId, lang) };
  }

  @Post('notification-subscriptions')
  @ApiOperation({ summary: 'Follow a Panchayat, village, ward or locality (idempotent)' })
  async subscribe(
    @CurrentUser() principal: Principal,
    @Body() dto: CreateSubscriptionDto,
    @Lang() lang: LanguageCode,
  ) {
    return { data: await this.prefs.subscribe(principal.userId, dto, lang) };
  }

  @Delete('notification-subscriptions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async unsubscribe(
    @CurrentUser() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.prefs.unsubscribe(principal.userId, id);
  }
}
