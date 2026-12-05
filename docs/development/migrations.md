# Database migrations and PostgreSQL verification

Last verified: 2026-12-05, PostgreSQL 16 (Debian package), throw-away cluster on loopback, three roles.

## Migration history on this branch

`0001`–`0015` come from `main`. `0016`–`0021` are added here. Identifiers are unique and strictly sequential (enforced by `apps/api/test/migration-rls.test.mjs`).

| Id | Content |
| --- | --- |
| `0016_provider_quota_ledger` | declared limits and measured usage per window |
| `0017_project_api_tokens` | hashed project tokens, RLS by tenant |
| `0018_conversations` | conversations and messages, RLS by tenant **and** project |
| `0019_mcp_servers` | per-project MCP server registry, RLS by tenant |
| `0020_runtime_tables_rls` | forces RLS on the six local-runtime tables from `0005` (see Findings) |
| `0021_quota_reservations` | one row per quota reservation: idempotent settle/release, expiry of abandoned reservations; RLS by tenant |

PR #54 (open, not merged) ships a different `0016`–`0022`. The two sets cannot both be applied; see [branch reconciliation](branch-reconciliation.md). A database that applied PR #54's migrations cannot move to this branch without a hand-written bridge, which does not exist.

## What was run against a real PostgreSQL

| Check | Command or script | Result |
| --- | --- | --- |
| All 20 migrations on an empty database, as a non-superuser owner role | `prisma migrate deploy` | applied |
| Upgrade `0019` → `0020` on an already-migrated database | `prisma migrate deploy` | applied |
| RLS as the runtime role (`NOSUPERUSER NOBYPASSRLS`), cross-tenant reads, writes, updates, deletes, project isolation, audit immutability, rollback | `pnpm acceptance:rls` | 27 checks passed |
| Quota reservation: 100 attempts from 4 OS processes against a limit of 40, release, settle, SIGKILL between reserve and settle, reclaim after the 15-minute expiry, idempotent and concurrent double release, window rollover | `pnpm acceptance:quota` | 15 checks passed |
| Full HTTP API on PostgreSQL as the runtime role: add/test/edit/rotate/disconnect providers, two-tenant isolation, permission denials, no key material in audit or metadata (upstream is a loopback mock) | `pnpm acceptance:ecosystem` | 49/49 passed |
| Backup and restore: `pg_dump -Fc`, `pg_restore` into a second database, then count tables, forced-RLS tables, policies and migration rows, and read as the runtime role | manual `pg_dump`/`pg_restore` | 1 tenant restored, 50 forced-RLS tables, 53 policies (same as source), 20 migration rows, runtime role sees 0 rows without a tenant context |

Not covered: pooled connections (PgBouncer), failover, upgrade from a database that already holds production-sized data, the HTTP layer on top of PostgreSQL and the `docker compose` stack, which was never started.

## Findings

1. **Six tenant tables had no row-level security** (`device_pairings`, `runtime_devices`, `device_project_grants`, `local_runtime_workspaces`, `runtime_jobs`, `runtime_logs`, created in `0005`). Found by listing `pg_class.relrowsecurity` on the migrated database; the unit tests had never looked at the database. Fixed in `0020`. Two lookups happen before a tenant is known (pairing code, device token); they now run in a transaction that sets `app.lookup_hash`, admitted by a SELECT-only policy that matches exactly that hash.
2. **Prisma schema drift (cosmetic, unfixed):** `prisma migrate diff` reports `updated_at` defaults on two tables, one dropped index on `provider_models (visible, enabled, availability)` and a renamed unique index on `provider_quota_limits`. None affects tenant isolation; they should be reconciled with a migration before release.
3. **Quota reservations leaked until their window ended and could be released twice** (found by the crash test). Fixed in `0021`: every reservation is a row written in the same transaction as the counters; `settle`/`release` close it with one conditional UPDATE, so repeats and 20 concurrent releases change nothing; a reservation still open after 15 minutes is reclaimed (FOR UPDATE SKIP LOCKED) the next time that connection reserves. Remaining limits: reclaim runs lazily on the next reservation of the same connection (no background sweeper), and a request that legitimately runs longer than 15 minutes is treated as abandoned, so its late settle is ignored.

## Recovery

Migrations are additive and forward-only. The rollback for `0020` is `ALTER TABLE … DISABLE ROW LEVEL SECURITY` on the six tables and `DROP POLICY` for each policy named in the file; do this only to recover from an outage, since it removes tenant isolation on those tables. For any other migration, restore from a backup taken before the upgrade (see [release and update](../deployment/release-and-update.md)).

## Reproduce

```bash
# as a PostgreSQL superuser, on a throw-away server
CREATE ROLE owner_r LOGIN PASSWORD '…' CREATEDB;   CREATE ROLE runtime_r LOGIN PASSWORD '…' NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE x_acceptance OWNER owner_r;
DATABASE_URL=postgresql://owner_r:…@127.0.0.1:5432/x_acceptance pnpm prisma:migrate:deploy
# grant the runtime role DML (USAGE on schema; SELECT, INSERT, UPDATE, DELETE on tables; USAGE on sequences)
ACCEPTANCE_ADMIN_URL=… ACCEPTANCE_APP_URL=… pnpm acceptance:rls && pnpm acceptance:quota
```

The scripts refuse any database that is not loopback, not named `*_acceptance`, or already holds tenants.
