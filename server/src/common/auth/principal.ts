import { type Request } from 'express';
import { type AuthMethod } from '../../generated/prisma/enums';

/** The authenticated caller, attached to the request by the global auth guard. */
export interface Principal {
  userId: string;
  sessionId: string;
  /**
   * How the session was signed in, read from the session row on every request (never from the
   * token or the request). NULL for sessions created before it was recorded: a citizen session.
   * Only STAFF_OTP may use administration endpoints (PermissionsGuard).
   */
  authMethod: AuthMethod | null;
}

export interface RequestMeta {
  requestId?: string;
  ipAddress?: string;
  userAgent?: string;
}

export type AuthenticatedRequest = Request & { id?: string | number; principal?: Principal };

export function requestMeta(request: AuthenticatedRequest): RequestMeta {
  const userAgent = request.headers['user-agent'];
  return {
    requestId: request.id === undefined ? undefined : String(request.id),
    ipAddress: request.ip,
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 512) : undefined,
  };
}
