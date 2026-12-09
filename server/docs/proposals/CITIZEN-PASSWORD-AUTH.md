# Proposal: citizen username + password, alongside mobile OTP

Status (2026-12-09): **Phase 1 implemented locally** (official sign-in boundary, §2), approved on 2026-12-09. It is
not committed, pushed or deployed, and the migration has not been applied to the persistent development database.
**Phases 2–5 are not implemented** and each needs explicit approval (§12).

This replaces the earlier "SMS-code sign-in only" decision **for citizens only**. Officials keep the official SMS
sign-in, which is now protected at the backend so that no citizen session can act as an official (§2).

**Decisions recorded on 2026-12-09:**

| # | Decision | Status |
|---|---|---|
| D1 | Fresh registration only. No migration of existing accounts and no later username/password setup. | **Decided** |
| D2 | Username stays reserved permanently after erasure, through a minimal tombstone (§5) | **Approved** (with the §5.2 privacy and retention safeguards) |
| D3 | Generic response for an already-registered mobile number at sign-up | **Decided** |
| D4 | SMS *notification* (not an OTP challenge) after a password sign-in from an unrecognized device | **Decided** |
| D5 | No password pepper initially; properly configured argon2id | **Decided** |
| D6 | Username: 4–30 characters, `a–z 0–9 . _`, starting with a letter, case-insensitively unique, immutable | **Decided** |
| D7 | Citizen cleanup: **no action required**, because there are zero citizen accounts (§1) | **Decided** |
| O1 | Extra username rules: no `..` or `__`, no trailing `.` or `_`, a central reserved-name list (official titles and variations) | **Approved** |
| O2 | A citizen appointed official keeps the password hash, but password sign-in is refused while they are staff | **Approved** |
| O3 | Reserve the normalized readable username in the minimal tombstone; no phone, password hash or other personal data kept | **Approved** |

---

## 1. Fresh start and cleanup assessment (D1, D7)

### 1.1 Read-only assessment (local development database, 2026-12-09)
The assessment ran in a `READ ONLY` transaction, which even refused to create a temporary view, and was rolled
back. Afterwards, write counters, trigger states, database settings, data fingerprints and the checksums of the
configuration and environment files were all identical to before.

**Classification used** (deliberately conservative; the application itself has no "citizen" flag):

> **Official** = a user with *any* row, active or revoked, in `role_assignments` or `permission_grants`, or
> linked from `department_officers.userId` or `panchayat_functionaries.userId`.
> **Citizen** = every other user.

| Item | Count |
|---|---|
| Users, total | 1 |
| **Citizen accounts** | **0** |
| Official accounts | 1: the test account `+91******7001`, active `SUPER_ADMIN` / `NATIONAL`. **Preserved with all its data** (7 sessions, 2 consents, 1 role assignment, its audit history) |
| Rows in any of the 75 foreign-key columns that point at a citizen | 0 |
| Audit rows by or about a citizen | 0 (of 30) |

### 1.2 What this means
* **There is no citizen cleanup to execute.** D7 is recorded as *no action required*. No bulk-erasure command
  (the earlier `ops:erase-citizens` idea) will be created or run.
* No existing account is migrated (D1). Every citizen account will be created by the new registration, with a
  username and password from the start.
* Official accounts, including the test Super Admin, keep `username = NULL` and have no password. That is
  intended (§2).

### 1.3 Go-live gate (read-only, before citizen sign-up opens)
Immediately before the new citizen registration is enabled in any environment, run this check **read-only** and
record the result. Go-live proceeds only if `citizens = 0`. If it is not 0, stop and bring the result back for a
decision; nothing is erased automatically.

```sql
BEGIN TRANSACTION READ ONLY;
SELECT count(*) AS citizens
  FROM users u
 WHERE u.status <> 'DELETED'
   AND NOT EXISTS (SELECT 1 FROM role_assignments r WHERE r."userId" = u.id)
   AND NOT EXISTS (SELECT 1 FROM permission_grants g WHERE g."userId" = u.id)
   AND NOT EXISTS (SELECT 1 FROM department_officers o WHERE o."userId" = u.id)
   AND NOT EXISTS (SELECT 1 FROM panchayat_functionaries f WHERE f."userId" = u.id);
ROLLBACK;
```

### 1.4 Why hard deletion is never the method (relevant to future erasure)
`users` is referenced by 75 foreign-key columns: 34 `RESTRICT`, 38 `SET NULL`, 3 `CASCADE`.
* **Consents block it.** Every registered citizen has `consents` rows; `consents.userId` is `RESTRICT`, and
  `consents` is append-only (`consents_no_update_delete`).
* **Grievance history blocks it too.** `grievances.citizenId` and `grievance_events.actorId` are `RESTRICT`, and
  `grievance_events` is append-only.
* **Authorship would be lost.** The 38 `SET NULL` columns would silently erase who created content and finance
  records.
* **The audit log is not a blocker.** `audit_logs` has no foreign key to `users`, so it never blocks erasure and
  is never modified by it; rows are only ever appended.
* **Disabling append-only protections is ruled out** in every case.

Accounts created after launch are therefore **anonymized**, never hard-deleted (§5).

