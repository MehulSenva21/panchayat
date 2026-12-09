import { maskIp } from './mask-ip';

describe('maskIp', () => {
  it('keeps only the network part', () => {
    expect(maskIp('203.0.113.57')).toBe('203.0.113.x');
    expect(maskIp('::ffff:198.51.100.7')).toBe('198.51.100.x');
    expect(maskIp('2001:db8:85a3:8d3:1319:8a2e:370:7348')).toBe('2001:db8:85a3::x');
    expect(maskIp('2001:db8::1')).toBe('2001:db8:0::x');
  });

  it('hides anything it cannot read', () => {
    expect(maskIp(null)).toBeNull();
    expect(maskIp('not-an-ip')).toBeNull();
    expect(maskIp('')).toBeNull();
  });
});
