# Architecture — Digital Gram Panchayat Transparency Platform (Backend)

Status: **approved baseline, v0.1** (December 2026). Gujarat first; designed for many states and Panchayats.

## 1. Context

| Client | Audience | Uses API surface |
|---|---|---|
| React Native app (Android/iOS) — later phase | Citizens | `public`, `citizen`, `auth` |
| Next.js admin website — later phase | Panchayat, taluka, district and state officials | `admin`, `auth` |
| Public website / open data — later phase | Anyone | `public` |

References: Gujarat Panchayat Department (panchayat.gujarat.gov.in), eGramSwaraj (panchayat.gov.in/e-gramswaraj), Meri Panchayat (meripanchayat.gov.in).
From eGramSwaraj the platform takes the domain split (Panchayat profile, planning, progress reporting with geotagging, accounting, user management).
No public API from those systems was found, so this platform keeps its own data. LGD codes are stored so data can be reconciled or imported later.

## 2. Technology stack

| Concern | Choice |
|---|---|
| Runtime | Node.js 24 LTS, TypeScript 6 (strict) |
| Framework | NestJS 12 (Express adapter), modular monolith |
| Database | PostgreSQL 16+ via Prisma 7 (`@prisma/adapter-pg`) |
| Cache, rate limits, OTP store, queues | Redis 7 + BullMQ |
| Push notifications | Firebase Cloud Messaging (firebase-admin) |
| API docs | OpenAPI 3 / Swagger UI at `/docs` (disabled in production by default) |
| Validation | class-validator DTOs (requests), Zod (environment) |
| Logging | Pino (structured JSON, request ids, PII redaction) |
| Packaging | Docker (multi-stage), docker-compose for local Postgres + Redis |
| Tests | Jest + Supertest; e2e against a real Postgres and Redis |

## 3. Modular monolith

One deployable, many modules with explicit boundaries. A module owns its tables and exposes a service; other modules call
that service, never another module's tables. Any module can later be extracted into a separate service if needed.

```
src/
├── main.ts                     bootstrap (helmet, CORS, versioning, Swagger, shutdown hooks)
├── app.module.ts
├── config/                     Zod-validated environment → typed AppConfig
├── common/                     cross-cutting, no business logic
│   ├── decorators/             @Public, @CurrentUser, @RequirePermissions, @Lang
│   ├── dto/                    pagination, LocalizedText
│   ├── filters/                global exception filter → uniform error envelope
│   ├── guards/                 JWT auth, permission + scope guard
│   ├── interceptors/
│   ├── i18n/                   language negotiation + localized text resolution
│   └── utils/
├── infrastructure/             adapters to the outside world
│   ├── prisma/                 PrismaService (pg adapter, lifecycle)
│   ├── redis/                  shared ioredis client
│   ├── queue/                  BullMQ registration
│   ├── storage/                local disk now, S3-compatible later
│   ├── sms/                    OTP SMS drivers: console (dev), memory (tests), Fast2SMS DLT route (prod)
│   └── push/                   FCM sender
├── modules/
│   ├── health/                 liveness / readiness
│   ├── auth/                   OTP login, JWT + rotating refresh tokens, RBAC permissions
│   ├── users/                  citizen profile, consent, devices
│   ├── geography/              state / district / taluka / panchayat / village / ward
│   ├── panchayats/             Panchayat profile, elected members and staff
│   ├── grievances/             complaints, SLA, escalation, timeline
│   ├── queries/                general queries (separate from complaints) and Contact Us directory
│   ├── schemes/                government schemes
│   ├── documents/              GRs, circulars, forms, reports
│   ├── finance/                fund accounts, sanctions, releases, receipts, expenses, transfers, year closing,
│   │                           analytics (admin + public), nightly reconciliation — docs/FINANCE-BACKEND.md
│   ├── projects/               works, progress, before / in-progress / after photos
│   ├── gram-sabha/             meetings and resolutions
│   ├── announcements/          notices at any hierarchy level
│   ├── localization/           languages, translation rules, translation status, search
│   ├── workflow/               verification steps and policies
│   ├── media/                  media library, albums, events, banners and posters
│   ├── notifications/          inbox, settings / preferences / subscriptions, targeted broadcasts, FCM fan-out
│   ├── files/                  upload, validate, serve
│   ├── reports/                transparency dashboards and exports
│   └── audit/                  append-only audit trail
└── generated/prisma/           Prisma client (generated, git-ignored)
```