---

## 2. Official account protection (backend-enforced)

### 2.1 The gap today
* Sessions do not record how they were created.
* `/admin/**` authorizes by the **user's** permissions, not by the session.
* As a result, a Super Admin's session from the *citizen* SMS sign-in can call `/admin` APIs; the e2e tests rely on
  this.

This is harmless while both sign-ins are SMS codes. It must be closed **before** any password exists (Phase 1).

### 2.2 Rules
1. **Officials sign in only through the existing official SMS flow** (`POST /auth/staff/otp/verify`), which is
   unchanged: it never registers anyone, is open only to active staff, and every refusal looks the same.
2. **Citizen sessions never authorize `/admin/**`.** Every session records `authMethod`:
   * `STAFF_OTP` for the official SMS sign-in;
   * `OTP_SMS` for the citizen mobile + code sign-in;
   * `PASSWORD` for username + password;
   * `REGISTER_OTP` for a new registration.

   **Only `STAFF_OTP` is accepted for `/admin/**`** and for any route marked staff-only.
3. **Officials cannot use username + password sign-in.**
   * Existing officials have no username or password, so Method B is impossible for them.
   * If a citizen with a password is later appointed, Method B checks staff status **after** verifying the
     password and refuses with 403 `OFFICIAL_SIGN_IN_REQUIRED`: no session is issued and the refusal is audited.
     The error comes only after the password is proven, so it reveals nothing to a guesser.
   * On their first staff role or grant, all their existing `PASSWORD` and `OTP_SMS` sessions are revoked.
   * The password hash is kept but cannot be used while they are staff. If every staff role is later revoked, the
     account is a citizen again and Method B works (O2, approved).

### 2.3 Where it is enforced (two backend layers)
| Layer | Enforcement |
|---|---|
| Session store | `sessions.authMethod` is set when the session is created, copied unchanged on refresh, and **never upgraded**: a refresh cannot turn a citizen session into a staff session |
| Authentication guard (`JwtAuthGuard`) | Loads the session row, as it already does to check revocation and expiry, and puts `authMethod` on the request principal. The JWT is not trusted for this |
| Authorization guard (`PermissionsGuard`) | For `/admin/**` and staff-only routes, refuses anything but `authMethod = STAFF_OTP` with 403 `STAFF_SESSION_REQUIRED`, **before** checking permissions |
| Password sign-in service | Refuses officials (rule 3) |
| Role assignment / grant services | Revoke the person's non-`STAFF_OTP` sessions on their first staff role |

* **Existing sessions.** Sessions created before the change have `authMethod = NULL` and are treated as
  non-staff, so officials sign in again once.

### 2.4 Phase 1 as implemented (2026-12-09)
* **Migration `20261218000000_session_auth_method` (additive):**
  * enum `AuthMethod { STAFF_OTP, OTP_SMS }` and a nullable `sessions."authMethod"`. `PASSWORD` and
    `REGISTER_OTP` are added in Phase 3, with the sign-ins that use them.
  * Trigger `sessions_auth_method_fixed`: refuses changing a session's method, and refuses a new session whose
    refresh-token family already has another method.
  * No existing row is changed. Verified with no drift against the Prisma schema on a throwaway database.
* **Backend:**
  * `SessionService.start()` takes the method from the sign-in service: staff sign-in → `STAFF_OTP`, citizen sign-in
    → `OTP_SMS`. Refresh copies it.
  * `JwtAuthGuard` reads it from the session row into the principal.
  * `PermissionsGuard` refuses `/admin/**` and `@RequireStaff` routes with 403 `STAFF_SESSION_REQUIRED` unless the
    method is `STAFF_OTP`, before permissions are checked.
  * `GET /me/access` adds `session.authMethod`.
* **Admin website:** a session that is not `STAFF_OTP` is treated as signed out, and `STAFF_SESSION_REQUIRED` means
  "sign in again".
* **Not done in Phase 1:** revoking a person's citizen sessions when they are appointed (§2.2 rule 3) would change
  existing session records, so it waits for separate approval. It is not needed for the boundary, because those
  sessions are refused on administration anyway.
* **Tests:** new e2e suite `session-auth-method.e2e-spec.ts` (8 tests: citizen-only, official-only, dual-role,
  Super Admin, NULL sessions, client-supplied method, DB triggers). Existing suites now sign officials in through the
  official sign-in (`useStaffSession` helper); 4 expectations changed from `FORBIDDEN` to `STAFF_SESSION_REQUIRED`.
  There is also a web unit test for the admin website's handling.
* **Admin website.** It already uses the official sign-in, so it needs no change beyond handling the new error code.

---

## 3. Current implementation (inspected 2026-12-09)

* **Citizen sign-in and registration are one flow.** `POST /auth/otp/request`, then `POST /auth/otp/verify`. An
  unknown number is **registered automatically** after the code and the consents. There are **no usernames, no
  passwords and no TOTP** anywhere; TOTP exists only in the unapproved [ADMIN-MFA.md](ADMIN-MFA.md), for officials.
