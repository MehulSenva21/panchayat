# Proposal: second factor for officials (M5) — needs schema approval

Status: **proposal, not implemented.** It needs new tables and one new column, so it waits for approval of the
schema change. The no-schema part of M5 (shorter official sessions) is implemented: idle timeout
`STAFF_SESSION_IDLE_MINUTES` (30) and absolute limit `STAFF_SESSION_MAX_HOURS` (12).

## Why

Officials sign in with an SMS code only. SMS proves possession of the SIM, so SIM swap, SMS interception or a code
read out over the phone gives full administrative access. A second, independent factor closes that.

## Proposed design

* **Factor:** TOTP (RFC 6238, 6 digits, 30 s, SHA-1 for authenticator-app compatibility), implemented with
  `node:crypto`; **no new dependency.** Enrollment returns an `otpauth://` URI; the admin website renders the QR code.
  WebAuthn / passkeys can be added later as a second factor type.
* **Who:** every user holding an active role assignment or permission grant (the same "official" test as the session
  policy). Citizens are unaffected.
* **Flow:**
  1. SMS OTP sign-in as today. For an official, the new session is created with `mfaVerifiedAt = NULL`.
  2. While `mfaVerifiedAt` is NULL, the global guard allows only `/auth/mfa/*`, `/auth/sign-out`, `/auth/revoke`,
     `/me/access` and citizen self-service; every `/admin/**` route answers `403 MFA_REQUIRED`.
  3. `POST /auth/mfa/verify { code }` checks the TOTP (±1 step, each step usable once) and sets `mfaVerifiedAt` on the
     session; refresh carries it to the successor session of the same family.
  4. First sign-in without a factor: `POST /auth/mfa/enroll` → secret + URI; `POST /auth/mfa/enroll/confirm { code }`
     activates it and returns 10 one-time recovery codes (shown once).
* **Recovery and reset:** a recovery code replaces one TOTP check. Losing both requires a reset by a higher-level
  administrator (same rank rules as role assignment), which removes the factor, ends all sessions and is audited.
* **Protection:** TOTP attempts are counted like OTP attempts (lockout after 5) and audited
  (`auth.mfa-failed`, `auth.mfa-locked`, `auth.mfa-enrolled`, `auth.mfa-reset`); secrets are encrypted at rest with
  AES-256-GCM under a new server secret `MFA_ENCRYPTION_KEY`; recovery codes are stored as SHA-256 only.

## Schema change (additive only; no data rewritten)

```prisma
enum MfaFactorType {
  TOTP
}

model MfaFactor {
  id               String        @id @default(uuid(7)) @db.Uuid
  userId           String        @db.Uuid
  type             MfaFactorType
  /// AES-256-GCM ciphertext of the TOTP secret (key: MFA_ENCRYPTION_KEY).
  secretCiphertext String        @db.VarChar(255)
  confirmedAt      DateTime?     @db.Timestamptz(3)
  /// Last accepted time step: a code is never accepted twice.
  lastUsedStep     BigInt?
  createdAt        DateTime      @default(now()) @db.Timestamptz(3)
  revokedAt        DateTime?     @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id])

  @@unique([userId, type], map: "mfa_factors_active_key", where: raw("\"revokedAt\" IS NULL"))
  @@map("mfa_factors")
}

model MfaRecoveryCode {
  id        String    @id @default(uuid(7)) @db.Uuid
  userId    String    @db.Uuid
  codeHash  String    @unique @db.VarChar(64)
  usedAt    DateTime? @db.Timestamptz(3)
  createdAt DateTime  @default(now()) @db.Timestamptz(3)

  user User @relation(fields: [userId], references: [id])

  @@index([userId])
  @@map("mfa_recovery_codes")
}

// Session: + mfaVerifiedAt DateTime? @db.Timestamptz(3)
```

Account deletion must also delete the user's factors and recovery codes.

## Decisions needed

1. Approve the schema change above (and the new secret `MFA_ENCRYPTION_KEY`).
2. **Officials without smartphones.** Some Panchayat officials may only have basic phones and cannot run an
   authenticator app. Options: require MFA only for administrator roles (SUPER/STATE/DISTRICT/TALUKA/PANCHAYAT_ADMIN)
   at first; hardware TOTP tokens; or WebAuthn security keys. Recommendation: start with administrator roles.
3. Rollout: enforce immediately, or a fixed enrollment window during which `/admin/**` works but shows a reminder.