Inside a module: `*.controller.ts` per audience (`public`, `citizen`, `admin`), `*.service.ts`, `dto/`, `*.spec.ts`.

## 4. API design

* Base path `/api`, URI versioning: `/api/v1/...`.
* Three audiences, separated by path so each client sees a clean contract:
  * `/api/v1/public/**` — anonymous, read-only, **published** data only; cacheable; rate-limited.
  * `/api/v1/citizen/**` — authenticated citizen (own profile, grievances, notifications, devices).
  * `/api/v1/admin/**` — officials; every call passes the permission + scope guard.
  * `/api/v1/auth/**` — OTP request/verify, refresh, logout.
* JSON, camelCase. Money as decimal **strings** (`"125000.00"`) to avoid float errors. Dates ISO-8601 UTC.
* Language: `Accept-Language: gu` / `en` (or `?lang=`). Localized fields come back resolved for that language, with fallback to the other language.
* List responses: `{ data: [...], meta: { page, pageSize, total, totalPages } }`. Single resources: `{ data: {...} }`.
* Errors: `{ error: { code, message, details?, requestId } }` with correct HTTP status.
* Every response carries `X-Request-Id`.
* OpenAPI spec at `/docs-json`, so the Next.js and React Native apps can generate typed clients.

## 5. Multi-tenancy and authorisation

* **Tenant = Gram Panchayat.** Every Panchayat-owned row has `gramPanchayatId`; `stateId` / `districtId` / `talukaId`
  are denormalised onto `gram_panchayats` so scope filters need no joins.
* **Role assignments are scoped** to a node of the hierarchy (`role_assignments.scopeLevel` + the matching id).
  A TALUKA_ADMIN of taluka X can act on every Panchayat in X; a SARPANCH only on their own Panchayat.
* **Permissions are configurable data, enforced in the API.** `permissions` is the catalogue (key, en + gu description,
  `isAdministrative`, `isReadOnly`). `role_permissions` holds the platform defaults per role (`stateId` NULL, GRANT only)
  and per-state overrides (GRANT or REVOKE), so a state can add or withdraw a right without a release. Effective
  permissions of a caller = platform defaults of each active role, then that state's overrides, plus active
  `permission_grants` (one person, permission key + scope + reason + granting admin, optional expiry, revocable), each
  limited to the scope of the assignment or grant that gave it.
* The database refuses unsafe configuration: an administrative permission can be given by default only to
  SUPER_ADMIN, STATE_ADMIN, DISTRICT_ADMIN, TALUKA_ADMIN or PANCHAYAT_ADMIN; an AUDITOR only holds read-only permissions;
  each role can only be held at its own scope levels; a DEPARTMENT_OFFICER always names a department. Every change to
  `role_permissions`, `role_assignments` and `permission_grants` is written to the hash-chained `audit_logs` in the same
  transaction (actor from `app.actor_id`).
* **Administration is never implied by a designation.** SARPANCH, UP_SARPANCH and TALATI are official roles with their own
  rights; administering a Panchayat needs an explicit PANCHAYAT_ADMIN assignment by a higher-level administrator. A person
  may hold several roles. Every assignment records who granted it (DB-enforced).
* The permission guard resolves the caller's accessible Panchayat set once per request and the services apply it as a
  mandatory filter (`ScopeFilter`). Cross-tenant tests are part of every module's e2e suite.
* **Maker–checker:** OPERATOR can create and edit drafts; the workflow (DRAFT → SUBMITTED → VERIFIED → APPROVED →
  PUBLISHED) is configured per content type in `workflow_policies`, and the database refuses approval by the submitter.
  Public APIs only return `PUBLISHED` rows of active Panchayats.
* PostgreSQL row-level security is planned as a second line of defence in the hardening stage.

