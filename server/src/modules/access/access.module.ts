import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccessAdminController, MyAccessController } from './access.controller';
import { AccessService } from './access.service';
import { PermissionService } from './permission.service';
import { PermissionsGuard } from './permissions.guard';
import { StaffAuthController } from './staff-auth.controller';
import { StaffSignInService } from './staff-sign-in.service';

@Global()
@Module({
  imports: [AuthModule],
  controllers: [MyAccessController, AccessAdminController, StaffAuthController],
  providers: [AccessService, PermissionService, PermissionsGuard, StaffSignInService],
  exports: [PermissionService, PermissionsGuard, AccessService],
})
export class AccessModule {}
