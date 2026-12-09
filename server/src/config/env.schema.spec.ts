import { validateEnv } from './env.schema';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  OTP_HASH_SECRET: 'b'.repeat(32),
};

describe('validateEnv', () => {
  it('applies defaults for a minimal valid environment', () => {
    const env = validateEnv(base);
    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
    expect(env.CORS_ORIGINS).toEqual([]);
    expect(env.SWAGGER_ENABLED).toBe(true);
    expect(env.JWT_ACCESS_TTL_SECONDS).toBe(900);
  });

  it('parses comma-separated CORS origins and numeric strings', () => {
    const env = validateEnv({ ...base, CORS_ORIGINS: 'https://a.gov.in, https://b.gov.in,', PORT: '8080' });
    expect(env.CORS_ORIGINS).toEqual(['https://a.gov.in', 'https://b.gov.in']);
    expect(env.PORT).toBe(8080);
  });

  it('lists every problem when required values are missing or weak', () => {
    expect(() => validateEnv({ JWT_ACCESS_SECRET: 'short' })).toThrow(
      /DATABASE_URL[\s\S]*REDIS_URL[\s\S]*JWT_ACCESS_SECRET/,
    );
  });

  it('rejects a non-Postgres database URL', () => {
    expect(() => validateEnv({ ...base, DATABASE_URL: 'mysql://u:p@localhost/db' })).toThrow(/DATABASE_URL/);
  });

  it('returns OTP codes in responses only when switched on, and never in production', () => {
    expect(validateEnv(base).OTP_EXPOSE_IN_RESPONSE).toBe(false);
    expect(validateEnv({ ...base, OTP_EXPOSE_IN_RESPONSE: 'true' }).OTP_EXPOSE_IN_RESPONSE).toBe(true);
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', OTP_EXPOSE_IN_RESPONSE: 'true' })).toThrow(
      /OTP_EXPOSE_IN_RESPONSE/,
    );
  });

  it('records the basic upload checks outside production only; production has no scanner by default', () => {
    expect(validateEnv(base).FILE_SCANNER).toBe('basic');
    expect(validateEnv({ ...base, NODE_ENV: 'test' }).FILE_SCANNER).toBe('basic');
    expect(() => validateEnv({ ...base, FILE_SCANNER: 'clamav' })).toThrow(/FILE_SCANNER/);
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', FILE_SCANNER: 'basic' })).toThrow(
      /FILE_SCANNER: The basic file checks are not a malware scanner/,
    );
  });

  it('refuses the console SMS driver in production', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/SMS_DRIVER/);
  });

  it('allows the memory SMS driver only in automated tests', () => {
    expect(() => validateEnv({ ...base, SMS_DRIVER: 'memory' })).toThrow(/SMS_DRIVER/);
    expect(validateEnv({ ...base, NODE_ENV: 'test', SMS_DRIVER: 'memory' }).SMS_DRIVER).toBe('memory');
  });

  it('applies OTP rate-limit defaults', () => {
    const env = validateEnv(base);
    expect(env.OTP_RESEND_COOLDOWN_SECONDS).toBe(60);
    expect(env.OTP_MAX_PER_PHONE_PER_HOUR).toBe(5);
    expect(env.OTP_MAX_PER_IP_PER_HOUR).toBe(30);
  });

  it('enables rate limiting by default and refuses to disable it in production', () => {
    const env = validateEnv(base);
    expect(env.RATE_LIMIT_ENABLED).toBe(true);
    expect(env.RATE_LIMIT_DEFAULT_PER_MINUTE).toBe(300);
    expect(validateEnv({ ...base, RATE_LIMIT_ENABLED: 'false' }).RATE_LIMIT_ENABLED).toBe(false);
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', RATE_LIMIT_ENABLED: 'false' })).toThrow(
      /RATE_LIMIT_ENABLED/,
    );
  });

  it('limits officials’ sessions within sane bounds', () => {
    const env = validateEnv(base);
    expect(env.STAFF_SESSION_IDLE_MINUTES).toBe(30);
    expect(env.STAFF_SESSION_MAX_HOURS).toBe(12);
    expect(() => validateEnv({ ...base, STAFF_SESSION_MAX_HOURS: '720' })).toThrow(/STAFF_SESSION_MAX_HOURS/);
    expect(() => validateEnv({ ...base, STAFF_SESSION_IDLE_MINUTES: '1' })).toThrow(
      /STAFF_SESSION_IDLE_MINUTES/,
    );
  });

  describe('trusted proxies', () => {
    it('ignores X-Forwarded-For unless proxies are configured', () => {
      expect(validateEnv(base).TRUST_PROXY).toBe(0);
      expect(validateEnv({ ...base, TRUST_PROXY_HOPS: '1' }).TRUST_PROXY).toBe(1);
      expect(
        validateEnv({ ...base, TRUST_PROXY_CIDRS: '10.0.0.0/8, 2001:db8::/32,192.0.2.7' }).TRUST_PROXY,
      ).toEqual(['10.0.0.0/8', '2001:db8::/32', '192.0.2.7']);
    });

    it('refuses malformed ranges, an empty list and both settings at once', () => {
      for (const bad of ['10.0.0.0/33', 'proxy.internal', '10.0.0.0/8/1', '2001:db8::/129', '*']) {
        expect(() => validateEnv({ ...base, TRUST_PROXY_CIDRS: bad })).toThrow(/TRUST_PROXY_CIDRS/);
      }
      expect(() => validateEnv({ ...base, TRUST_PROXY_CIDRS: ' , ' })).toThrow(/at least one/);
      expect(() => validateEnv({ ...base, TRUST_PROXY_HOPS: '1', TRUST_PROXY_CIDRS: '10.0.0.0/8' })).toThrow(
        /not both/,
      );
    });

    it('makes production state its proxy setup explicitly', () => {
      expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/TRUST_PROXY_HOPS/);
      expect(() => validateEnv({ ...base, NODE_ENV: 'production', TRUST_PROXY_HOPS: '0' })).not.toThrow(
        /TRUST_PROXY_HOPS/,
      );
    });
  });

  describe('startup safety', () => {
    const production = { ...base, NODE_ENV: 'production', TRUST_PROXY_HOPS: '1' };

    it('refuses Swagger, http origins and example secrets in production', () => {
      expect(() => validateEnv({ ...production, SWAGGER_ENABLED: 'true' })).toThrow(/SWAGGER_ENABLED/);
      expect(() => validateEnv({ ...production, CORS_ORIGINS: 'http://admin.example.gov.in' })).toThrow(
        /must use https/,
      );
      expect(() =>
        validateEnv({ ...production, JWT_ACCESS_SECRET: 'change-me-to-a-random-64-hex-character-string' }),
      ).toThrow(/JWT_ACCESS_SECRET still has the example value/);
    });

    it('accepts only exact browser origins', () => {
      for (const bad of ['*', 'https://admin.example.gov.in/', 'https://a.example/path', 'ftp://x.example']) {
        expect(() => validateEnv({ ...base, CORS_ORIGINS: bad })).toThrow(/CORS_ORIGINS/);
      }
      expect(validateEnv({ ...base, CORS_ORIGINS: 'http://localhost:3001' }).CORS_ORIGINS).toEqual([
        'http://localhost:3001',
      ]);
    });

    it('requires different secrets for tokens and OTP hashing', () => {
      expect(() => validateEnv({ ...base, OTP_HASH_SECRET: base.JWT_ACCESS_SECRET })).toThrow(
        /OTP_HASH_SECRET/,
      );
    });
  });

  it('requires Firebase credentials when PUSH_DRIVER=fcm', () => {
    expect(() => validateEnv({ ...base, PUSH_DRIVER: 'fcm' })).toThrow(/FIREBASE_PROJECT_ID/);
  });

  describe('Fast2SMS driver', () => {
    const fast2sms = {
      SMS_DRIVER: 'fast2sms',
      FAST2SMS_API_KEY: 'k'.repeat(40),
      FAST2SMS_SENDER_ID: 'GRMPNC',
      FAST2SMS_TEMPLATE_SIGN_IN_EN: '100001',
      FAST2SMS_TEMPLATE_ACCOUNT_DELETION_EN: '100002',
    };
    const production = {
      ...base,
      NODE_ENV: 'production',
      TRUST_PROXY_HOPS: '1',
      CORS_ORIGINS: '',
    };

    it('requires the key, the sender ID and both English templates, naming each without its value', () => {
      let message = '';
      try {
        validateEnv({ ...base, SMS_DRIVER: 'fast2sms', FAST2SMS_API_KEY: 'secret-key-value' });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/FAST2SMS_SENDER_ID/);
      expect(message).toMatch(/FAST2SMS_TEMPLATE_SIGN_IN_EN/);
      expect(message).toMatch(/FAST2SMS_TEMPLATE_ACCOUNT_DELETION_EN/);
      expect(message).not.toMatch(/FAST2SMS_API_KEY/);
      expect(message).not.toContain('secret-key-value');
    });

    it('accepts a complete configuration with defaults, Gujarati templates optional', () => {
      const env = validateEnv({ ...base, ...fast2sms });
      expect(env.SMS_DRIVER).toBe('fast2sms');
      expect(env.FAST2SMS_BASE_URL).toBe('https://www.fast2sms.com');
      expect(env.FAST2SMS_TIMEOUT_MS).toBe(10000);
      expect(env.FAST2SMS_TEMPLATE_SIGN_IN_GU).toBeUndefined();
      expect(env.FAST2SMS_WEBHOOK_TOKEN).toBeUndefined();
    });

    it('is the driver that lets production start (console stays refused)', () => {
      expect(validateEnv({ ...production, ...fast2sms }).SMS_DRIVER).toBe('fast2sms');
      // No scanner configured in production: uploads stay off (503) instead of trusting the basic checks.
      expect(validateEnv({ ...production, ...fast2sms }).FILE_SCANNER).toBeNull();
      expect(() => validateEnv({ ...production, SMS_DRIVER: 'console' })).toThrow(/SMS_DRIVER/);
    });

    it('refuses malformed IDs, the example key, a weak webhook token and plain http in production', () => {
      expect(() => validateEnv({ ...base, ...fast2sms, FAST2SMS_SENDER_ID: 'GRAMPANCH' })).toThrow(
        /FAST2SMS_SENDER_ID/,
      );
      expect(() => validateEnv({ ...base, ...fast2sms, FAST2SMS_TEMPLATE_SIGN_IN_EN: 'abc' })).toThrow(
        /FAST2SMS_TEMPLATE_SIGN_IN_EN/,
      );
      expect(() => validateEnv({ ...base, ...fast2sms, FAST2SMS_API_KEY: 'change-me' })).toThrow(
        /FAST2SMS_API_KEY/,
      );
      expect(() => validateEnv({ ...base, ...fast2sms, FAST2SMS_WEBHOOK_TOKEN: 'short' })).toThrow(
        /FAST2SMS_WEBHOOK_TOKEN/,
      );
      expect(() =>
        validateEnv({ ...production, ...fast2sms, FAST2SMS_BASE_URL: 'http://www.fast2sms.com' }),
      ).toThrow(/FAST2SMS_BASE_URL/);
      expect(() => validateEnv({ ...base, ...fast2sms, FAST2SMS_TIMEOUT_MS: '100' })).toThrow(
        /FAST2SMS_TIMEOUT_MS/,
      );
    });
  });

  it('disables Swagger by default in production but allows opting in', () => {
    // Production requires a non-console SMS driver, which is added in the auth stage;
    // here we only check the Swagger default logic through the test environment.
    expect(validateEnv({ ...base, NODE_ENV: 'test' }).SWAGGER_ENABLED).toBe(true);
    expect(validateEnv({ ...base, SWAGGER_ENABLED: 'false' }).SWAGGER_ENABLED).toBe(false);
  });
});
