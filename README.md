# Digital Gram Panchayat: local development

| Folder    | What                                                                        |
| --------- | --------------------------------------------------------------------------- |
| `server/` | NestJS API ([server/README.md](server/README.md))                           |
| `web/`    | npm workspace: `apps/admin` (Admin website), `apps/public` (Public website) |

## First-time setup

```bash
cd server && npm install && cp .env.example .env   # then set JWT_ACCESS_SECRET and OTP_HASH_SECRET
cd ../web && npm install
```

### PostgreSQL 15 (persistent, Homebrew, port 5433)

Development data lives in a normal PostgreSQL 15 server installed with Homebrew, so accounts, roles, places
and everything else survive restarts. `npm run dev:all` starts it (`brew services start postgresql@15`) and
Ctrl+C / `npm run dev:stop` stop it (`brew services stop postgresql@15`); nothing ever resets it or touches
its data.

> **PostgreSQL is a machine-level service.** Stopping it with `dev:stop` or Ctrl+C stops it for every
> program on this computer (other projects, `psql`, database GUIs connected to port 5433), and it no
> longer starts at login. Start it again with `npm run dev:all` or `brew services start postgresql@15`.

```bash
brew install postgresql@15
# Port 5433: in /opt/homebrew/var/postgresql@15/postgresql.conf set   port = 5433
brew services start postgresql@15        # needed once for the setup below (dev:all does it afterwards)
/opt/homebrew/opt/postgresql@15/bin/pg_isready -h 127.0.0.1 -p 5433
```

Once, create the application's own role (not a superuser; you type its password at the prompt) and its
database:

```bash
/opt/homebrew/opt/postgresql@15/bin/createuser -h 127.0.0.1 -p 5433 --pwprompt gram_panchayat
/opt/homebrew/opt/postgresql@15/bin/createdb -h 127.0.0.1 -p 5433 \
  --owner=gram_panchayat --encoding=UTF8 --template=template0 gram_panchayat
```

Then edit `server/.env` yourself (never commit it):

```env
DATABASE_URL=postgresql://gram_panchayat:<password>@127.0.0.1:5433/gram_panchayat
REDIS_URL=redis://127.0.0.1:6379
PORT=3000
```

A password containing `@`, `:`, `/`, `?` or `#` must be percent-encoded in the URL. The API, the migrations,
Prisma CLI and `npm run dev:make-admin` all read this one `DATABASE_URL`. The websites need no `.env` in
development: they talk only to the API (`http://localhost:3000/api/v1`) and use a random session secret per
start.

Stopping or restarting PostgreSQL (`dev:stop`, Ctrl+C, `brew services stop|restart postgresql@15`) never
deletes data.

## Start everything: `npm run dev:all`

From this folder (`pc/`):

```bash
npm run dev:all
```

It runs the existing scripts in order and waits for each step:

0. PostgreSQL: runs `brew services start postgresql@15` (skipped when it already runs; a PostgreSQL on port
   5433 that Homebrew did not start is used as it is), then waits up to 60 s until the database in
   `server/.env` `DATABASE_URL` (must point to `127.0.0.1:5433`) accepts that role and password and is
   UTF8. Otherwise it stops with the reason and stops PostgreSQL again. **There is no fallback to a temporary
   database.** Homebrew must be installed.
1. Redis (127.0.0.1:6379, in memory): `server` `npm run services:redis`
2. migrations: `server` `npm run prisma:migrate:deploy` (`prisma migrate deploy`: applies pending migrations,
   never resets)
3. API: `server` `npm run start:dev`, ready when `/api/v1/health/ready` answers
4. Admin and Public websites: `web` `npm run dev:admin` and `npm run dev:public`

| Service    | Where                                  | Data                                     |
| ---------- | -------------------------------------- | ---------------------------------------- |
| API        | http://localhost:3000/api/v1           |                                          |
| Admin      | http://localhost:3001                  |                                          |
| Public     | http://localhost:3002                  |                                          |
| PostgreSQL | 127.0.0.1:5433, database from `.env`   | persistent (Homebrew); service started and stopped, data kept |
| Redis      | 127.0.0.1:6379                         | in memory, discarded on stop             |