* **OTP:**
  * a 6-digit `crypto.randomInt` code, stored in Redis only as an HMAC (`OTP_HASH_SECRET`) and compared in constant
    time;
  * valid for 300 s, single-use, 5 attempts;
  * a 60 s resend cooldown and hourly limits per phone (5) and per IP (30), plus HTTP throttles;
  * challenges are namespaced by purpose. The console SMS driver, which logs codes, is refused in production.
* **Sessions:**
  * 15-minute JWT access tokens and rotating refresh tokens, stored only as SHA-256, with reuse detection by family;
  * sign-out and sign-out-everywhere;
  * shorter staff sessions (30 min idle, 12 h maximum);
  * UTC timestamps (connections pinned to UTC).
* **Audit and logs:**
  * `audit_logs` is append-only and hash-chained; `consents` is append-only;
  * the logger redacts tokens, cookies, `*.otp`, `*.phone` and `*.password`;
  * the validation pipe rejects unknown body fields.

---

## 4. Citizen registration (D3, D6)

```
Browser                     API                                   Redis / DB
 │ phone, username, password │                                         │
 ├──── POST /auth/register/start ─────────►│ validate + normalize all three        │
 │                           │ rate limits (IP, phone)                 │
 │                           │ username free? (DB lookup + reserved list)          │
 │                           │ password policy; hash with argon2id     │
 │                           │ phone already registered? → generic path (D3)       │
 │                           ├── pending registration (hash only) ───► reg:<hmac(phone)>, TTL = OTP TTL
 │                           ├── OTP purpose "register" ─────────────► otp:c:register:…
 │◄─── 202 { expiresIn, resendAfter } (identical whether or not the phone is registered)
 │ code + consents           │                                         │
 ├──── POST /auth/register/verify ────────►│ verify + consume the code (atomic)    │
 │                           │ ONE transaction: insert user (username, phone, phoneVerifiedAt),
 │                           │   user_passwords row, consents, audit "auth.register"
 │                           │ unique violation (race) → 409 USERNAME_TAKEN, nothing created
 │◄─── 200 tokens (authMethod = REGISTER_OTP) ─────────────────────────│
```

* **Activation only after verification.** Before the code is verified, nothing is in the database. The pending
  registration is in Redis only, holds the **argon2id hash** (never the password), and expires with the code. An
  unverified registration has no account and cannot get a session.
* **Separate codes.** A sign-in code cannot complete a registration, and the reverse.
* **D3: already-registered number.**
  * `/register/start` answers the same 202 either way.
  * For a registered number, **no code** is sent and no pending registration is stored. Instead the number gets an
    SMS: "This mobile number already has a Gram Panchayat account. Sign in, or reset your password."
  * At most 1 such SMS per number per hour.
  * The verify step then fails like a wrong code.
* **Username taken.** This has to be revealed so the person can choose another: through a debounced
  `GET /auth/username-availability` and through `/register/start`, under their own rate limit.
* **Concurrency.** The unique index decides username races; the loser gets 409 `USERNAME_TAKEN`. The existing
  atomic attempt-and-consume script lets only one verify use a code.

### 4.1 Username rules (D6)
> **As implemented in Phase 2, see §7.1.** Where §7.1 differs from this section (the first assignment of a
> username to an account that has none; `._` and `_.` allowed, as the Phase 2 instructions list only `..` and
> `__`; the reserved list), §7.1 is what the database enforces.

* **Normalization**, in the API and the shared web schema alike: Unicode NFKC, then trim, then lower-case. The
  result must be ASCII and match the rules below. Anything else is refused, which rules out look-alike characters.
* **Allowed:** 4–30 characters, `a–z 0–9 . _`, first character a letter. Database `CHECK`:
  `username ~ '^[a-z][a-z0-9._]{3,29}$'`.
* **Case-insensitive uniqueness.** Only the normalized lower-case form is stored, and the `CHECK` forbids
  upper-case. So the plain unique index `users_username_key` *is* case-insensitive. `Ramesh`, `RAMESH` and
  `ramesh` are the same username.
* **Immutable after creation.** The trigger `users_username_immutable` (BEFORE UPDATE) refuses any change with
  `username is permanent`, NULL → value included. That covers every application path:
  * `username` is not in the profile DTO, so it is rejected with 400;
  * admin and Super Admin user APIs have no username field;
  * any Prisma or SQL update used by the application is refused by the trigger.
* **Exceptional renames.** These are **not built.** If one were ever needed, it would be a separately approved,
  audited procedure outside normal operation.
* **Additional rules (O1, approved):**
  * no consecutive separators (`..`, `__`, `._`);
  * no trailing `.` or `_`;
  * a reserved-name list: `admin`, `administrator`, `root`, `system`, `support`, `help`, `gram`, `panchayat`,
    `sarpanch`, `talati`, `official`, `null`, `undefined` and similar, to prevent impersonation of officials.

---

## 5. Account erasure after launch and username reservation (D2: separate policy decision)

