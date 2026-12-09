import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { type Principal } from '../../common/auth/principal';

/**
 * Global rate-limit guard. Runs after authentication, so signed-in callers are counted per account
 * (several people behind one office or mobile-carrier IP do not share a budget) and anonymous
 * callers per client IP (req.ip, which depends on TRUST_PROXY_HOPS).
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const principal = req.principal as Principal | undefined;
    if (principal) return `user:${principal.userId}`;
    return `ip:${await super.getTracker(req)}`;
  }
}