- Every log line is labelled `[postgres]` (Homebrew's output), `[redis]`, `[migrate]`, `[api]`, `[admin]` or `[public]`; passwords in
  connection strings are shown as `***`. Of the database only host, port and name are printed.
- **Ctrl+C** stops the websites, then the API, then Redis, then PostgreSQL (`brew services stop
  postgresql@15`, then waits until port 5433 has closed). PostgreSQL's stop is attempted even if an earlier
  step failed. A second Ctrl+C (more than a second after the first) kills everything dev:all started at once
  and does not wait for PostgreSQL: run `npm run dev:stop` afterwards to make sure it is stopped.
- **`npm run dev:stop`** (from `pc/`, in any terminal) does the same from outside: it asks the running
  `dev:all` to stop in that order and reports each service as it stops. If `dev:all` itself is gone or stuck,
  it stops the services it had started directly, gracefully first and forcibly only after a grace period
  (10 s per website and the API, 20 s for Redis). **Finally, always** (even when a service could not be
  stopped, or nothing was recorded) it runs `brew services stop postgresql@15` and confirms port 5433 has
  closed; it exits with code 1 if anything is still running.
  - It only touches processes that `dev:all` recorded in `pc/.dev/dev-all.json`, each checked by process id
    *and* start time, so other Node.js, Redis or Next.js processes are never signalled. Anything else on the
    ports is reported and left running. PostgreSQL is only ever stopped through `brew services`; one that
    Homebrew did not start is reported and left running.
  - Safe to run repeatedly and when nothing is running; a second `dev:stop` started meanwhile waits for the
    first.
- If a step fails or any service exits on its own, its last log lines are shown, everything else dev:all
  started is stopped (PostgreSQL included) and the command exits with code 1.
- Before starting, it checks that the ports 3000–3002 and 6379 are free (and names the process holding a busy
  one), that the dependencies are installed, and that `server/.env` points to the persistent PostgreSQL and
  the local Redis. It refuses to run against any other database.
- macOS and Linux only.

Notes:

- **Redis is temporary on purpose**: it holds only short-lived data (sign-in codes, rate-limit counters,
  refresh locks, the permission cache and queued background jobs). Accounts and sign-in sessions are in
  PostgreSQL, so you stay signed in across restarts; a sign-in code requested before a restart must be
  requested again.
- **Sign-in codes** appear in the `[api]` log: the development `console` SMS driver prints them instead of
  sending an SMS.
- **Admin sign-in needs a staff account.** Once (the database is kept), with `dev:all` running:
  1. sign in once on the Public website (http://localhost:3002) with your number: this creates the account;
  2. in another terminal, from `pc/`: `npm run dev:make-admin -- <your mobile number>`. It makes that account
     the first SUPER_ADMIN, in the same database as the API (it reads the same `server/.env`);
  3. sign in on the Admin website (http://localhost:3001). Other roles (PANCHAYAT_ADMIN, TALATI …) are then
     assigned there.

  `dev:make-admin` only works locally: it refuses `NODE_ENV=production`, any database or Redis that is not on
  this computer, and any system that already has a SUPER_ADMIN (see [server/README.md](server/README.md)).
- Open the websites at `localhost`, not `127.0.0.1`: each site checks its exact origin.
- **Automated tests never use this database**: `server` `npm run test:e2e` / `verify` and `web` `npm run e2e`
  start their own throw-away PostgreSQL 17 + Redis (`server/scripts/local-services.mjs`, in the system temp
  folder) and delete it afterwards.

### Troubleshooting

| Message / symptom | What to do |
| --- | --- |
| `PostgreSQL did not accept connections within 60 s of brew services start postgresql@15` | Check `brew services list`, `pg_isready -h 127.0.0.1 -p 5433` and the log `/opt/homebrew/var/log/postgresql@15.log` (for example a wrong `port` in `postgresql.conf`, or a stale `postmaster.pid`). |
| `brew services start postgresql@15 failed` / `Homebrew (brew) is not installed` | Install Homebrew / `postgresql@15`; run the brew command yourself to see the full error. |
| Another project lost its database | `npm run dev:stop` / Ctrl+C stopped the shared PostgreSQL: `brew services start postgresql@15`. |
| `DATABASE_URL must point to the persistent PostgreSQL at 127.0.0.1:5433` | Fix `server/.env` (see above). |
| `Database "…" does not exist` | Run the `createdb` command above. |
| `refused the role and password … (authentication failed)` | The password in `DATABASE_URL` does not match the role: `psql -h 127.0.0.1 -p 5433 -d postgres -c '\password gram_panchayat'` (as your macOS user) and update `.env`. |
| `port 6379 (redis) is already in use` | Another Redis runs; stop it, or `npm run dev:stop` for a leftover dev:all. |
| Accounts gone after restart | Should not happen any more: check the start line shows `127.0.0.1:5433` and `(persistent)`. |

## Run services separately

Each in its own terminal, in this order (the websites need the API):

```bash
brew services start postgresql@15           # 1. persistent PostgreSQL on 5433 (stop: brew services stop postgresql@15)
cd server && npm run services:redis          #    and Redis (in memory); keep running
cd server && npm run prisma:migrate:deploy   # 2. once services are up
cd server && npm run start:dev               # 3. API on :3000
cd web && npm run dev:admin                  # 4. Admin on :3001
cd web && npm run dev:public                 # 5. Public on :3002
```

Steps 3–5 can also be run from `pc/` as `npm run dev:api`, `npm run dev:admin` and `npm run dev:public`.
Only one website is needed? Run just its line: the other one is independent.