### 5.1 Erasure process for accounts created after launch
The existing, tested self-service erasure (`DELETE /citizen/me`, which needs a fresh deletion code sent to the
phone) is reused and extended. In **one transaction** it:
* revokes any roles and grants;
* deletes device tokens and notification settings, preferences and subscriptions;
* **revokes all sessions**;
* deletes the profile photo;
* clears every personal field (name, email, gender, home place, address, PIN);
* replaces the phone with `erased:<id>`, which frees the number for a new registration;
* sets `status = DELETED` and `deletedAt`;
* appends a `users.erase` audit row.

**New in this proposal:**
* the `user_passwords` row is deleted in the same transaction;
* pending registrations, lockout counters and OTP state for the number are cleared from Redis;
* the username is handled according to D2.

Consents, grievances and audit rows stay, linked to the anonymous row. Append-only protections are never disabled.

### 5.2 Proposal: permanent reservation through a minimal tombstone
After erasure the `users` row keeps only:
* `id`;
* `username`;
* `status = DELETED`;
* `deletedAt`;
* the phone tombstone `erased:<id>`;
* `createdAt` / `updatedAt`.

Nothing else remains. The username is never released, so it can never be re-registered by someone else.

**Why reserve.** A username is a permanent public-facing identifier. If it were released:
* someone else could take it and be mistaken for the former holder, for example in screenshots, past
  correspondence, or by officials who knew that name;
* records that quote the username outside the database (letters, notices, exported reports) would then point to
  the wrong person.

**Privacy, legal and retention implications** (to be confirmed with the Panchayat's legal advisor; this is not
legal advice):
* **It is still personal data.** A username is chosen by the person and often contains their name, so keeping it
  means keeping some personal data after erasure. India's Digital Personal Data Protection Act, 2023 expects
  personal data to be erased once its purpose is served or consent is withdrawn, unless retention is needed for a
  legitimate purpose or required by law. Preventing impersonation and keeping records unambiguous must be
  documented as that purpose.
* **Minimization.** Only the username is kept: no name, phone, email, address or photo. It is not shown anywhere
  after erasure; the profile and admin views show "Deleted account".
* **Retention period.** Permanent, for the lifetime of the system. This must be stated explicitly.
* **Transparency.** The privacy policy must say, before launch, that a username stays reserved after account
  deletion. Changing the policy text bumps `PRIVACY_POLICY_VERSION`, which the existing consent mechanism already
  turns into a fresh acceptance.
* **Access.** Erased rows are excluded from user lists and searches. The username is visible only in the database
  and in audit context.

**Alternative (O3): reserve a hash instead of the name.**
* On erasure, store the SHA-256 of the normalized username in a `reserved_usernames` table, and set
  `users.username` to NULL. The immutability trigger would need one narrow exception: NULL is allowed only in the
  same update that sets `status = DELETED`.
* This keeps less in readable form. But short usernames can be recovered from an unsalted hash by guessing, so it is
  pseudonymized, not anonymized, and still personal data.
* It adds a table and a trigger exception for limited privacy gain. *Recommended: the minimal tombstone (5.2).*

**If D2 is not approved:** the username would be released on erasure. That needs the same narrow trigger exception
as O3, without the reservation table.

---

## 6. Citizen sign-in: two alternative methods (D4, D5)

### Method A: mobile number + OTP (existing, tightened)
1. `POST /auth/otp/request { phone }` always gives 202 with the same body. **A code is sent only if an active
   account exists.**
2. `POST /auth/otp/verify { phone, code, consents?, device? }`: an unknown number fails like a wrong code
   (`OTP_INVALID`). It **no longer registers**.
3. All existing protections stay: expiry, single use, attempt limit, cooldown, hourly limits, throttles and audit.
4. A successful OTP sign-in clears any password lockout, so a locked-out citizen always has a way in.
5. The session gets `authMethod = OTP_SMS` and never reaches `/admin/**` (§2).

### Method B: username + password (new; no extra OTP step)
1. `POST /auth/password/sign-in { username, password, consents?, device? }`.
2. Normalize the username. Check the per-IP throttle, the per-username failure counter and the per-IP failure
   counter (Redis TTLs).
3. Load the user and `user_passwords`. **If either is missing, verify against a fixed dummy hash anyway**, so the
   response time does not reveal whether the account exists.
4. Wrong password, unknown username or no password: the same 401 `INVALID_CREDENTIALS` "Username or password is
   incorrect".
5. Correct password, then:
   * a suspended account gets 403 `ACCOUNT_SUSPENDED`;
   * **an official gets 403 `OFFICIAL_SIGN_IN_REQUIRED`** (§2.2);
   * outstanding consents get `CONSENT_REQUIRED`.
6. Success:
   * tokens are issued with `authMethod = PASSWORD`;
   * `lastLoginAt` is set and `auth.password-sign-in` is audited;
   * the hash is re-computed if its parameters are outdated;
   * a **D4 notice** is sent if the device is unrecognized.

### D4: new-device notification (notification only, never a challenge)
* **Device identity.**
  * The public website's BFF sets a long-lived random `gp_device` cookie (httpOnly, Secure, SameSite=Lax, 1 year)
    and sends it as `device.deviceId`. It is a random identifier, not a credential.
  * Mobile apps send their installation ID, as they already can.
* **Unrecognized** means this user has no session, of any method, in the last 180 days with the same `deviceId`. No
  new table is needed; `sessions.deviceId` already exists.
