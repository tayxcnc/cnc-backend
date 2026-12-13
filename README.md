# CNC API

[![CI](https://github.com/tayxcnc/cnc-backend/actions/workflows/ci.yml/badge.svg)](https://github.com/tayxcnc/cnc-backend/actions/workflows/ci.yml)

The API for **CNC (Chef Noro Culinary)**, the restaurant, lounge and bar at 7A
Hospital Place, Jos. It serves CNC's website and customer app ("My Account")
and the CNC staff app, both in [`cnc-frontend`](https://github.com/tayxcnc/cnc-frontend).

It is CNC's alone: it shares no database, login system or environment with
TAY. It reads no `TAY_*` variable and refuses to boot if one is present. TAY's
API is [`tayxcnc-backend`](https://github.com/tayxcnc/tayxcnc-backend).

## Contents

- [Tech stack](#tech-stack)
- [Features](#features)
- [Setup](#setup)
- [Scripts](#scripts)
- [Project structure](#project-structure)
- [API rules every client meets](#api-rules-every-client-meets)
- [Tests and checks](#tests-and-checks)
- [Deployment](#deployment)
- [Contributing](#contributing)
- [Where the rules are](#where-the-rules-are)

## Tech stack

| | |
|---|---|
| Runtime | Node.js 22.x (`engines` in `package.json`) |
| Framework | NestJS 11 |
| Database | PostgreSQL 16 through Prisma 7.10.1 (pinned exactly) and the `pg` driver adapter |
| Auth | Staff: email and password (argon2id). Customers: one-time codes by email. JWT access tokens, refresh tokens in httpOnly cookies |
| Payments | Paystack, behind the `PaystackClient` interface |
| Email and push | Resend through an outbound queue; Web Push |
| Files | Google Cloud Storage, images resized with `sharp` |
| Hosting | Google Cloud Run, `europe-west1` |
| Package manager | npm; `package-lock.json` is committed |
| Secret scanning | `gitleaks`, used by the pre-commit hook |

## Features

- **Staff operations:** point of sale (bills, lines, payments, settlement, corrections), kitchen dockets and the kitchen day, reception (bookings, table sessions, the floor), stock and stock requests, purchasing and vendors, waste, approvals, tasks, assets and repairs, attendance by QR scan, the cash count, nine reports, the overview and the staff notification bell.
- **Customers:** the public menu, venues, availability and opening hours; table bookings; online ordering for pickup or delivery with Paystack checkout; the customer account, orders, in-app notifications and push; enquiries.
- **Controls:** optimistic concurrency on every shared record, idempotency keys on money and booking writes, approval limits and an append-only money ledger, a full audit log, stored rate limits, and data retention with account deletion.

## Setup

1. Install dependencies:

   ```bash
   npm ci
   ```

2. Enable the repository's hooks, once per clone:

   ```bash
   git config core.hooksPath .githooks
   ```

   `.git/hooks/` does not travel with a clone, so the hooks are tracked in
   `.githooks/`: a `gitleaks` pre-commit hook and a pre-push hook that refuses
   `main` and `develop`.

3. Create the local role and databases. Homebrew's Postgres superuser is your
   Mac user, so run these as yourself. Generate the password with
   `openssl rand -hex 24` (hex needs no escaping inside a connection string):

   ```bash
   psql -d postgres -c "CREATE ROLE cnc_app LOGIN CREATEDB PASSWORD 'the-generated-password';"
   createdb -O cnc_app cnc_db
   createdb -O cnc_app cnc_test
   ```

   `CREATEDB` is for `prisma migrate dev`'s shadow database, and only local.
   `cnc_db` is your working copy; `cnc_test` takes the rows e2e runs leave
   behind.

4. Copy `.env.example` to `.env` and fill it in an editor. Each variable is
   explained in `.env.example`. Generate `CNC_JWT_SECRET` with
   `openssl rand -hex 32`. Never commit `.env`, and never print it.

5. Generate the Prisma client (it is gitignored, at `generated/cnc-client`)
   and apply the migrations to your local database:

   ```bash
   npx prisma generate
   npm run db:migrate
   ```

   `npm run db:migrate` is `prisma migrate dev`: local only. Staging is
   migrated by hand with `migrate deploy`; see *Data and migrations* in the
   conventions.

6. Seed the reference data and the menu, then the first Owner:

   ```bash
   npm run db:seed
   npm run db:seed:owner
   ```

   `db:seed` writes the settings row, CNC's business details, the two rooms
   and their 23 tables, the 12 customer and 25 staff menu categories, the
   166 menu items and one Bar stock item for each of the 87 Bar items. The
   opening hours come from the migration. It is also Prisma's `seed` key,
   so `npx prisma db seed` runs it.

   `db:seed:owner` creates the first Owner from `CNC_SEED_OWNER_EMAIL` and
   `CNC_SEED_OWNER_PASSWORD` (and the optional `CNC_SEED_OWNER_NAME`). The
   password is temporary: the app asks for a new one at first sign-in. It is
   deliberately not Prisma's `seed` key, so `migrate reset` never creates a
   credential.

   Both are safe to run again: they insert only what is missing and never
   change a row, so a price the Owner changed in the app stays changed, and
   the Owner seed does nothing once any Owner exists. Both refuse any
   database but a local one unless their own flag
   (`CNC_SEED_DATA_ALLOW_REMOTE`, `CNC_SEED_OWNER_ALLOW_REMOTE`) is `true`
   for the run.

   The menu data is copied from `cnc-frontend` (`lib/order/menu.ts`,
   `staff/lib/menu.json`, `docs/staff-id-map.json`) into `prisma/seed-data/`.
   Change the menu in the staff app, not there.

7. Start the API:

   ```bash
   npm run start
   ```

## Health

- Liveness: `GET http://localhost:3000/api/v1/health`
- Readiness, with a database probe: `GET http://localhost:3000/api/v1/health/ready`,
  which answers 200 with `status: "ready"`, `database: "ok"` and
  `service: "cnc"`.

## Tests and checks

```bash
npm test                              # unit tests
npm run test:e2e -- --maxWorkers=2    # e2e, against the database CNC_DB_URL names
npm run lint
npm run check:env-names               # every env read is CNC_*, PORT or NODE_ENV
npm run build
```

Run e2e against `cnc_test`, not your working copy: point `CNC_DB_URL` at
`cnc_test` for the run and apply the migrations to it with
`npx prisma migrate deploy` first. CI runs the same suites against a
throwaway `postgres:16` container.

Outside production, the app writes `openapi-cnc.json` when it boots;
`npm run mock` serves a Prism mock of it on port 4014.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run start` | Starts the API in watch mode |
| `npm run build` / `npm run start:prod` | Compiles to `dist/` / runs the compiled API |
| `npm test` | Jest unit tests |
| `npm run test:e2e` | End-to-end tests against the database in `CNC_DB_URL` |
| `npm run lint` / `npm run lint:ci` | ESLint, with and without `--fix` |
| `npm run check:env-names` | Fails on any environment read that is not `CNC_*`, `PORT` or `NODE_ENV` |
| `npm run mock` | A Prism mock of `openapi-cnc.json` on port 4014 |
| `npm run load:till` | The till and booking load test. Read `docs/load-testing.md` first |
| `npm run db:generate` | Generates the Prisma client into `generated/cnc-client` |
| `npm run db:migrate` | `prisma migrate dev`, local only |
| `npm run db:seed` / `npm run db:seed:owner` | Reference data and menu / the first Owner |
| `npm run db:studio` | Prisma Studio |
| `npm run db:backup:menu` / `npm run db:restore:menu` | Export and restore the menu |
| `npm run db:clean:cnc` | Clears test data from a local database |
| `npm run media:backfill-thumbs` | Creates menu photo thumbnails for older photos |

## Project structure

```
src/
  main.ts, bootstrap.ts, app.module.ts   startup, CORS, security headers, module wiring
  config/            CncConfigService: the only reader of the environment, and the boot rules
  common/            money, Lagos dates, errors, pagination, field checks, rate-limit store
  prisma/            CncPrismaService, sequences, claimVersion
  idempotency/       Idempotency-Key storage and replay
  auth/  staff/  customers/  shell/      sign-in, staff accounts, customer accounts, /staff/me
  orders/  kitchen/  reception/  menu/  ordering/   the floor, the till and the menu
  payments/  online-orders/  cash/  money-control/  approvals/   money
  stock/  purchasing/  waste/  tasks/  assets/  attendance/      back office
  reports/  overview/  notifications/  audit/                     reads for managers
  mail/  push/  customer-notifications/  enquiries/              messages
  images/  storage/  settings/  health/  internal/               platform and scheduler sweeps
prisma/
  schema.prisma      the schema
  migrations/        applied by prisma migrate deploy
  seed.ts, seed-owner.ts, seed-data/     the seeds and the data they load
test/                end-to-end specs (*.e2e-spec.ts) and their helpers
scripts/             env-name check, load test, menu backup, thumbnail backfill
docs/                conventions.md, load-testing.md, demo-tests-map.md
```

`CLAUDE.md` describes every folder in detail.

## API rules every client meets

| Rule | What it means |
| --- | --- |
| Prefix | Every route starts with `/api/v1/` |
| Money | Integer kobo (`*Kobo`); rates in basis points (`*Bps`) |
| Dates | Business days in `Africa/Lagos` |
| Concurrency | Shared records carry a `version`. A stale write gets `409` and "This record changed. Refresh and try again." |
| Idempotency | Order create, part payment, settle, online balance, web checkout and booking create need an `Idempotency-Key` header (a UUID). A retry gets the first answer back |
| Errors | One fixed sentence per failure, so the frontends can show it as it stands |
| Pagination | `{ data, page, pageSize, total }` |
| Contract | The Swagger document generated at boot (`openapi-cnc.json`) |

## Deployment

| | |
| --- | --- |
| Service | Cloud Run `tayxcnc-cnc-staging`, project `tayxcnc-staging`, `europe-west1` |
| Database | CNC's database on Cloud SQL `tayxcnc-staging-pg` |
| Media | Cloud Storage `tayxcnc-cnc-staging-media` |
| Secrets | Secret Manager, mounted by the workflow |
| CI credentials | Workload Identity Federation; no service-account keys |

Despite the names, that service is **production**: it runs with
`CNC_ENV=production` and takes live Paystack payments.

- A push to `main` runs **Deploy to staging** (`.github/workflows/deploy-staging.yml`), which deploys the live service. `develop` runs CI only.
- The deploy runs no migrations. The owner applies new migrations to the live database with `prisma migrate deploy`, after a backup, **before** the release that needs them is merged.
- `deploy-production.yml` targets an unused project. Do not push `v*` tags.
- Release the backend first and wait for its deploy to succeed, then the frontends.
- A revision that fails with "failed to listen on PORT=8080" was refused by the boot check. The reason is in its error log, after "CNC service refusing to boot".

## Contributing

1. Branch from `develop`. Read the section of `docs/conventions.md` for the area you are changing.
2. Make the change with its tests. Edit files with an editor, never `sed`, `awk` or `perl -i`, and check `git diff --numstat` for line-ending changes.
3. Run the checks in [Tests and checks](#tests-and-checks).
4. Review the diff against the Swagger contract: every field name, type and status code.
5. Open a pull request into `develop` with a short, plain description: what changed, why, how it was checked. Feature pull requests are squash-merged.
6. A release is a pull request from `develop` into `main`, merged with a merge commit, never a squash.

Rules:

- Commit with this repository's own identity, set in the clone, never globally.
- No AI attribution: no `Co-authored-by` trailers or tool names in commits or pull requests, and no `.claude/`, `.agents/` or `.windsurf/` folders.
- The hooks block secrets and direct pushes to `main` and `develop`. Never bypass them with `--no-verify`.
- Never commit `.env`, never print it, and never hand-edit `package-lock.json`.

## Where the rules are

- [`docs/conventions.md`](docs/conventions.md): canonical, every rule with
  its reason.
- [`CLAUDE.md`](CLAUDE.md): standing instructions, a topic index into the
  conventions and a description of every folder.
- `.env.example`: every environment variable, explained.

## Licence

Private and proprietary. All rights reserved.
