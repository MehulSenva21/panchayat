// Throw-away PostgreSQL and Redis servers from npm packages (no Docker or system install needed).
//
// * startLocalServices(): PostgreSQL (embedded-postgres, a temporary data directory in the system
//   temp folder that stop() deletes) + Redis. For the AUTOMATED TESTS only (server e2e global setup,
//   web/scripts/e2e-local.mjs): every run starts from an empty database. Never used by npm run dev:all.
// * startLocalRedis(): Redis only (redis-memory-server, in memory). Used by npm run dev:all for local
//   development, next to the persistent PostgreSQL 15 (Homebrew, 127.0.0.1:5433; see README.md).
//
// Command line:
//   node scripts/local-services.mjs --redis-only   # npm run services:redis — Redis on 6379 (dev:all)
//   node scripts/local-services.mjs                # npm run services:local — temporary PostgreSQL +
//                                                  # Redis; data is discarded on exit
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { RedisMemoryServer } from 'redis-memory-server';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

/**
 * Redis in memory (nothing is written to disk; contents are gone when it stops).
 * @param {{ port?: number }} [options]
 * @returns {Promise<{ redisUrl: string, stop: () => Promise<void> }>}
 */
export async function startLocalRedis(options = {}) {
  const redis = await RedisMemoryServer.create({
    instance: options.port ? { port: options.port } : undefined,
    binary: { downloadDir: join(ROOT, 'node_modules', '.cache', 'redis-memory-server') },
  });
  const redisHost = await redis.getHost();
  const redisPort = await redis.getPort();
  return { redisUrl: `redis://${redisHost}:${redisPort}`, stop: () => redis.stop().then(() => undefined) };
}

/**
 * Temporary PostgreSQL + Redis for the automated tests (data deleted on stop).
 * @param {{ database?: string, quiet?: boolean, pgPort?: number, redisPort?: number }} [options]
 * @returns {Promise<{ databaseUrl: string, redisUrl: string, stop: () => Promise<void> }>}
 */
export async function startLocalServices(options = {}) {
  const database = options.database ?? 'gram_panchayat';
  const quiet = options.quiet ?? true;
  const pgPort = options.pgPort ?? (await freePort());
  const user = 'postgres';
  const password = 'postgres';
  const dataDir = await mkdtemp(join(tmpdir(), 'gp-pg-'));

  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    port: pgPort,
    user,
    password,
    persistent: false,
    // Gujarati text, search and collation need a UTF-8 database (the app refuses to start otherwise).
    initdbFlags: ['--encoding=UTF8', '--locale=C.UTF-8'],
    onLog: quiet ? () => {} : (message) => process.stdout.write(`[postgres] ${message}`),
    onError: (error) => process.stderr.write(`[postgres] ${String(error)}\n`),
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase(database);

  const redis = await startLocalRedis({ port: options.redisPort });

  return {
    databaseUrl: `postgresql://${user}:${password}@127.0.0.1:${pgPort}/${database}`,
    redisUrl: redis.redisUrl,
    stop: async () => {
      await redis.stop();
      await pg.stop();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

// CLI mode.
const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli && process.argv.includes('--redis-only')) {
  const redis = await startLocalRedis({ port: Number(process.env.LOCAL_REDIS_PORT ?? 6379) });
  // dev-all.mjs waits for this line.
  console.log(
    `Redis running at ${redis.redisUrl} (in memory: contents are discarded on exit). Ctrl+C to stop.`,
  );
  const shutdown = async () => {
    await redis.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} else if (isCli) {
  const services = await startLocalServices({
    quiet: true,
    pgPort: Number(process.env.LOCAL_PG_PORT ?? 5432),
    redisPort: Number(process.env.LOCAL_REDIS_PORT ?? 6379),
  });
  console.log('Local services running (data is discarded on exit):');
  console.log(`  DATABASE_URL=${services.databaseUrl}`);
  console.log(`  REDIS_URL=${services.redisUrl}`);
  console.log(
    'Run `npx prisma migrate deploy` in another terminal, then `npm run start:dev`. Ctrl+C to stop.',
  );
  const shutdown = async () => {
    await services.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