* **The notice.** After a successful password sign-in on an unrecognized device, an SMS is queued **after** the
  response:

  > "Your Gram Panchayat account was signed in with username and password on a new device on 9 Dec, 14:05 IST. If
  > this was not you, sign in with your mobile number and reset your password."

  * It contains no link or token.
  * At most 1 per user per hour.
  * A failed SMS never blocks or undoes the sign-in.
  * Audited as `auth.new-device-notice`; times are stored in UTC and shown in IST only in the text.
* **SMS cost.** One message per new device. Expected to be small, and bounded by the hourly limit.

### D5: password hashing (argon2id, no pepper)
* **Algorithm.** argon2id through the built-in `node:crypto.argon2` (Node ≥ 24.7). There is **no new
  dependency**; `engines` is raised from `>=24.0.0` to `>=24.7.0`.
* **Parameters.** OWASP baseline: memory 19 MiB (19 456 KiB), 2 passes, parallelism 1, 32-byte output, 16-byte
  random salt per password. Stored as a PHC string (`$argon2id$v=19$m=19456,t=2,p=1$…`).
* **Configuration.** The parameters are constants in code, not environment variables, so they cannot be
  misconfigured per deployment. Phase 3 benchmarks them on the target server, aiming for about 50–250 ms per hash,
  and raises memory or passes if the server allows.
* **Re-hash** at sign-in when stored parameters are older than the current ones.
* **Resource limit.** At most 4 hashes run at the same time per API instance (a semaphore), so a flood of sign-ins
  cannot exhaust memory (4 × 19 MiB). Excess requests wait briefly, then get 429.
* **Dummy hash** for unknown usernames: computed once at startup with the same parameters.
* **Password policy.** 10–128 characters (the upper limit prevents hashing DoS), NFKC-normalized, no composition
  rules (NIST SP 800-63B). Refused if in the bundled common-password list or if it contains the username or the
  mobile digits.
* **No pepper (D5).** It can be added later without a migration, by wrapping the hash on the next sign-in.

### Supporting flows
* **Forgot password:** `POST /auth/password/reset/request { phone }` gives a generic 202 and sends a code (purpose
  `password-reset`) only to an active citizen account. Then `POST /auth/password/reset/confirm { phone, code,
  newPassword }` sets the hash, **revokes all sessions**, and audits `auth.password-reset`.
* **Change password:** `POST /citizen/me/password { currentPassword, newPassword }` revokes all *other* sessions and
  audits `auth.password-changed`.

---

## 7. Database changes (additive; no existing row rewritten; phased)

| Phase | Change |
|---|---|
| 1 | `enum AuthMethod { STAFF_OTP OTP_SMS PASSWORD REGISTER_OTP }`; `sessions.authMethod AuthMethod?` (NULL = created before the change, treated as non-staff) |
| 2 | `users.username VARCHAR(30) NULL` + `CHECK` (§4.1) + unique index `users_username_key` + trigger `users_username_immutable` |
| 2 | `user_passwords (userId PK/FK → users RESTRICT, hash VARCHAR(255) CHECK (hash LIKE '$argon2id$%'), passwordChangedAt, createdAt)`, a separate table so hashes are never part of a `users` select |
| (only if O3) | `reserved_usernames (hash CHAR(64) PK, reservedAt)` and the narrow trigger exception |

* **Unchanged:** `consents` and `audit_logs` keep their append-only protection. No trigger is disabled. Existing
  rows keep `username = NULL`.
* **Not selected by profile, admin or officer APIs:** `user_passwords` is never read there. A test checks every
  response shape.

### 7.1 Phase 2 as implemented (2026-12-09)

Migration `20261219000000_citizen_username_password` (applied to the development database on 2026-12-09, together
with the pending Phase 1 migration). Schema: `prisma/schema/identity.prisma`. Tests:
`test/db/citizen-username.e2e-spec.ts` (45) and `test/user-password-schema.e2e-spec.ts` (6).

**`users.username VARCHAR(30) NULL`**
* `users_username_check`: `username_is_valid()`: `^[a-z][a-z0-9._]{2,28}[a-z0-9]$`, no `..`, no `__`. So 4–30
  characters, a letter first, no trailing `.` or `_`. The database never rewrites a value: the API normalizes
  (NFKC, trim, lower-case) and anything not already normalized, upper case included, is refused.
* `users_username_key` (plain unique index). Only lower case can be stored, so it is case-insensitive.
* `users_erased_username_check`: an erased account (`deletedAt` set) holds no username.
* Trigger `users_username_immutable` (BEFORE UPDATE OF username):
  * NULL → valid username: allowed. It is allowed only once, because a live account can never go back to NULL.
  * the same value again: allowed. Unrelated updates never fire the trigger.
  * any other change: refused (`users: a username cannot be changed or removed once assigned`). This includes a
    **case-only change** (`ramesh` → `Ramesh`): the trigger compares values exactly as stored, so a case change is
    a change, and it is refused before the format `CHECK` runs.
  * removal (→ NULL): refused, except by erasure. Erasure is allowed only when, in the same transaction, the row
    is being erased (`deletedAt` set) and the name is already reserved as `ACCOUNT_ERASED`.
