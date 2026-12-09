// Local development only: `npm run dev:make-admin -- <mobile number | username>` (see make-admin-options.ts).
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { type INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { config as loadDotenv } from 'dotenv';
import { AppException } from '../common/errors/app.exception';
import { scrub } from '../common/errors/safe-error';
import { validateEnv } from '../config/env.schema';
import { BootstrapAdminService } from '../modules/access/bootstrap-admin.service';
import { PromoteSuperAdminService } from '../modules/access/promote-super-admin.service';
import {
  bootstrapRefusal,
  isConfirmed,
  parseIdentifier,
  parseMakeAdminArgs,
  USAGE,
} from './make-admin-options';
import { MakeAdminModule } from './make-admin.module';

const CHANNEL = 'dev:make-admin';
const cliMeta = () => ({ channel: CHANNEL, requestId: `cli-${randomUUID()}`, userAgent: CHANNEL });

/** Asks once and returns the first line typed (or piped), or null when the input ends first. */
function ask(question: string): Promise<string | null> {
  return new Promise((resolve) => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: process.stdin.isTTY,
    });
    let answered = false;
    rl.once('line', (line) => {
      answered = true;
      rl.close();
      resolve(line);
    });
    rl.once('close', () => {
      if (!answered) resolve(null);
    });
    process.stdout.write(question);
  });
}

/** No SUPER_ADMIN yet: the first-administrator bootstrap, unchanged (BootstrapAdminService). */
async function bootstrap(app: INestApplicationContext, phoneInput: string): Promise<number> {
  const result = await app.get(BootstrapAdminService).bootstrapSuperAdmin(phoneInput, cliMeta());
  console.log(
    result.outcome === 'created'
      ? `✔ ${result.maskedPhone} is now SUPER_ADMIN (national scope). Sign in at http://localhost:3001.`
      : `✔ ${result.maskedPhone} already is SUPER_ADMIN; nothing changed.`,
  );
  return 0;
}

/** A SUPER_ADMIN exists: promote an existing account after showing it and an explicit "yes". */
async function promote(app: INestApplicationContext, rawIdentifier: string): Promise<number> {
  const service = app.get(PromoteSuperAdminService);
  const target = await service.find(parseIdentifier(rawIdentifier));
  console.log('Account found:');
  console.log(`  mobile number  ${target.maskedPhone}`);
  console.log(`  username       ${target.username ?? '(none)'}`);
  console.log(
    `  active roles   ${target.activeRoles.length ? target.activeRoles.join(', ') : '(none: citizen)'}`,
  );
  if (target.alreadySuperAdmin) {
    console.log(`✔ ${target.maskedPhone} already is SUPER_ADMIN; nothing changed.`);
    return 0;
  }

  console.log('A SUPER_ADMIN already exists, so this adds another one.');
  console.log(
    'This adds SUPER_ADMIN at national scope (every permission, everywhere). Existing roles are kept.',
  );
  if (!isConfirmed(await ask('Type "yes" to promote this account: '))) {
    console.log('Cancelled. Nothing was changed.');
    return 1;
  }
  const result = await service.promote(target, cliMeta());
  console.log(
    result.outcome === 'created'
      ? `✔ ${result.maskedPhone} is now SUPER_ADMIN (national scope). Sign in at http://localhost:3001.`
      : `✔ ${result.maskedPhone} already is SUPER_ADMIN; nothing changed.`,
  );
  return 0;
}

async function main(): Promise<number> {
  const args = parseMakeAdminArgs(process.argv.slice(2));
  if (args.kind === 'help') {
    console.log(USAGE);
    return 0;
  }
  if (args.kind === 'error') {
    console.error(`${args.message}\n\n${USAGE}`);
    return 2;
  }

  // Same source of configuration as the API: real environment variables first, then server/.env
  // (not read under NODE_ENV=test, like AppConfigModule).
  if (process.env.NODE_ENV !== 'test') loadDotenv({ path: '.env', quiet: true });
  // Checked first, before validation and before anything connects to the database.
  const refusal = bootstrapRefusal(process.env);
  if (refusal) {
    console.error(`Refused: ${refusal}.`);
    return 1;
  }
  try {
    validateEnv(process.env);
  } catch (error) {
    console.error(
      `Configuration is not valid: ${scrub(error instanceof Error ? error.message : String(error))}`,
    );
    return 1;
  }

  const app = await NestFactory.createApplicationContext(MakeAdminModule, { logger: ['error', 'warn'] });
  try {
    if (await app.get(PromoteSuperAdminService).superAdminExists())
      return await promote(app, args.identifier);
    if (parseIdentifier(args.identifier).kind === 'username') {
      throw AppException.badRequest(
        'No SUPER_ADMIN exists yet: the first administrator is set up by mobile number. Nothing was changed.',
      );
    }
    return await bootstrap(app, args.identifier);
  } catch (error) {
    console.error(
      error instanceof AppException
        ? `Refused: ${error.message}`
        : `Failed: ${scrub(error instanceof Error ? error.message : String(error))}`,
    );
    return 1;
  } finally {
    await app.close();
  }
}

void main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`Failed: ${scrub(error instanceof Error ? error.message : String(error))}`);
    process.exit(1);
  },
);
