import { Throttle } from '@nestjs/throttler';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Stricter limits for sensitive routes (per route, per signed-in user or else per client IP). They
 * add to, and never replace, the OTP limits in OtpService (cooldown, per-number and per-IP hourly).
 */
export const RATE_LIMITS = {
  otpRequest: { limit: 10, ttl: MINUTE },
  otpVerify: { limit: 20, ttl: MINUTE },
  refresh: { limit: 30, ttl: MINUTE },
  revoke: { limit: 30, ttl: MINUTE },
  accountDeletion: { limit: 3, ttl: HOUR },
  deletionCode: { limit: 3, ttl: HOUR },
  sessionRevoke: { limit: 30, ttl: MINUTE },
  scopeListing: { limit: 60, ttl: MINUTE },
  userLookup: { limit: 30, ttl: MINUTE },
  profilePhoto: { limit: 20, ttl: HOUR },
  recordImage: { limit: 60, ttl: HOUR },
} as const;

export const RateLimit = (name: keyof typeof RATE_LIMITS) => Throttle({ default: RATE_LIMITS[name] });