* Trigger `users_username_reserved` (BEFORE INSERT OR UPDATE OF username): a newly assigned name must not be in
  `username_reservations`.

**`username_reservations (id, normalizedUsername UNIQUE, reason SYSTEM | ACCOUNT_ERASED, reservedAt)`**
* The reserved-word list and the erased-account tombstones (D2, O3) are kept in one table, so one unique index and
  one check cover both. It holds no user id, phone, hash or profile data.
* **SYSTEM** rows are seeded by the migration with the 15 required words. Each word also blocks its *skeleton*,
  the same name with `.` and `_` removed: `superadmin` blocks `super.admin`, `talati_mantri` blocks
  `talatimantri`, and `root` blocks `ro.ot`. Matching is exact on the skeleton, never on a substring, so
  `rooted`, `adminbhai` and `officers` stay available. Words are added or released by later migrations (INSERT or
  DELETE; SYSTEM rows are never edited).
* **ACCOUNT_ERASED** rows are permanent: no UPDATE, DELETE or TRUNCATE (triggers).
* **No conflict.** A SYSTEM word cannot be added while an account holds it or its skeleton. The deferred
  constraint trigger `username_reservations_released` checks at commit that no reserved name is still held by
  an account.
* **Concurrency.** Every claim (a new username, a new reservation) takes `pg_advisory_xact_lock` on the name's
  skeleton, then checks the other table with a fresh READ COMMITTED snapshot. Two registrations of one name are
  settled by the unique index. A registration racing a reservation is serialised by the lock. Claims are refused
  in REPEATABLE READ or SERIALIZABLE transactions, where the snapshot could miss the rival (tested).

**`user_passwords (id, userId UNIQUE → users ON DELETE CASCADE, passwordHash, passwordChangedAt, createdAt, updatedAt)`**
* `user_passwords_hash_check`: only an argon2id PHC string,
  `$argon2id$v=19$m=…,t=…,p=…$<salt ≥ 8 bytes>$<hash ≥ 16 bytes>` (unpadded base64). Plain text, bcrypt and
  argon2i are refused. **Phase 3 must store the hash in this form**: `node:crypto` argon2 returns raw bytes, so
  the service encodes the PHC string.
* Trigger `user_passwords_owner`: only a live account with a username may have a password, and a password never
  moves to another account. The account row is locked `FOR SHARE`, so a concurrent erasure waits.
* Trigger `users_erased_password`: an account cannot be erased while it still has a password.
* `ON DELETE CASCADE`: accounts are never hard-deleted (§1.4). If one ever were, its credential would go with it.
* Prisma does not load `User.password` unless a query asks for it. No existing query does, and the tests check
  the profile and admin lookup responses and the default user query.

**Future erasure, Phase 3: one transaction, in this order.** Any other order is refused by the database.
1. `INSERT INTO username_reservations (normalizedUsername, reason) VALUES (<username>, 'ACCOUNT_ERASED')`.
2. `DELETE FROM user_passwords WHERE userId = <id>`.
3. The existing anonymising `UPDATE users`, plus `username = NULL`.
4. At commit, the deferred check confirms that the account released the name.

If any step is missing, the transaction fails and nothing changes:
* without step 1, the trigger refuses removal;
* without step 2, `users_erased_password` refuses;
* without `username = NULL`, `users_erased_username_check` refuses.

**Until Phase 3 changes `DELETE /citizen/me`, an account that has a username cannot be erased.** This is
deliberate, and no such account exists yet.

**How Phase 3 restricts password sign-in.** No new status field was added: `users.status` (ACTIVE, SUSPENDED,
DELETED) and the active `role_assignments` already carry what is needed.
* **Eligible:** `status = ACTIVE`, `deletedAt` NULL, a username, a `user_passwords` row, and **no active role
  assignment** (`revokedAt IS NULL`; VILLAGER is never stored). Anything else gets the same generic 401.
* **Officials:** existing officials have no username or password. An official who was a citizen keeps the hash
  (O2), but the role check refuses password sign-in while they hold a role. On revocation it works again.
* **Official SMS sign-in** (`/auth/staff/otp/verify`, `STAFF_OTP` sessions) is unchanged. Password sessions will
  use a new `AuthMethod` value (`PASSWORD`, added in Phase 3), never `STAFF_OTP`, so Phase 1 keeps them out of
  `/admin/**`.

**Reserved-word proposals (not added; need approval).** These come from the project's roles, designations and
glossary. Each would be one `INSERT` in a later migration.
* **Roles:** `state_admin`, `district_admin`, `taluka_admin`, `panchayat_admin`, `ward_member`,
  `finance_manager`, `content_manager`, `department_officer`, `auditor`, `operator`.
* **Titles:** `talati_cum_mantri`, `mantri`, `gram_sevak`, `vce`, `ddo`, `tdo`, `collector`, `mamlatdar`.
  `vce`, `ddo` and `tdo` are under 4 characters, so they are already impossible.
* **System:** `moderator`, `helpdesk`, `help`, `null`, `undefined`, `anonymous`, `staff`, `government`,
  `gujarat`, `india`.
