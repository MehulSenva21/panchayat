export interface SessionPolicyInput {
  /** Holds an active role assignment or permission grant. */
  official: boolean;
  now: Date;
  /** When the sign-in (session family) began. */
  familyStartedAt: Date;
  citizenTtlDays: number;
  staffIdleMinutes: number;
  staffMaxHours: number;
}

/**
 * Refresh-token expiry for a newly issued session. Citizens: sliding REFRESH_TOKEN_TTL_DAYS.
 * Officials: an idle timeout (no refresh for that long ends the sign-in) and an absolute limit
 * counted from the first sign-in of the family, whichever comes first. An expiry at or before `now`
 * means the sign-in may not continue.
 */
export function sessionExpiry(input: SessionPolicyInput): {
  expiresAt: Date;
  limitedBy: 'citizen' | 'idle' | 'max';
} {
  if (!input.official) {
    return {
      expiresAt: new Date(input.now.getTime() + input.citizenTtlDays * 86_400_000),
      limitedBy: 'citizen',
    };
  }
  const idle = input.now.getTime() + input.staffIdleMinutes * 60_000;
  const max = input.familyStartedAt.getTime() + input.staffMaxHours * 3_600_000;
  return idle <= max
    ? { expiresAt: new Date(idle), limitedBy: 'idle' }
    : { expiresAt: new Date(max), limitedBy: 'max' };
}
