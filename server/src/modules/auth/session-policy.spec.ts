import { sessionExpiry } from './session-policy';

describe('sessionExpiry', () => {
  const start = new Date('2026-12-08T08:00:00Z');
  const base = { familyStartedAt: start, citizenTtlDays: 30, staffIdleMinutes: 30, staffMaxHours: 12 };
  const at = (iso: string) => new Date(iso);

  it('gives citizens the sliding 30-day lifetime, however old the sign-in', () => {
    const now = at('2027-03-01T00:00:00Z');
    expect(sessionExpiry({ ...base, official: false, now })).toEqual({
      expiresAt: at('2027-03-31T00:00:00Z'),
      limitedBy: 'citizen',
    });
  });

  it('gives officials an idle timeout', () => {
    expect(sessionExpiry({ ...base, official: true, now: at('2026-12-08T09:00:00Z') })).toEqual({
      expiresAt: at('2026-12-08T09:30:00Z'),
      limitedBy: 'idle',
    });
  });

  it('never lets an official’s sign-in outlast the absolute limit from first sign-in', () => {
    expect(sessionExpiry({ ...base, official: true, now: at('2026-12-08T19:50:00Z') })).toEqual({
      expiresAt: at('2026-12-08T20:00:00Z'),
      limitedBy: 'max',
    });
    const late = sessionExpiry({ ...base, official: true, now: at('2026-12-08T21:00:00Z') });
    expect(late.expiresAt.getTime()).toBeLessThanOrEqual(at('2026-12-08T21:00:00Z').getTime());
  });
});