* `auditor`, `operator`, `collector`, `mantri`, `help` and `staff` are ordinary words too. Whether to reserve
  them is a judgement call.

---

## 8. API changes

| Endpoint | Change |
|---|---|
| `POST /auth/register/start` | **new**: `{ phone, username, password }` → 202 |
| `POST /auth/register/verify` | **new**: `{ phone, code, consents, device? }` → 200 tokens |
| `GET /auth/username-availability?username=` | **new**: `{ available, reason? }`, own throttle |
| `POST /auth/password/sign-in` | **new**: `{ username, password, consents?, device? }` → 200 tokens |
| `POST /auth/password/reset/request` | **new**: `{ phone }` → 202, generic |
| `POST /auth/password/reset/confirm` | **new**: `{ phone, code, newPassword }` → 204 |
| `POST /citizen/me/password` | **new**: change password |
| `POST /auth/otp/request` / `verify` | **changed**: no longer registers; code sent only to existing accounts |
| `GET /citizen/me` | **changed**: adds read-only `username`, `hasPassword` |
| `PATCH /citizen/me` | unchanged; `username` is rejected (400) |
| `DELETE /citizen/me` | **changed**: also removes the password and Redis state; username per D2 |
| `/admin/**`, staff-only routes | **changed**: require a `STAFF_OTP` session |
| `POST /auth/staff/otp/verify` | unchanged, except that it sets `authMethod = STAFF_OTP` |

* **New error codes:** `INVALID_CREDENTIALS`, `USERNAME_TAKEN`, `USERNAME_INVALID`, `PASSWORD_TOO_WEAK`,
  `STAFF_SESSION_REQUIRED`, `OFFICIAL_SIGN_IN_REQUIRED`.
* **Log redaction** adds `*.newPassword`, `*.currentPassword`, `*.code` and `*.username` (usernames are personal
  data).

---

## 9. Security risks and mitigations

| Risk | Mitigation |
|---|---|
| A citizen session reaching `/admin` | `authMethod` stored per session, never upgraded on refresh, required as `STAFF_OTP` by the authorization guard (Phase 1, before passwords exist) |
| An official using password sign-in | refused after password verification (`OFFICIAL_SIGN_IN_REQUIRED`); non-staff sessions revoked on appointment |
| Credential stuffing (no OTP on Method B) | per-IP throttle (10/min); per-username lockout 15 min after 5 failures, doubling up to 24 h; per-IP failure ceiling; common-password list; audit; D4 notice on new devices |
| Lockout used to block a citizen | Method A still works and clears the lockout; the response does not reveal the lock |
| Hash theft | argon2id with the parameters above; separate table; never selected by APIs; re-hash on upgrade |
| Hashing DoS | 128-character maximum; at most 4 hashes at once; throttles |
| Account enumeration | generic 401; dummy-hash timing; identical 202 from OTP request, registration start (D3) and reset request; only username availability is revealed, under a throttle |
| SMS cost and abuse | existing OTP quotas; codes only for real accounts or valid registrations; at most 1 "already registered" SMS and 1 new-device SMS per hour each |
| Username race or change | unique index; immutability trigger; DTO whitelist; tests |
| Secrets in logs | extended redaction; `/auth/**` request bodies never logged; tests check captured logs |
| Time | all timestamps via Prisma (UTC-pinned); lockouts and limits as Redis TTLs |

**Accepted trade-off.** Without a second OTP, a password alone opens a citizen account: profile, home address,
grievances. The lockouts, password policy, generic errors, audit and the D4 notice are the compensating
controls. None of this extends to official access (§2).

---

## 10. Frontend changes

* **Shared packages:** `usernameSchema` (same normalization and rules as the API), `passwordSchema`, the new error
  codes, and `authMethod` on the session type.
* **Public BFF:** routes `/session/register/start|verify`, `/session/password/sign-in`,
  `/session/password/reset/request|confirm`, plus the `gp_device` cookie. Tokens stay in httpOnly cookies.
* **Public website:**
  * **`/sign-up`:** mobile, username (live availability, rules shown), password with show/hide and strength hint,
    and confirm password; then the code, then the terms and privacy policy.
  * **`/sign-in`:** two tabs, "Mobile number + code" and "Username + password", plus "Forgot password?".
  * **Profile:** username read-only ("cannot be changed"); a change-password section.
* **Admin website:** sign-in unchanged, plus a clear message for `STAFF_SESSION_REQUIRED`. Usernames are read-only
  in user details; erased accounts show "Deleted account".
* **Gujarati and English** text for every new message.

---

## 11. Test cases

**Official protection (Phase 1)**
1. A Super Admin's `OTP_SMS` session gets 403 `STAFF_SESSION_REQUIRED` on `/admin/**` and staff-only routes. The
   same user's `STAFF_OTP` session works.
2. Refresh keeps `authMethod`; a citizen session can never become `STAFF_OTP`. Pre-change sessions (NULL) are
   refused on `/admin/**`.