| Role | Scope | Typical permissions |
|---|---|---|
| SUPER_ADMIN | National | everything, including state onboarding, platform languages and default translation rules |
| STATE_ADMIN | State | masters (schemes, fund sources, categories), state translation rules, all Panchayats in state, reports |
| DISTRICT_ADMIN (DDO) | District | oversight, escalated grievances, reports, user management below |
| TALUKA_ADMIN (TDO) | Taluka | oversight, escalated grievances, reports |
| PANCHAYAT_ADMIN | Panchayat | administer one Panchayat: its users (below admin), content, translations, media library; not platform or state policies unless granted |
| SARPANCH / UP_SARPANCH | Panchayat | official actions: approve content, acknowledge and resolve grievances, Gram Sabha |
| TALATI (Talati-cum-Mantri) | Panchayat | official actions incl. finance entries, grievance handling, verification |
| WARD_MEMBER | Panchayat | view and comment on grievances, view drafts |
| OPERATOR | Panchayat | create and edit drafts, upload photos and documents |
| FINANCE_MANAGER | State or Panchayat | prepare financial records (no approval, no publishing by default) |
| CONTENT_MANAGER | State or Panchayat | prepare content, translations, media, announcements |
| DEPARTMENT_OFFICER | State, district, taluka or Panchayat + one department | handle complaints assigned to their department |
| AUDITOR | State, district, taluka or Panchayat | read-only: finance, complaints, unpublished content, private files, audit history, reports |
| VILLAGER (implicit, never stored) | Own data | submit complaints, own profile and notification settings |

The "Typical permissions" column describes the seeded defaults; the authoritative list is `role_permissions`
(see `docs/DATABASE.md`).

## 6. Authentication

* **Mobile OTP** for everyone (citizens and officials) in release 1; registration and sign-in are one flow
  (`POST /auth/otp/request`, `POST /auth/otp/verify`). Numbers are normalised to E.164 (Indian numbers may omit +91);
  landlines are refused.
  * 6-digit OTP from a CSPRNG, stored in Redis only as an HMAC (Redis keys are an HMAC of the number, so neither the
    number nor the code is in Redis); 5-minute TTL; 5 wrong codes cancel it; single use (atomic consume).
  * Limits (configurable): 60 s resend cooldown and 5 codes per number per hour; 30 requests per IP per hour.
  * SMS text in the person's language (Gujarati / English). Drivers: `console` (development), `memory` (tests); a
    DLT-registered gateway driver (TRAI template) is required before production and the app refuses to start in
    production without one.
  * A new account must accept the current TERMS_OF_SERVICE and PRIVACY_POLICY versions (consent ledger). The code is
    checked first and stays valid, so asking for consent reveals nothing about whether a number is registered.
* **Access token:** JWT HS256 (issuer / audience checked), 15-minute lifetime, carries `sub` and session id only. The
  session and account status are checked on every request, so sign-out, suspension and token-reuse revocation apply
  immediately. Effective permissions are cached in Redis for 60 s and the cache is invalidated on every RBAC change.
