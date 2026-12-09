// Smoke check for the compiled build: loads dist/app.module.js (the whole module graph,
// including the generated Prisma client) with placeholder configuration. Nothing connects
// to a database. Catches problems unit/e2e tests cannot see because ts-jest compiles on the fly.
'use strict';

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://smoke:smoke@127.0.0.1:1/smoke',
  REDIS_URL: 'redis://127.0.0.1:1',
  JWT_ACCESS_SECRET: 'smoke'.repeat(8),
  OTP_HASH_SECRET: 'smoke-otp'.repeat(5),
});

let failed = false;
const fail = (error) => {
  failed = true;
  console.error('Smoke check FAILED:', error);
  process.exitCode = 1;
};
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);

try {
  const { AppModule } = require('../dist/app.module.js');
  if (typeof AppModule !== 'function') throw new Error('AppModule export missing');
} catch (error) {
  fail(error);
}

// Let asynchronous module evaluation (ESM dependencies) settle before reporting.
setTimeout(() => {
  if (!failed) console.log('Smoke check passed: compiled module graph loads.');
}, 500);