3. Appointing a citizen revokes their `OTP_SMS` and `PASSWORD` sessions; their `STAFF_OTP` sign-in works.
4. An official with a correct password gets 403 `OFFICIAL_SIGN_IN_REQUIRED`, no session is created, and the refusal is
   audited. With a wrong password they get the generic 401.

**Registration**
5. Valid data plus the correct code: account created, normalized username, argon2id hash in `user_passwords`,
   consents and `auth.register` written.
6. Nothing is in the database before verification; the pending registration expires; Redis never holds the
   plaintext password.
7. `USERNAME_TAKEN` for any case variant (`Ramesh` / `ramesh`) or NFKC look-alike. `USERNAME_INVALID` for 3 or 31
   characters, a leading digit, upper-case after normalization, non-ASCII, or a disallowed character.
8. Two concurrent registrations for one username: exactly one succeeds.
9. **D3:** a registered number gets the identical 202, no code, one "already registered" SMS (rate-limited), and no
   new account; verify fails generically.
10. A sign-in code cannot complete a registration, and the reverse.
11. Weak passwords are refused: common, under 10 characters, over 128, containing the username or the phone.

**Method A**
12. Existing account: sign-in works, `authMethod = OTP_SMS`, `lastLoginAt` in UTC matches `now()`.
13. Unknown number: 202, no SMS sent, verify fails generically, **no account created**.
14. Expiry, reuse, 5 wrong attempts, cooldown, hourly limits and throttle behave as today.
15. Suspended account gets `ACCOUNT_SUSPENDED` after a valid code. A successful OTP sign-in clears a password lockout.

**Method B**
16. Correct credentials: tokens, `authMethod = PASSWORD`, **no OTP sent** (the SMS memory driver is empty).
17. Case and whitespace variants of the username sign in.
18. Wrong password, unknown username, and no-password account: an identical 401 body; the timing spread stays
    within tolerance.
19. Lockout after 5 failures (still 401), reset on success, expiry, and per-IP ceiling.
20. Suspended account with a correct password gets `ACCOUNT_SUSPENDED`; with a wrong one, the generic 401.
    `CONSENT_REQUIRED` and retry work.
21. A hash with older parameters is re-hashed on sign-in. More than 4 concurrent hashes queue, then get 429.
22. **D4:** first password sign-in from a new `deviceId` sends exactly 1 notice; a known device sends none; at most 1
    per hour; an SMS failure does not affect the sign-in; the notice contains no link or code.

**Password reset and change**
23. Reset by code sets a new hash and revokes all sessions; the old password fails. Reset for an unknown number gives
    a generic 202 with no SMS.
24. Change password needs the current password and revokes other sessions.

**Username immutability and erasure**
25. `PATCH /citizen/me { username }` gives 400. Admin APIs have no way to change it. A direct `UPDATE` (Prisma and
    SQL), including NULL → value, is refused by the trigger.
26. Erasure:
    * password row deleted, sessions revoked, personal fields cleared, phone tombstoned;
    * consents, grievances and audit untouched, plus exactly one `users.erase` row;
    * with D2 approved, the username stays reserved: re-registering it gives `USERNAME_TAKEN`;
    * the freed mobile number can register a new account.

**Hygiene**
27. Captured logs contain no password, username, code or token. No profile, admin or officer response contains
    password-hash fields.
28. Go-live gate query (§1.3) returns 0 on a fresh database and counts a seeded citizen correctly. It runs read-only.

---

## 12. Implementation phases (each needs explicit approval; nothing is committed, pushed or deployed without it)

| Phase | Content | Schema? |
|---|---|---|
| **0. Approvals** | D2 and O1–O3: **approved 2026-12-09** | no |
| **1. Official boundary** | **Implemented locally 2026-12-09 (§2.4)**, awaiting review. Revocation of citizen sessions on appointment deferred (needs approval) | yes (additive) |
| **2. Schema** | **Implemented 2026-12-09 (§7.1)** and applied to the development database, awaiting review: `users.username` (CHECK, unique index, immutability), `username_reservations`, `user_passwords`. Existing rows untouched | yes (additive) |
| **3. Backend** | argon2id module (benchmark, semaphore, policy, denylist); registration (D3); Method A without auto-registration; Method B with lockouts, official refusal and D4 notice; reset and change; erasure extension (D2); error codes, redaction, audit. Tests 4–27 | no |
| **4. Web** | shared schemas, BFF routes and device cookie, public sign-up, sign-in, reset and profile; admin message and read-only username; web unit tests and real-API e2e | no |
| **5. Verification and go-live gate** | full `verify` on server and web; README and ARCHITECTURE updates; run the §1.3 read-only gate (test 28) and record the result; separate report on official authentication | no |

---

## Outstanding approval decisions

* **Phase 1 and Phase 2 review**, then approval to commit them. Both migrations were applied to the persistent
  development database on 2026-12-09 (`prisma migrate deploy`). Officials sign in to the admin website once more,
  because sessions from before Phase 1 have no sign-in method.
* **Additional reserved words** (§7.1), if wanted.
* **Revoking citizen sessions on appointment** (§2.2 rule 3): a change to session records, so it needs separate
  approval.
* **Phase 3** and the later phases: each needs explicit approval.
