// Starts PostgreSQL + Redis, applies migrations, and exposes connection settings to the tests.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startLocalServices } from '../../scripts/local-services.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export default async function globalSetup() {
  const services = await startLocalServices({ database: 'gram_panchayat_test' });
  globalThis.__LOCAL_SERVICES__ = services;

  Object.assign(process.env, {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: services.databaseUrl,
    REDIS_URL: services.redisUrl,
    JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
    OTP_HASH_SECRET: randomBytes(32).toString('hex'),
    SWAGGER_ENABLED: 'true',
    CORS_ORIGINS: 'http://localhost:3001',
    // OTP codes are read from the in-memory SMS driver; IP limits are relaxed because every test
    // request comes from 127.0.0.1 (per-number limits stay at their production defaults).
    SMS_DRIVER: 'memory',
    OTP_MAX_PER_IP_PER_HOUR: '100000',
    // Every request comes from one IP; test/rate-limit.e2e-spec.ts turns rate limiting on for itself.
    RATE_LIMIT_ENABLED: 'false',
  });

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: ROOT,
    env: process.env,
    stdio: 'pipe',
  });
}
