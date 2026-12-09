import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/config.module';
import { PrismaModule } from '../infrastructure/prisma/prisma.module';
import { RedisModule } from '../infrastructure/redis/redis.module';
import { BootstrapAdminService } from '../modules/access/bootstrap-admin.service';
import { PermissionService } from '../modules/access/permission.service';
import { PromoteSuperAdminService } from '../modules/access/promote-super-admin.service';
import { AuditModule } from '../modules/audit/audit.service';

/**
 * Minimal application context for `npm run dev:make-admin`: configuration, database, Redis (permission
 * cache version), audit, the first-administrator bootstrap
 * and the promotion of an existing account once a SUPER_ADMIN exists. No HTTP server, queues, schedulers or SMS.
 */
@Module({
  imports: [AppConfigModule, PrismaModule, RedisModule, AuditModule],
  providers: [PermissionService, BootstrapAdminService, PromoteSuperAdminService],
})
export class MakeAdminModule {}