* **Refresh token:** opaque random 256-bit value, SHA-256 stored in `sessions`, 30-day lifetime, **rotated on every use**.
  A token yields new tokens **exactly once**: there is no grace period and no sharing of a rotation's result, so a
  copied token never obtains a valid session. A Redis lock (`SET NX`, 5 s, value = hash of the rotating client's IP +
  User-Agent) serialises rotations. Presenting the token again:
  * from the **same client**, within the lock's 5 s and before the new token has been used → `409
    REFRESH_IN_PROGRESS`, no tokens, nothing revoked (the client uses the tokens of its first request);
  * otherwise (another client, later, or after the new token was used) → the **whole family is revoked**, including
    the tokens just issued, `401 REFRESH_TOKEN_REUSED`, audited as `auth.refresh-token-reuse`. A rotation running at
    that moment is waited for (family marker in Redis) and swept again, and re-checks its own session before replying,
    so it cannot hand out a surviving successor.
  Web clients must refresh through a single in-flight request per sign-in.
* **Staff sign-in:** the administration website signs in with `POST /auth/staff/otp/verify` (code from
  `POST /auth/otp/request`). It never creates an account and takes no consents: unknown, suspended and non-staff numbers
  all get `403 NO_ADMIN_ACCESS`, and the code is used up either way (it cannot then register the number through the
  citizen sign-in). Citizen registration exists only on `POST /auth/otp/verify`. The response lists `consentsRequired`;
  every `/admin/*` endpoint answers `403 CONSENT_REQUIRED` (`details.required`) until the official accepts the current
  documents as themselves (`POST /citizen/me/consents`), which also holds officials whose sessions predate a terms change.
* **Administration needs the official sign-in (sign-in method per session):** every session records how it was signed
  in, `sessions.authMethod`: `STAFF_OTP` from `POST /auth/staff/otp/verify`, `OTP_SMS` from `POST /auth/otp/verify`.
  The API sets it (never the client), refresh copies it, and database triggers refuse any change and any family with
  mixed methods. `PermissionsGuard` refuses every `/admin/**` and `@RequireStaff` route with
  `403 STAFF_SESSION_REQUIRED` unless the session is `STAFF_OTP`, before permissions are looked at: an official who
  signs in through the citizen sign-in gets a citizen session. Sessions from before the column (`NULL`) count as
  citizen sessions. `GET /me/access` reports `session.authMethod`, so the admin website asks such a session to sign in.
* **Session lifetimes:** citizens slide `REFRESH_TOKEN_TTL_DAYS` (30). Officials (any active role assignment or
  permission grant) get an idle timeout `STAFF_SESSION_IDLE_MINUTES` (30) and an absolute limit
  `STAFF_SESSION_MAX_HOURS` (12) from the OTP sign-in; re-evaluated at every refresh, so a new appointment applies within
  one access-token lifetime. The access token never outlives its session.
* **Legal documents:** every account must have accepted `TERMS_VERSION` and `PRIVACY_POLICY_VERSION` (consent ledger).
  `GET /public/legal/consents` lists them. Sign-in answers `CONSENT_REQUIRED` (code still valid) for new people, after a
  version change and after a withdrawal; acceptance of any other version is refused (`CONSENT_VERSION_OUTDATED`).
  `GET /citizen/me/consents/outstanding` reports what is owed. Document texts are not stored by the API.
* **My sign-ins:** `GET /citizen/me/sessions` (network shown as /24 or /48, `current` flag),
  `DELETE /citizen/me/sessions/:id` ends one (audited). Always filtered by the caller; foreign ids are 404.
* **Account deletion** needs a fresh code from `POST /citizen/me/deletion-code` (its own SMS text, key and hash domain:
  sign-in codes do not work for deletion and deletion codes do not sign in) plus the number re-typed.
* **Sign-out** (`/auth/sign-out`, `/auth/sign-out-everywhere`) revokes the session family and deletes the push device
  tokens registered in it. `POST /auth/revoke` does the same with only the refresh token (for clients whose access
  token has expired); it always answers 204.
* **Guards:** a global authentication guard (everything except `@Public()` routes), then a global permissions guard
  (`@RequirePermissions(...)`; every `/admin` route must declare permissions or it is closed). Services check that
  the permission's scope covers the record (`EffectivePermissions.covers`). Role assignment additionally needs an
  administrator role above the role being assigned at a covering scope, so a permission grant alone never makes a
  designation an administrator.
* **Officials-only reads:** `@RequireStaff()` admits callers holding at least one permission at an administrative scope
  (not only SELF), e.g. the permission catalogue. `GET /admin/users?phone=` finds only people whose home Panchayat, or one
  of whose active roles, lies inside the caller's `users.read` scope; anyone else answers 404 like an unknown number.
* **Audit of authentication events:** register, sign-in, sign-out (all three ways), refresh-token reuse, wrong OTP
  codes (`auth.otp-failed`), cancelled codes (`auth.otp-locked`) and the first refusal per window of an OTP quota
  (`auth.otp-quota-exceeded`), all OTP rows under entity `OtpChallenge` keyed by the HMAC of the number, never the
  number or the code; consent given or withdrawn (`users.consent-grant` / `users.consent-withdraw`).
* **Account deletion** (`DELETE /citizen/me`, number re-typed and a fresh deletion code): personal fields cleared, phone replaced by
  the tombstone, sessions / devices / notification choices removed, roles revoked; complaints and the consent ledger
  stay linked to the anonymous account. The number can register again as a new person.
* **Geography:** `GET /public/geography/...` lists only onboarded places (the node and all ancestors active), names and
  ids only; hidden and unknown ids are both 404. A home place must be such a Panchayat. `GET /admin/scope/panchayats`
  (officials) lists the Panchayats covered by the caller's own scopes (optionally for one permission); query filters
  only narrow it.
* Planned hardening: a second factor for officials (proposal: docs/proposals/ADMIN-MFA.md, needs a schema change).

## 7. Asynchronous work (BullMQ)

| Queue | Jobs |
|---|---|
| `notifications` | broadcast fan-out and per-device FCM delivery (see below) |
| `grievance-sla` | repeatable job: find overdue grievances, escalate to the next level, notify |
| `media` | image processing for uploaded photos (thumbnails, EXIF read and strip) |
| `reports` | heavy exports (CSV/PDF) |

### Notifications and FCM

* **Targets:** one user, a whole Panchayat, a village, a ward or a locality (falia, society, ...). A module that publishes
  something (announcement, meeting, project update, complaint status, query response) creates one
  `notification_broadcasts` row with a unique `dedupeKey` (`<source>:<id>:<event>`), so a retried job never sends twice.
* **Audience:** residents whose home place (`users.homePanchayatId` / `homeVillageId` / `homeWardId` / `homeLocalityId`)
  falls inside the target, plus users who chose to follow it (`notification_subscriptions`).
* **Fan-out worker:** resolves the audience in pages, writes one `notifications` inbox row per user
  (unique per user + `dedupeKey`), then applies the user's settings: global push opt-out and quiet hours
  (`notification_settings`), per-type opt-out (`notification_preferences`; SYSTEM cannot be switched off), and
  device-level `pushEnabled`. Text is resolved per device language with the state's fallback order.
* **Delivery:** one `notification_deliveries` row per notification and device, sent through FCM (multicast batches of up to
  500 tokens), with retries and backoff. FCM "unregistered / invalid token" responses set `device_tokens.invalidatedAt`
  and switch the token off. Broadcast progress counts are kept on the broadcast row.
* The FCM sender sits behind a `PushSender` interface; tests and local development use an in-memory driver.

## 8. Security baseline

Helmet headers (including HSTS), strict CORS allow-list (empty in the intended deployment: the websites call the API
from their servers, never from the browser), body size limits, global validation (`whitelist`, `forbidNonWhitelisted`),
rate limiting (below), Pino redaction of `authorization`, cookies, phone numbers and OTPs, logged errors sanitised
(`safe-error.ts`: database errors reduced to class + code, long digit runs / JWTs / opaque tokens masked), no stack
traces in responses, startup refusal of unsafe production settings (Swagger on, plain-http or non-exact CORS origins,
placeholder or shared secrets, rate limiting off, implicit proxy trust, console SMS driver),
secrets only from the environment, append-only audit log (DB trigger), minimal PII (no Aadhaar), consent ledger (DPDP Act 2023),
private files only through short-lived signed URLs, log retention ≥ 180 days (CERT-In).

**Rate limiting.** A global guard (`@nestjs/throttler` with a Redis store shared by all instances; keys hold only a
SHA-256 of route + caller) runs after authentication: signed-in callers are counted per account, anonymous callers per
client IP (`req.ip`, so `TRUST_PROXY_HOPS` / `TRUST_PROXY_CIDRS` must match the proxies in front of the API, and the API must not be reachable
around them). Default `RATE_LIMIT_DEFAULT_PER_MINUTE` (300) per route; stricter limits in
`src/infrastructure/rate-limit/rate-limits.ts`: OTP request 10/min, OTP verify 20/min, refresh and revoke 30/min,
user lookup 30/min, account deletion 3/hour. These add to the OTP limits of §6. Health probes are exempt. 429 responses
carry `Retry-After` (also for OTP limits). `RATE_LIMIT_ENABLED=false` is refused in production.

## 9. Localisation

* Content: `jsonb` LocalizedText `{ "en": "...", "gu": "..." }` on the row, plus `translation_status` (completeness),
  `translation_revisions` (history) and `search_entries` (per-language search). Requirement per content type and field is
  configured in `localization_rules` (platform defaults, state overrides); publishing is blocked while a required
  translation is missing. Adding a language (Hindi, Marathi) is configuration only.
* API: `?lang=` with the state's fallback order (`state_languages`); `?translations=all` returns every allowed translation
  of published, public fields only.
* The database must be UTF-8; the API checks this (and Gujarati search) at startup.
* API error messages: stable `code` values; clients translate them. A server-side `message` is in English.

## 10. Implementation sequence

| Stage | Content | Exit criteria |
|---|---|---|
| 1 | Architecture + database design (this document, `docs/DATABASE.md`, Prisma schema) | schema valid, reviewed |
| 2 | Foundation: config, logging, errors, Prisma, Redis, Swagger, health, Docker, test harness | build, lint, unit + e2e green |
| 2.5 | Database v0.2: multilingual, FK hardening, locality, complaints, workflow, finance integrity, media, file scanning | migration + DB tests green |
| 2.6 | Database v0.3: configurable RBAC (catalogue, role defaults, state overrides) with FINANCE_MANAGER, CONTENT_MANAGER, DEPARTMENT_OFFICER, AUDITOR, VILLAGER; notification settings, preferences, subscriptions, targeted broadcasts, FCM delivery records | migration + DB tests green |
| 3 | Auth + users: OTP, JWT, refresh rotation, RBAC guard (role defaults + state overrides + grants, scoped), profile with home village / ward / locality, consent, devices, notification settings / preferences / subscriptions, admin role assignment | e2e green |
| 3.5 | Localization core: language negotiation, translation rules / status, publish gate, search | e2e green |
| 4 | Geography + Panchayat profile + functionaries; Gujarat seed | e2e green |
| 5 | Complaints: statuses SUBMITTED, ASSIGNED, ACKNOWLEDGED, UNDER_REVIEW, ACTION_PLANNED, IN_PROGRESS, RESOLUTION_SUBMITTED, RESOLVED, REOPENED, REJECTED, ESCALATED, CLOSED with validated transitions, status history and audit; department assignment; SLA escalation | e2e green |
| 5.5 | General Query and Contact Us (separate from complaints): citizen queries, official responses, assignment and status; dynamic Panchayat contact information; department and official contacts | e2e green |
| 6 | Files/storage with malware scanning + quarantine, schemes, documents, departments review | e2e green |
| 7 | Finance: fund sources, fund accounts and opening balances, budgets, allocations, releases, receipts, expenses (maker–checker); ledger view + daily rollup; financial analytics APIs for the dashboard and citizen charts (summary, daily, monthly, yearly, fund distribution, expense categories, scheme utilisation, project expenditure; admin + public) — see `docs/FINANCE-DASHBOARD.md`, `docs/FINANCE-BACKEND.md` | **done 2026-12-07**: e2e green (finance 55/55); chart totals = summary = CSV / PDF exports (`/finance/exports/:report`, admin and public) |
| 8 | Projects with progress and before / in-progress / after photos; statuses DRAFT, PROPOSED, UNDER_REVIEW, APPROVED, PLANNED, IN_PROGRESS, ON_HOLD, COMPLETED, CANCELLED with validated transitions, status history and audit | e2e green |
| 9 | Gram Sabha, resolutions, announcements; media library, albums, events, banners / posters | e2e green |
| 10 | Notifications: broadcast API, fan-out worker, FCM push, quiet hours, token invalidation | e2e green (FCM mocked) |
| 11 | Reports + public transparency APIs | e2e green |
| 12 | Hardening: RLS, Redis throttler storage, caching, load tests, security review | report |
