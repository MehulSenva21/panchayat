import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { AppConfigModule } from './config/config.module';
import { LoggingModule } from './infrastructure/logging/logging.module';
import { PrismaModule } from './infrastructure/prisma/prisma.module';
import { QueueModule } from './infrastructure/queue/queue.module';
import { AppThrottlerGuard } from './infrastructure/rate-limit/app-throttler.guard';
import { RateLimitModule } from './infrastructure/rate-limit/rate-limit.module';
import { RedisModule } from './infrastructure/redis/redis.module';
import { SmsModule } from './infrastructure/sms/sms.module';
import { StorageModule } from './infrastructure/storage/storage.module';
import { AccessModule } from './modules/access/access.module';
import { PermissionsGuard } from './modules/access/permissions.guard';
import { AuditModule } from './modules/audit/audit.service';
import { AuthModule } from './modules/auth/auth.module';
import { DepartmentsModule } from './modules/departments/departments.module';
import { FinanceModule } from './modules/finance/finance.module';
import { JwtAuthGuard } from './modules/auth/jwt-auth.guard';
import { GeographyModule } from './modules/geography/geography.module';
import { HealthModule } from './modules/health/health.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { OfficersModule } from './modules/officers/officers.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    // Infrastructure
    AppConfigModule,
    LoggingModule,
    PrismaModule,
    RedisModule,
    QueueModule,
    SmsModule,
    StorageModule,
    AuditModule,
    RateLimitModule,
    // Feature modules (added stage by stage, see docs/ARCHITECTURE.md §10)
    HealthModule,
    AuthModule,
    AccessModule,
    UsersModule,
    NotificationsModule,
    FinanceModule,
    GeographyModule,
    DepartmentsModule,
    OfficersModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    // Order matters: authenticate first, then rate-limit (per account when signed in, else per IP),
    // then check permissions (deny by default on /admin).
    { provide: APP_GUARD, useExisting: JwtAuthGuard },
    { provide: APP_GUARD, useExisting: AppThrottlerGuard },
    { provide: APP_GUARD, useExisting: PermissionsGuard },
  ],
})
export class AppModule {}
