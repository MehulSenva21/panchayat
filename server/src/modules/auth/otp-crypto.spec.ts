import { generateOtp, hmac, newRefreshToken, safeEqualHex, sha256Hex } from './otp-crypto';

describe('otp-crypto', () => {
  it('generates 6-digit numeric codes, including leading zeros', () => {
    const codes = Array.from({ length: 2000 }, generateOtp);
    expect(codes.every((c) => /^\d{6}$/.test(c))).toBe(true);
    expect(new Set(codes).size).toBeGreaterThan(1900);
  });

  it('compares HMACs in constant time and rejects different lengths', () => {
    const a = hmac('secret', 'x:123456');
    expect(safeEqualHex(a, hmac('secret', 'x:123456'))).toBe(true);
    expect(safeEqualHex(a, hmac('secret', 'x:123457'))).toBe(false);
    expect(safeEqualHex(a, a.slice(0, 10))).toBe(false);
  });

  it('stores only the hash of a refresh token', () => {
    const { token, hash } = newRefreshToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(sha256Hex(token));
    expect(hash).not.toContain(token);
  });
});
