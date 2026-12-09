import { isIP } from 'node:net';

/**
 * Coarse form of an address for showing a person where they are signed in: the network, never
 * the exact host (IPv4 /24, IPv6 /48). Unknown or malformed values show as null.
 */
export function maskIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const value = mapped ? mapped[1] : ip;
  switch (isIP(value)) {
    case 4:
      return `${value.split('.').slice(0, 3).join('.')}.x`;
    case 6: {
      const [head] = value.split('::');
      const groups = head.split(':').filter(Boolean).slice(0, 3);
      while (groups.length < 3) groups.push('0');
      return `${groups.join(':')}::x`;
    }
    default:
      return null;
  }
}
