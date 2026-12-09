import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';
import { type EffectivePermissions } from './effective-permissions';

export const REQUIRED_PERMISSIONS_KEY = 'requiredPermissions';

/**
 * The caller must hold every listed permission at some scope. Services then check that the scope
 * covers the record being changed (EffectivePermissions.covers). Every /admin route must declare
 * its permissions; an undeclared admin route is refused.
 */
export const RequirePermissions = (...permissions: string[]): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);

export const REQUIRE_STAFF_KEY = 'requireStaff';

/**
 * The caller must be an official: hold at least one permission at an administrative scope (a role
 * assignment or explicit grant), not only the citizen's own-data (SELF) permissions. Counts as a
 * permission declaration for /admin routes.
 */
export const RequireStaff = (): MethodDecorator & ClassDecorator => SetMetadata(REQUIRE_STAFF_KEY, true);

/** The caller's effective permissions, loaded by the permissions guard. */
export const Permissions = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): EffectivePermissions => {
    const permissions = ctx.switchToHttp().getRequest<{ permissions?: EffectivePermissions }>().permissions;
    if (!permissions) throw AppException.forbidden();
    return permissions;
  },
);
