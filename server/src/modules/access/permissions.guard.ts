import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type AuthenticatedRequest } from '../../common/auth/principal';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { ConsentService } from '../auth/consent.service';
import { type EffectivePermissions } from './effective-permissions';
import { REQUIRE_STAFF_KEY, REQUIRED_PERMISSIONS_KEY } from './permissions.decorator';
import { PermissionService } from './permission.service';

const ADMIN_PATH = /^\/api\/v\d+\/admin(\/|$)/;

/** The only sign-in method that may use administration endpoints. */
export const STAFF_AUTH_METHOD = 'STAFF_OTP' as const;

/**
 * Global guard (runs after the authentication guard). Deny by default on admin routes.
 *
 * Administration endpoints (every /admin/** route, and any route marked @RequireStaff) accept only
 * sessions created by the official sign-in (POST /auth/staff/otp/verify, authMethod STAFF_OTP).
 * A citizen session is refused with 403 STAFF_SESSION_REQUIRED before any permission is looked at,
 * even when the same person holds an official role: the official sign-in is the only way in. Admin
 * routes also require the caller to have accepted the current legal documents: an official whose
 * terms changed signs in (POST /auth/staff/otp/verify), accepts them as themselves
 * (POST /citizen/me/consents), and only then works in administration.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly permissionService: PermissionService,
    private readonly consents: ConsentService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const request = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest & { permissions?: EffectivePermissions }>();
    const required = this.reflector.getAllAndOverride<string[] | undefined>(
      REQUIRED_PERMISSIONS_KEY,
      targets,
    );
    const staffOnly =
      this.reflector.getAllAndOverride<boolean | undefined>(REQUIRE_STAFF_KEY, targets) === true;
    if (required === undefined && !staffOnly && ADMIN_PATH.test(request.path)) {
      throw AppException.forbidden('This administration endpoint declares no permission and is closed');
    }
    if (!request.principal) return true; // the authentication guard has already refused anonymous calls

    if ((staffOnly || ADMIN_PATH.test(request.path)) && request.principal.authMethod !== STAFF_AUTH_METHOD) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.STAFF_SESSION_REQUIRED,
        'Sign in through the administration website to use this',
      );
    }

    const permissions = await this.permissionService.forUser(request.principal.userId);
    request.permissions = permissions;
    if (staffOnly && !permissions.isStaff()) {
      throw AppException.forbidden('This is available to officials only');
    }
    const missing = (required ?? []).filter((permission) => !permissions.has(permission));
    if (missing.length > 0) {
      throw AppException.forbidden(`Missing permission: ${missing.join(', ')}`);
    }
    if (ADMIN_PATH.test(request.path)) {
      const owed = await this.consents.outstanding(request.principal.userId);
      if (owed.length > 0) {
        throw new AppException(
          HttpStatus.FORBIDDEN,
          ErrorCode.CONSENT_REQUIRED,
          'Please accept the current terms of service and privacy policy first',
          { required: owed },
        );
      }
    }
    return true;
  }
}
