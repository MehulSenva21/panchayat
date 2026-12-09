# @gp/session: server-side session layer (BFF)

Server-only. Each Next.js app uses it through `src/lib/session/*`, `src/app/session/*` and `src/proxy.ts`.
Never import it from a Client Component.

## How a session works

- The API issues bearer tokens in JSON. The Next.js server keeps them in two **sealed HttpOnly cookies**
  (AES-256-GCM, key from `SESSION_COOKIE_SECRET`): `__Host-gpa_at` / `__Host-gpa_rt` (admin, `SameSite=Strict`)
  and `__Host-gpp_at` / `__Host-gpp_rt` (public, `SameSite=Lax`). Browser JavaScript never sees a token, and no
  response body contains one.
- `proxy.ts` refreshes an access token that has less than 30 s left before a page or Server Function runs, and
  passes the new cookie to that same render. Requests in this process that present **the same refresh token** share
  one `POST /auth/refresh` (single flight). The coordination key is the SHA-256 of the token: the raw token is never
  a map key and is never logged. The entry exists only while the call runs and is deleted when it settles; nothing
  is cached. IP address and User-Agent are not used to decide anything. Replay detection stays with the API: a
  token that has already been rotated, presented again after the flight settled, ends the whole sign-in.
- `409 REFRESH_IN_PROGRESS` (another server instance is rotating the token) sends a navigation back to the same URL
  once (marker cookie `…_retry`, 10 s); the cookies are kept. Reused, revoked or suspended sessions clear the cookies.
- Server Components read the session with `getAccessToken()` / `serverApi()` and never refresh (they cannot set
  cookies). Anything that refreshes must put `SessionState.setCookies` on its response: dropping them leaves the
  browser with a rotated token whose next use ends the sign-in.

## Session endpoints (same-origin JSON POST only)

| Route                               | Does                                                                                                                                                       |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /session/otp/request`         | `{ phone }` → 202 `{ data: { expiresIn, resendAfter } }`                                                                                                   |
| `POST /session/otp/verify` (public) | `{ phone, code, consents?, returnTo? }` → API `POST /auth/otp/verify` → 200 `{ data: { isNewUser, user, returnTo } }` + cookies. May register a citizen.   |
| `POST /session/otp/verify` (admin)  | `{ phone, code, returnTo? }` → API `POST /auth/staff/otp/verify` → 200 `{ data: { user, consentsRequired, returnTo } }` + cookies. Never registers anyone. |
| `POST /session/consents` (admin)    | `{ consents: [{ type, version, granted: true }] }` → API `POST /citizen/me/consents` for the signed-in user → 204                                          |
| `PATCH /session/profile` (public)   | `UpdateProfile` body → API `PATCH /citizen/me` → 200 `{ data: profile }`                                                                                   |
| `GET /session/status` (public)      | 200 `{ data: { signedIn } }`, `no-store`. Says only whether session cookies are present and readable; it is not authorization.                             |
| `POST /session/sign-out`            | 204; signs out at the API (or revokes with the refresh token) and always clears the cookies                                                                |
| `POST /session/sign-out-everywhere` | 204, or the API's error with the cookies kept                                                                                                              |

`returnTo` is always reduced to a same-site path. Admin sign-in is decided by the API: unknown, suspended and citizen
numbers get 403 `NO_ADMIN_ACCESS`, no account is created and no session starts. Staff who owe consent to new terms
are signed in with `consentsRequired`; the API answers 403 `CONSENT_REQUIRED` on `/admin/*` until they accept through
`/session/consents`, which records the acceptance under their own account.

The admin site's pages read the official's state once per request (`apps/admin/src/lib/session/staff.ts`: `/me/access`,
outstanding consents, profile) to route them (sign-in, consent page, no-access message) and to choose which sections
the navigation shows. That is display only: the API authorises every call.

Requests must carry `Origin` equal to `APP_ORIGIN` (or `Sec-Fetch-Site: same-origin` without `Origin`), and a JSON
content type when they have a body. API errors are passed on as the API's envelope, with `Retry-After` on 429.
There is no generic pass-through to the API.

## Configuration (server-only, never `NEXT_PUBLIC_`)

| Variable                | Production                                                   |
| ----------------------- | ------------------------------------------------------------ |
| `API_INTERNAL_URL`      | required: the API reached server-to-server (private network) |
| `APP_ORIGIN`            | required, `https://`, exact origin of this site              |
| `SESSION_COOKIE_SECRET` | required, ≥ 32 characters, random, different per site        |

The API must trust the Next.js servers as proxies (`TRUST_PROXY_CIDRS` in `server/`), and the Next.js servers must be
reachable only through the load balancer: they forward the `X-Forwarded-For` they receive, and the API takes the
client address from it.

In development all three may be left out: the local API, `http://localhost:<port>` and a random secret, one per
server process (shared by every bundle of that process, so sessions end only when the dev server restarts).

## Security headers (`security-headers.ts`)

Each app's `proxy.ts` calls `pageSecurity()` for every page request and sets:

- **Content-Security-Policy** with a fresh 128-bit nonce: `default-src 'self'`,
  `script-src 'self' 'nonce-…' 'strict-dynamic'`, `style-src 'self' 'nonce-…'`, `connect-src 'self'` (the browser
  talks only to its own site), `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`, and
  `upgrade-insecure-requests` on https. Next.js reads the nonce from the request's policy and adds it to its own
  scripts. A nonce or policy sent by the browser is replaced. `next dev` additionally gets `'unsafe-eval'` and
  `style-src 'unsafe-inline'` (React's debugging aids and the dev server's injected styles); production never does.
- **Strict-Transport-Security** `max-age=63072000; includeSubDomains` when `APP_ORIGIN` is https outside
  development. No `preload`: adding a domain to the browsers' preload list is a separate, hard-to-undo decision.

Consequences: every page is rendered per request (root layouts call `connection()`; a page prerendered at build time
would have no nonce and its scripts would be blocked), pages must not use inline `style` attributes or unnonced
`<script>`/`<style>`, and the shared Zod schemas run jitless (`@gp/validation`), since Zod's eval probe would be
reported as a violation. The `/session/*` endpoints, which the proxy skips, get `default-src 'none'` from
`next.config.ts`. HSTS on static files and the TLS redirect from http are the load balancer's job.

## Tests

`npm test` (Node's built-in runner, TypeScript run directly) with a stub API: sealing, cookies, Origin checks,
citizen and staff sign-in, consents, profile, single-flight refresh keyed by token hash, sign-out and configuration.
The stub proves only this package's behaviour.

`npm run e2e` (from `web/`, after `npm run build` in `server/`) runs both sites' production builds against the
real API, PostgreSQL and Redis (`scripts/e2e-local.mjs`; tests in `apps/*/e2e`, helpers in `@gp/session/testing`,
which apps must never import). Sign-in codes come from the API's console SMS driver and are passed to the tests in
memory only.
