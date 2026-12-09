# Gram Panchayat Transparency Platform: Backend API

NestJS 12 modular monolith · PostgreSQL + Prisma 7 · Redis + BullMQ · TypeScript 6 · Node.js 24.

* Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
* Database design: [docs/DATABASE.md](docs/DATABASE.md)

## Prerequisites

* Node.js 24 (`node -v`)
* PostgreSQL 15+ and Redis 7. For local development: PostgreSQL 15 from Homebrew on **127.0.0.1:5433**
  (persistent; see [../README.md](../README.md#postgresql-15-persistent-homebrew-port-5433)) and Redis in
  memory (`npm run services:redis`). Docker (`docker compose`) also works.

## Getting started

```bash
npm install                      # also generates the Prisma client
cp .env.example .env             # then set JWT_ACCESS_SECRET and OTP_HASH_SECRET (openssl rand -hex 32)

# PostgreSQL 15 (Homebrew, persistent), once (afterwards `npm run dev:all` in pc/ starts it and
# Ctrl+C / `npm run dev:stop` stop it; when running the server on its own, start it yourself):
brew services start postgresql@15             # port 5433 set in postgresql.conf
/opt/homebrew/opt/postgresql@15/bin/createuser -h 127.0.0.1 -p 5433 --pwprompt gram_panchayat
/opt/homebrew/opt/postgresql@15/bin/createdb -h 127.0.0.1 -p 5433 \
  --owner=gram_panchayat --encoding=UTF8 --template=template0 gram_panchayat
#   → set DATABASE_URL=postgresql://gram_panchayat:<password>@127.0.0.1:5433/gram_panchayat in .env yourself

npm run services:redis           # Redis on 6379, in memory; keep it running
npm run prisma:migrate:deploy    # prisma migrate deploy: applies pending migrations, never resets
npm run start:dev                # http://localhost:3000/api/v1 · Swagger UI at /docs
```

## Scripts

| Script | Purpose |
|---|---|
| `start:dev` / `start:prod` | Run with watch / run the compiled build |
| `build`, `smoke` | Compile to `dist/`; check the compiled module graph loads |
| `test` | Unit tests (`src/**/*.spec.ts`), no services needed |
| `test:e2e` | End-to-end tests (`test/**/*.e2e-spec.ts`) against real Postgres + Redis started automatically |
| `verify` | Everything: typecheck, lint, format check, unit, e2e, build, smoke |
| `prisma:migrate:dev` | Create a new migration after editing `prisma/schema/*.prisma` |
| `prisma:migrate:deploy` | Apply pending migrations (development, CI, production); never resets data |
| `services:redis` | Redis on 127.0.0.1:6379 in memory (used by `npm run dev:all`) |
| `services:local` | Throw-away PostgreSQL 17 + Redis, deleted on exit: used by the automated tests; not for development data |

## API conventions (summary)

* Base path `/api/v1`. Audiences: `/public` (anonymous), `/citizen` (signed-in citizen), `/admin` (officials), `/auth`.
* Sign-in: `POST /auth/otp/request` then `POST /auth/otp/verify` (registers on first use; new accounts send their
  consents). Send `Authorization: Bearer <accessToken>`; renew with `POST /auth/refresh` (the refresh token rotates and
  each token works once; refresh through a single in-flight request per sign-in: a parallel repeat gets
  `409 REFRESH_IN_PROGRESS` without tokens, and a token used again later ends the sign-in). Sign out with `POST /auth/sign-out`, or
  `POST /auth/revoke` with the refresh token when the access token has expired.
  `GET /me/access` returns the caller's roles and effective permissions with their scopes.
* Administration website sign-in: `POST /auth/otp/request` then `POST /auth/staff/otp/verify` (existing officials only;
  never registers). `/admin/*` answers `403 CONSENT_REQUIRED` until the current legal documents are accepted with
  `POST /citizen/me/consents`.
* In development the OTP is printed to the log (`SMS_DRIVER=console`). Production sends it through Fast2SMS
  (`SMS_DRIVER=fast2sms`): setup, DLT templates and variables in [docs/SMS-FAST2SMS.md](docs/SMS-FAST2SMS.md).
* First administrator (bootstrap). Every role is granted by an administrator who outranks it, so the first one
  cannot come from `POST /admin/role-assignments`. The only role that may exist without a grantor is a
  SUPER_ADMIN at `NATIONAL` scope (DB trigger `role_assignments_require_grantor`); every other role, including
  PANCHAYAT_ADMIN with its explicit Panchayat scope, is then assigned through `POST /admin/role-assignments`.
  * **Local development:** `npm run dev:make-admin -- <mobile number>` (from `pc/` or `server/`). It promotes an
    existing, active account (sign in once on the Public website or the app first) to SUPER_ADMIN. It refuses
    `NODE_ENV` other than development / test, a `DATABASE_URL` or `REDIS_URL` that is not on this computer, and any
    system that already has an active SUPER_ADMIN (it is then a no-op for that person and an error for anyone
    else). It runs under an advisory lock, writes the role with the same scope helpers as the API, is recorded in
    the audit log (`access.bootstrap-super-admin`, `role_assignments.insert`; never the phone number) and bumps
    the permission cache so a running API sees it at once. It is a command-line tool only: no HTTP endpoint.
    Code: `src/cli/make-admin.ts`, `src/modules/access/bootstrap-admin.service.ts`.
  * **Production:** there is deliberately no application command. The database operator inserts the single
    `role_assignments` row (role `SUPER_ADMIN`, scope `NATIONAL`, `scopeKey` `NATIONAL:ALL`, no grantor) for an
    account that has signed in once, as part of the approved deployment procedure; the audit trigger records it.
* Further officials (`roles.assign`; admin website: Users & Roles): `POST /admin/officials`
  `{ phone, fullName?, role, scopeLevel, scopeId?, departmentId? }` appoints by mobile number. It reuses the
  account of that number (a citizen keeps their own name) or, for a number with no account, creates one
  (`fullName` required: `400 FULL_NAME_REQUIRED`); one account per number, also when two administrators appoint
  at once. The same rules as `POST /admin/role-assignments` apply: only roles the caller outranks, only inside
  the caller's scope, never to themselves, not to a suspended account, no duplicate active role. Recorded as
  `access.official-appoint` (no phone number). `GET /admin/officials/assignable-roles` lists what the caller
  may appoint and at which levels; `GET /admin/users?phone=` and `POST /admin/role-assignments/:id/revoke`
  find a person and remove a role. The appointed official signs in with an SMS code like every official.
* Geographic Management (`geography.manage`; admin website: Geographic Management): `GET|POST /admin/geography/<level>`
  and `GET|PATCH /admin/geography/<level>/:id` for `states`, `districts`, `talukas`, `panchayats`, `villages`. A
  place is managed by whoever holds the permission at a scope covering its parent; names are unique under one
  parent (English or Gujarati, any case: `409 CONFLICT`); parents never change and nothing is deleted
  (`isActive: false`). Inactive villages leave the public pickers (`/public/geography/...`) at once.
  A village belongs to a taluka (`POST villages { talukaId, gramPanchayatId? }`; with only `gramPanchayatId`, as
  before, the taluka is its taluka). Its Gram Panchayat is optional, must be in the same taluka, and is set once
  (`PATCH { gramPanchayatId }` links a village that has none; a change is `409`), because residents and Panchayat
  records belong to it. Names and codes of villages are unique within the taluka. A village without a Panchayat
  is not offered to residents (`/public/geography/panchayats/:id/places`) and cannot be followed for notices.
  Countries (`/admin/geography/countries`, national scope) sit above the states: a state belongs to one country
  (`POST states { countryId }`; may be left out while only one country exists), state names are unique within
  their country, and a country and its states reach the public pickers only while both are active. The
  migration added India (`IN`) and put every existing state under it.
* Public address pickers: `GET /public/geography/countries`, `/countries/:id/states`, and
  `/talukas/:id/villages` (active villages linked to an onboarded Gram Panchayat, with `gramPanchayatId`). The
  citizen profile may set the home by village alone (`PATCH /citizen/me { home: { villageId } }`): the home
  Panchayat is the village's; `home` in the profile now also names the taluka, district, state and country.
* Department Management (`departments.manage`): `GET|POST /admin/departments`, `GET|PATCH /admin/departments/:id`
  (changing the level or area needs `reason` and authority over both areas; kept in
  `department_reclassifications`), `GET /admin/departments/:id/history`, `PUT|DELETE|GET /admin/departments/:id/logo`
  (multipart `image`, stored as a private WebP). `GET /admin/department-options` (any official) lists active,
  confirmed departments for a place, for forms.
* Department officers (`departments.manage` at a scope covering the posting): `GET|POST /admin/officers`,
  `GET|PATCH /admin/officers/:id`, `POST /admin/officers/:id/transfer` (`reason` required; history in
  `officer_assignments`), `GET /admin/officers/:id/history`, `PUT|DELETE|GET /admin/officers/:id/photo`;
  officer types at `GET|POST /admin/officer-types`, `PATCH /admin/officer-types/:id` (changes: national scope).
  A profile never creates an account. `POST /admin/officers/:id/account { phone }` gives sign-in access by
  appointing the `DEPARTMENT_OFFICER` role (same rules as `POST /admin/officials`, `roles.assign`) and linking
  the account; `POST /admin/officers/:id/account/remove { reason }` revokes it. A transfer moves the role with
  the officer. The database keeps every posting (and every `DEPARTMENT_OFFICER` role) inside its department's
  area and refuses inactive departments.
* `Accept-Language: gu | en` (or `?lang=`) selects the content language; default Gujarati.
* Errors: `{ "error": { "code", "message", "details?", "requestId" } }`. Every response has `X-Request-Id`.
* Deployment behind proxies (client IPs for rate limits and audit): [docs/DEPLOYMENT-PROXY.md](docs/DEPLOYMENT-PROXY.md).
* Rate limits answer 429 `RATE_LIMITED` with `Retry-After` (see docs/ARCHITECTURE.md §8).
* OpenAPI JSON at `/docs-json` for generating typed clients for the admin website and the mobile app.

## Notes

* Database migrations contain hand-written SQL (CHECK constraints and an append-only trigger on `audit_logs`).
  When creating a migration with `prisma migrate dev`, keep these intact.
* The Prisma generator uses `importFileExtension = ""`. Don't remove it: the default `.ts` imports break the compiled build.
