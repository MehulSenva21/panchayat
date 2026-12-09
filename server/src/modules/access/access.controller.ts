import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { CurrentUser, ReqMeta } from '../../common/decorators/current-user.decorator';
import { Lang } from '../../common/i18n/lang.decorator';
import { type LanguageCode } from '../../common/i18n/localized-text';
import { AccessService } from './access.service';
import {
  AppointOfficialDto,
  AssignRoleDto,
  GrantPermissionDto,
  RevokeDto,
  RolePermissionQueryDto,
  SetRolePermissionDto,
  SetUserStatusDto,
  UserLookupQueryDto,
} from './dto/access.dto';
import { type EffectivePermissions } from './effective-permissions';
import { RateLimit } from '../../infrastructure/rate-limit/rate-limits';
import { Permissions, RequirePermissions, RequireStaff } from './permissions.decorator';

@ApiTags('access')
@ApiBearerAuth('access-token')
@Controller({ path: 'me/access', version: '1' })
export class MyAccessController {
  constructor(private readonly access: AccessService) {}

  @Get()
  @ApiOperation({ summary: 'My roles and effective permissions with their scopes' })
  get(@Permissions() permissions: EffectivePermissions, @CurrentUser() principal: Principal) {
    return { data: this.access.myAccess(permissions, principal) };
  }
}

@ApiTags('admin: access')
@ApiBearerAuth('access-token')
@Controller({ path: 'admin', version: '1' })
export class AccessAdminController {
  constructor(private readonly access: AccessService) {}

  @Get('permissions')
  @RequireStaff()
  @ApiOperation({ summary: 'Permission catalogue (descriptions in the request language); officials only' })
  async catalogue(@Lang() lang: LanguageCode) {
    return { data: await this.access.catalogue(lang) };
  }

  @Get('role-permissions')
  @RequirePermissions('permissions.configure')
  @ApiOperation({ summary: 'Platform defaults, plus one state’s overrides when stateId is given' })
  async rolePermissions(@Query() query: RolePermissionQueryDto) {
    return { data: await this.access.rolePermissions(query.role, query.stateId) };
  }

  @Put('role-permissions')
  @RequirePermissions('permissions.configure')
  @ApiOperation({ summary: 'Set a platform default (GRANT) or a state override (GRANT / REVOKE)' })
  async setRolePermission(
    @CurrentUser() actor: Principal,
    @Permissions() permissions: EffectivePermissions,
    @Body() dto: SetRolePermissionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.access.setRolePermission(actor, permissions, dto, meta) };
  }

  @Delete('role-permissions/:id')
  @RequirePermissions('permissions.configure')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteRolePermission(
    @CurrentUser() actor: Principal,
    @Permissions() permissions: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.access.deleteRolePermission(actor, permissions, id, meta);
  }

  @Post('role-assignments')
  @RequirePermissions('roles.assign')
  @ApiOperation({ summary: 'Assign a role at a scope (administrators only, below their own level)' })
  async assignRole(
    @CurrentUser() actor: Principal,
    @Permissions() permissions: EffectivePermissions,
    @Body() dto: AssignRoleDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.access.assignRole(actor, permissions, dto, meta) };
  }

  @Post('officials')
  @RequirePermissions('roles.assign')
  @RateLimit('userLookup')
  @ApiOperation({
    summary: 'Appoint an official by mobile number (uses their account, or creates one for a new number)',
    description:
      'Same rules as POST /admin/role-assignments: only roles below your own, only inside your area, never yourself. ' +
      'A new number needs fullName; the person accepts the terms at their first sign-in to the administration site. ' +
      'Citizen sign-up never grants a role. 409 when the account is not active or already holds the role there.',
  })
  async appoint(
    @CurrentUser() actor: Principal,
    @Permissions() permissions: EffectivePermissions,
    @Body() dto: AppointOfficialDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.access.appointOfficial(actor, permissions, dto, meta) };
  }

  @Get('officials/assignable-roles')
  @RequirePermissions('roles.assign')
  @ApiOperation({
    summary: 'Roles I may appoint and their scope levels (for forms; the API checks each appointment)',
  })
  assignableRoles(@Permissions() permissions: EffectivePermissions) {
    return { data: this.access.assignableRoles(permissions) };
  }

  @Post('role-assignments/:id/revoke')
  @RequirePermissions('roles.assign')
  @HttpCode(HttpStatus.OK)
  async revokeRole(
    @CurrentUser() actor: Principal,
    @Permissions() permissions: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevokeDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.access.revokeRole(actor, permissions, id, dto.reason, meta) };
  }

  @Post('permission-grants')
  @RequirePermissions('permissions.grant')
  @ApiOperation({ summary: 'Give one person an extra permission at a scope (only one you hold there)' })
  async grant(
    @CurrentUser() actor: Principal,
    @Permissions() permissions: EffectivePermissions,
    @Body() dto: GrantPermissionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.access.grantPermission(actor, permissions, dto, meta) };
  }

  @Post('permission-grants/:id/revoke')
  @RequirePermissions('permissions.grant')
  @HttpCode(HttpStatus.OK)
  async revokeGrant(
    @CurrentUser() actor: Principal,
    @Permissions() permissions: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.access.revokeGrant(actor, permissions, id, meta) };
  }

  @Get('users')
  @RequirePermissions('users.read')
  @RateLimit('userLookup')
  @ApiOperation({
    summary: 'Find a user by exact mobile number',
    description:
      'Only people inside the caller’s users.read scope (home Panchayat or a role there) are found; ' +
      'anyone else answers 404, exactly like an unknown number.',
  })
  async findUser(
    @Query() query: UserLookupQueryDto,
    @Permissions() permissions: EffectivePermissions,
    @Lang() lang: LanguageCode,
  ) {
    return { data: await this.access.findUserByPhone(query.phone, permissions, lang) };
  }

  @Patch('users/:id/status')
  @RequirePermissions('users.manage')
  @ApiOperation({ summary: 'Suspend or reactivate an account (suspension ends all sign-ins)' })
  async setStatus(
    @CurrentUser() actor: Principal,
    @Permissions() permissions: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetUserStatusDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.access.setUserStatus(actor, permissions, id, dto.status, dto.reason, meta) };
  }
}
