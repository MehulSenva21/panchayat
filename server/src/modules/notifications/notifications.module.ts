import { Module } from '@nestjs/common';
import { NotificationPreferencesController } from './notification-preferences.controller';
import { NotificationPreferencesService } from './notification-preferences.service';

/**
 * Notification choices now; broadcasts, the fan-out worker and FCM delivery follow in the
 * notifications stage (docs/ARCHITECTURE.md §7).
 */
@Module({
  controllers: [NotificationPreferencesController],
  providers: [NotificationPreferencesService],
})
export class NotificationsModule {}
