import { type AuthTokens } from '@gp/types';
import {
  type CookieNames,
  type CookiePolicy,
  cookieNames,
  parseCookieHeader,
  serializeCookie,
} from './cookies';
import { seal, unseal } from './seal';

/** An access token is refreshed this long before it expires, so a request never carries a dying one. */
export const ACCESS_EARLY_REFRESH_MS = 30_000;

interface Sealed {
  /** The token. */
  t: string;
  /** Expiry, epoch milliseconds. */
  e: number;
}

export interface StoredToken {
  token: string;
  expiresAt: number;
}

export interface StoredTokens {
  /** Present only while it has more than ACCESS_EARLY_REFRESH_MS left. */
  access?: StoredToken;
  refresh?: StoredToken;
  /** A session cookie was present but unreadable (altered, old key, expired): clear it. */
  stale: boolean;
}

function isSealed(value: unknown): value is Sealed {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Sealed).t === 'string' &&
    typeof (value as Sealed).e === 'number'
  );
}

/** Reads and writes the two sealed token cookies. Tokens never leave the server in clear. */
export class TokenCookies {
  readonly names: CookieNames;
  private readonly policy: CookiePolicy;
  private readonly secret: string;
  private readonly now: () => number;

  constructor(policy: CookiePolicy, secret: string, now: () => number = Date.now) {
    this.policy = policy;
    this.secret = secret;
    this.now = now;
    this.names = cookieNames(policy);
  }

  async read(cookieHeader: string | null | undefined): Promise<StoredTokens> {
    const cookies = parseCookieHeader(cookieHeader);
    const result: StoredTokens = { stale: false };
    const now = this.now();
    for (const kind of ['access', 'refresh'] as const) {
      const value = cookies.get(this.names[kind]);
      if (value === undefined) continue;
      const payload = await unseal(this.secret, this.names[kind], value);
      if (!isSealed(payload)) {
        result.stale = true;
        continue;
      }
      const margin = kind === 'access' ? ACCESS_EARLY_REFRESH_MS : 0;
      if (payload.e - margin <= now) {
        if (kind === 'refresh') result.stale = true;
        continue;
      }
      result[kind] = { token: payload.t, expiresAt: payload.e };
    }
    return result;
  }

  /** Set-Cookie values storing freshly issued tokens. */
  async issue(tokens: AuthTokens): Promise<string[]> {
    const now = this.now();
    const accessExpires = now + tokens.expiresIn * 1000;
    const refreshExpires = Date.parse(tokens.refreshExpiresAt);
    const refreshMaxAge = Number.isNaN(refreshExpires) ? 0 : (refreshExpires - now) / 1000;
    return [
      serializeCookie(
        this.policy,
        this.names.access,
        await seal(this.secret, this.names.access, { t: tokens.accessToken, e: accessExpires }),
        tokens.expiresIn,
      ),
      serializeCookie(
        this.policy,
        this.names.refresh,
        await seal(this.secret, this.names.refresh, { t: tokens.refreshToken, e: refreshExpires }),
        refreshMaxAge,
      ),
    ];
  }

  /** Set-Cookie values deleting every session cookie. */
  clear(): string[] {
    return [this.names.access, this.names.refresh, this.names.retry].map((name) =>
      serializeCookie(this.policy, name, '', 0),
    );
  }

  retryMarker(): string {
    return serializeCookie(this.policy, this.names.retry, '1', 10);
  }
}
