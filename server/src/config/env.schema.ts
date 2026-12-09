import { isIP } from 'node:net';
import { z } from 'zod';

const booleanString = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');

/** "203.0.113.4", "10.0.0.0/8" or "2001:db8::/32". */
function isAddressOrCidr(value: string): boolean {
  const [address, prefix, ...rest] = value.split('/');
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

/** A browser origin: scheme and host (and port), nothing else. */
function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
  } catch {
    return false;
  }
}

const PLACEHOLDER_SECRET = /change-me/i;

const csv = z.string().transform((value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);

/**
 * Every environment variable the application reads. The app refuses to start when
 * the environment is invalid, so misconfiguration fails fast at boot, not at runtime.
 */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /**
     * Comma-separated list of browser origins allowed by CORS. Empty by default and in the intended
     * deployment: the websites call the API server-side, and mobile apps do not need CORS.
     */
    CORS_ORIGINS: csv.default([]),
    /**
     * Which proxies may set the client address (X-Forwarded-For); see docs/DEPLOYMENT-PROXY.md. Set exactly one:
     * TRUST_PROXY_HOPS = number of appending proxies in front of the API (0 = none, the header is ignored), or
     * TRUST_PROXY_CIDRS = addresses / CIDR ranges of the proxies (safer when the number of hops varies).
     * Required in production; elsewhere defaults to 0 (X-Forwarded-For ignored).
     */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).optional(),
    TRUST_PROXY_CIDRS: csv.optional(),
    SWAGGER_ENABLED: booleanString.optional(),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).default(10),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),

    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(30),
    /** Officials (any role or permission grant): sign-in ends after this long without a refresh. */
    STAFF_SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(720).default(30),
    /** Officials: absolute length of one sign-in, from the OTP verification, whatever the activity. */
    STAFF_SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(72).default(12),

    /** Request rate limiting (per signed-in user, else per client IP). Cannot be disabled in production. */
    RATE_LIMIT_ENABLED: booleanString.optional(),
    /** Default limit per route per minute; sensitive routes have stricter limits in code. */
    RATE_LIMIT_DEFAULT_PER_MINUTE: z.coerce.number().int().min(1).default(300),

    OTP_HASH_SECRET: z.string().min(32, 'OTP_HASH_SECRET must be at least 32 characters'),
    OTP_TTL_SECONDS: z.coerce.number().int().min(60).default(300),
    OTP_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(5),
    /** Minimum wait before another OTP can be sent to the same number. */
    OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(0).default(60),
    /** OTPs per phone number per hour. */
    OTP_MAX_PER_PHONE_PER_HOUR: z.coerce.number().int().min(1).default(5),
    /** OTP requests and verification attempts per client IP per hour. */
    OTP_MAX_PER_IP_PER_HOUR: z.coerce.number().int().min(1).default(30),
    /**
     * Testing only: return the code that was sent in the OTP request response (`testCode`), so a
     * tester can sign in without reading the SMS or the log. Refused in production.
     */
    OTP_EXPOSE_IN_RESPONSE: booleanString.optional(),
    /**
     * console = log the OTP (development only, refused in production); memory = keep it in memory
     * (automated tests only); fast2sms = send through Fast2SMS's DLT route (see docs/SMS-FAST2SMS.md).
     */
    SMS_DRIVER: z.enum(['console', 'memory', 'fast2sms']).default('console'),
    /** Fast2SMS API key (server-only secret; never in a website or app). Required for fast2sms. */
    FAST2SMS_API_KEY: z.string().trim().min(1).optional(),
    /** DLT-approved sender ID (header) added in Fast2SMS's DLT Manager, e.g. GRMPNC. */
    FAST2SMS_SENDER_ID: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3,6}$/, 'A DLT sender ID has 3 to 6 letters')
      .optional(),
    /** Fast2SMS message IDs of the DLT templates (docs/SMS-FAST2SMS.md lists the texts to register). */
    FAST2SMS_TEMPLATE_SIGN_IN_EN: z
      .string()
      .trim()
      .regex(/^\d{1,20}$/, 'A Fast2SMS message ID is a number')
      .optional(),
    FAST2SMS_TEMPLATE_SIGN_IN_GU: z
      .string()
      .trim()
      .regex(/^\d{1,20}$/, 'A Fast2SMS message ID is a number')
      .optional(),
    FAST2SMS_TEMPLATE_ACCOUNT_DELETION_EN: z
      .string()
      .trim()
      .regex(/^\d{1,20}$/, 'A Fast2SMS message ID is a number')
      .optional(),
    FAST2SMS_TEMPLATE_ACCOUNT_DELETION_GU: z
      .string()
      .trim()
      .regex(/^\d{1,20}$/, 'A Fast2SMS message ID is a number')
      .optional(),
    /** Only changed by tests (a local mock gateway). */
    FAST2SMS_BASE_URL: z.string().url().default('https://www.fast2sms.com'),
    /** How long to wait for Fast2SMS before the code request fails (the user may ask again). */
    FAST2SMS_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),
    /**
     * Secret in the delivery-report webhook URL configured at Fast2SMS. Unset = the webhook is off
     * (the endpoint answers 404). At least 32 random characters: `openssl rand -hex 32`.
     */
    FAST2SMS_WEBHOOK_TOKEN: z.string().trim().min(32, 'Use at least 32 random characters').optional(),
    /** Text ids of the current legal documents citizens accept at registration. */
    TERMS_VERSION: z.string().min(1).max(32).default('1.0'),
    PRIVACY_POLICY_VERSION: z.string().min(1).max(32).default('1.0'),

    /** log = write pushes to the log; fcm = send through Firebase Cloud Messaging. */
    PUSH_DRIVER: z.enum(['log', 'fcm']).default('log'),
    FIREBASE_PROJECT_ID: z.string().optional(),
    FIREBASE_CLIENT_EMAIL: z.string().optional(),
    FIREBASE_PRIVATE_KEY: z.string().optional(),

    // Nightly finance reconciliation (cron, Asia/Kolkata); "off" disables the schedule (runs stay available on demand).
    FINANCE_RECONCILIATION_CRON: z.string().min(1).default('30 1 * * *'),
    STORAGE_DRIVER: z.enum(['local']).default('local'),
    STORAGE_LOCAL_DIR: z.string().default('./storage'),
    // Security check recorded for uploads. "basic" = the API's own checks (type from the bytes,
    // full decode and re-encode of images); allowed outside production only (CMS decision A2).
    // Unset in production: uploads are refused until a production scanner is configured.
    FILE_SCANNER: z.enum(['basic']).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.SMS_DRIVER === 'memory' && env.NODE_ENV !== 'test') {
      ctx.addIssue({
        code: 'custom',
        path: ['SMS_DRIVER'],
        message: 'The memory SMS driver is for automated tests only',
      });
    }
    if (env.NODE_ENV === 'production' && env.SMS_DRIVER === 'console') {
      ctx.addIssue({
        code: 'custom',
        path: ['SMS_DRIVER'],
        message: 'The console SMS driver logs OTPs and must not be used in production',
      });
    }
    if (env.NODE_ENV === 'production' && env.OTP_EXPOSE_IN_RESPONSE === true) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_EXPOSE_IN_RESPONSE'],
        message: 'OTP codes must never be returned in API responses in production',
      });
    }
    if (env.NODE_ENV === 'production' && env.RATE_LIMIT_ENABLED === false) {
      ctx.addIssue({
        code: 'custom',
        path: ['RATE_LIMIT_ENABLED'],
        message: 'Rate limiting cannot be disabled in production',
      });
    }
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (env.NODE_ENV === 'production' && env.FILE_SCANNER === 'basic') {
      issue(
        'FILE_SCANNER',
        'The basic file checks are not a malware scanner and are not allowed in production',
      );
    }
    if (env.TRUST_PROXY_HOPS !== undefined && env.TRUST_PROXY_CIDRS !== undefined) {
      issue('TRUST_PROXY_CIDRS', 'Set either TRUST_PROXY_HOPS or TRUST_PROXY_CIDRS, not both');
    }
    for (const entry of env.TRUST_PROXY_CIDRS ?? []) {
      if (!isAddressOrCidr(entry)) issue('TRUST_PROXY_CIDRS', `Not an IP address or CIDR range: ${entry}`);
    }
    if (env.TRUST_PROXY_CIDRS !== undefined && env.TRUST_PROXY_CIDRS.length === 0) {
      issue('TRUST_PROXY_CIDRS', 'List at least one proxy address, or use TRUST_PROXY_HOPS=0 for none');
    }
    for (const origin of env.CORS_ORIGINS) {
      if (!isOrigin(origin)) issue('CORS_ORIGINS', `Not a browser origin (scheme://host[:port]): ${origin}`);
    }
    if (env.JWT_ACCESS_SECRET === env.OTP_HASH_SECRET) {
      issue('OTP_HASH_SECRET', 'Must differ from JWT_ACCESS_SECRET');
    }

    // Production refuses unsafe or undecided settings instead of guessing.
    if (env.NODE_ENV === 'production') {
      if (env.TRUST_PROXY_HOPS === undefined && env.TRUST_PROXY_CIDRS === undefined) {
        issue(
          'TRUST_PROXY_HOPS',
          'Set TRUST_PROXY_HOPS (0 if the API is reached directly) or TRUST_PROXY_CIDRS: see docs/DEPLOYMENT-PROXY.md',
        );
      }
      if (env.SWAGGER_ENABLED === true) {
        issue(
          'SWAGGER_ENABLED',
          'Swagger UI turns off the Content-Security-Policy and is not allowed in production',
        );
      }
      for (const origin of env.CORS_ORIGINS) {
        if (origin.startsWith('http://'))
          issue('CORS_ORIGINS', `Production origins must use https: ${origin}`);
      }
      for (const key of ['JWT_ACCESS_SECRET', 'OTP_HASH_SECRET'] as const) {
        if (PLACEHOLDER_SECRET.test(env[key])) issue(key, `${key} still has the example value`);
      }
    }

    if (env.SMS_DRIVER === 'fast2sms') {
      for (const key of [
        'FAST2SMS_API_KEY',
        'FAST2SMS_SENDER_ID',
        'FAST2SMS_TEMPLATE_SIGN_IN_EN',
        'FAST2SMS_TEMPLATE_ACCOUNT_DELETION_EN',
      ] as const) {
        if (!env[key]) issue(key, `${key} is required when SMS_DRIVER=fast2sms`);
      }
      if (env.FAST2SMS_API_KEY && PLACEHOLDER_SECRET.test(env.FAST2SMS_API_KEY)) {
        issue('FAST2SMS_API_KEY', 'FAST2SMS_API_KEY still has the example value');
      }
      if (env.NODE_ENV === 'production' && !env.FAST2SMS_BASE_URL.startsWith('https://')) {
        issue('FAST2SMS_BASE_URL', 'FAST2SMS_BASE_URL must use https in production');
      }
    }

    if (env.PUSH_DRIVER === 'fcm') {
      for (const key of ['FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required when PUSH_DRIVER=fcm` });
        }
      }
    }
  })
  .transform((env) => ({
    ...env,
    // Swagger defaults to on outside production.
    SWAGGER_ENABLED: env.SWAGGER_ENABLED ?? env.NODE_ENV !== 'production',
    RATE_LIMIT_ENABLED: env.RATE_LIMIT_ENABLED ?? true,
    OTP_EXPOSE_IN_RESPONSE: env.OTP_EXPOSE_IN_RESPONSE ?? false,
    /** null: no scanner configured, so uploads are refused (503). */
    FILE_SCANNER: env.FILE_SCANNER ?? (env.NODE_ENV === 'production' ? null : 'basic'),
    /** Value for Express "trust proxy": a hop count, or the trusted proxy addresses. */
    TRUST_PROXY: env.TRUST_PROXY_CIDRS ?? env.TRUST_PROXY_HOPS ?? 0,
  }));

export type Env = z.infer<typeof envSchema>;

/** Used by ConfigModule.forRoot({ validate }). Throws a readable error listing every problem. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}
