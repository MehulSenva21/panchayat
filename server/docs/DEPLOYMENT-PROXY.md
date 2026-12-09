# Deployment: trusted proxies and client IP addresses

The API uses the client's IP address for security decisions:

* per-IP OTP limits (`OTP_MAX_PER_IP_PER_HOUR`, and three times that for code checks),
* rate limits of anonymous requests (OTP request/verify, refresh, revoke, public endpoints),
* the IP recorded on sessions, consents and audit log entries,
* the client fingerprint (IP + User-Agent) that tells a browser's own parallel refresh (409, retry) from a copied
  token (family revoked).

It reads the address from Express `req.ip`, configured by **one** of two settings, `TRUST_PROXY_HOPS` or
`TRUST_PROXY_CIDRS` (setting both is refused at startup). With neither, no proxy is trusted and `X-Forwarded-For` is
ignored; in production one of them **must be set explicitly**, or the API refuses to start. This document states what
the setting must satisfy. **It does not prescribe a value**: the value depends on the production network, which is not
known to the application. Decide it with whoever operates the infrastructure, then verify it (below) before go-live.

## How the settings work

Every proxy in front of the API should *append* the address it received the connection from to `X-Forwarded-For`.
With `TRUST_PROXY_HOPS = N`, Express takes the address **N positions from the right** of the chain
`X-Forwarded-For + socket address`. Entries further left (which the client can write itself) are ignored.

| Setting | Result |
|---|---|
| exactly the number of proxies that append to `X-Forwarded-For` | `req.ip` = the real client |
| too low (e.g. 0 behind a load balancer) | `req.ip` = a proxy; **every user shares one OTP and rate-limit budget** (one person can lock out everyone) and audit IPs are useless |
| too high | `req.ip` = a value the **client wrote**; per-IP limits can be bypassed by sending a fake header |

With `TRUST_PROXY_CIDRS = 10.0.0.0/8,fd00::/8` (addresses or CIDR ranges, validated at startup), Express walks the chain
from the right and skips every address inside the listed ranges; `req.ip` is the first address outside them. This stays
correct when the number of hops varies by path, provided **every** proxy address is listed and **no** client can
connect from inside those ranges. Prefer it when the proxies have known, private addresses.

## Requirements

1. **Count only proxies that append.** Each hop between the client and the API (CDN, load balancer, ingress, the
   Next.js server if it forwards browser calls) must append its peer's address to `X-Forwarded-For`, never replace or
   drop it. A hop that does not append must not be counted, and must not sit between two hops that do.
2. **The API must be reachable only through that chain.** Restrict inbound connections (security group / network
   policy / firewall) to the innermost proxy. If anyone can connect directly, they can choose their own IP.
3. **The Next.js websites (BFF) are a hop** when they call the API on behalf of a browser: they must forward
   `X-Forwarded-For` (the chain they received, plus their peer's address) and the browser's `User-Agent`. Requests the
   website makes for itself (e.g. rendering public pages) come from the website's own address and share its budget;
   cache such responses or plan their volume against `RATE_LIMIT_DEFAULT_PER_MINUTE`.
4. **Same value on every API instance**, and re-check it whenever the network path changes (new CDN, WAF, ingress).
5. **Carrier-grade NAT.** Many mobile users can share one public IPv4 address. Review `OTP_MAX_PER_IP_PER_HOUR` (default
   30) against expected sign-ups per carrier gateway; signed-in requests are already limited per account, not per IP.

## Verification (staging that mirrors production, then production)

1. Through the full public path, sign in from a device whose public IP you know. Check
   `SELECT "ipAddress" FROM sessions ORDER BY "createdAt" DESC LIMIT 1;` shows that IP (and the same in `audit_logs`).
2. Repeat with a forged header, e.g. `curl -H 'X-Forwarded-For: 203.0.113.250' …/api/v1/auth/otp/request`.
   The recorded IP must still be the real one, never `203.0.113.250`.
3. From two different networks, exhaust the OTP per-IP limit from one; the other must still be able to request codes.
4. Confirm the API port is not reachable from outside the proxy chain.

Record the decided value and the verification result in the deployment runbook.

## Tests

`test/trusted-proxy.e2e-spec.ts` covers: the header ignored by default; with trusted ranges, the proxy-appended address
is used and a spoofed left-most entry ignored; a peer outside the ranges is not trusted; a hop count of 1.
