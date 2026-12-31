---
title: Database
summary: Embedded PGlite vs Docker Postgres vs hosted
---

Proprio uses PostgreSQL via Drizzle ORM. There are three ways to run the database.

## 1. Embedded PostgreSQL (Default)

Zero config. If you don't set `DATABASE_URL`, the server starts an embedded PostgreSQL instance automatically.

```sh
pnpm dev
```

On first start, the server:

1. Creates `~/.proprio/instances/default/db/` for storage
2. Ensures the `proprio` database exists
3. Runs migrations automatically
4. Starts serving requests

Data persists across restarts. To reset: `rm -rf ~/.proprio/instances/default/db`.

The Docker quickstart also uses embedded PostgreSQL by default.

## 2. Local PostgreSQL (Docker)

Use the [local PostgreSQL instructions](https://github.com/groktopus/proprio/blob/main/doc/DATABASE.md#2-local-postgresql-docker).
They set the required password, start only the database service with a
loopback-only port, and run the Proprio migration command against that database.

## 3. Hosted PostgreSQL (Supabase)

Use the [hosted PostgreSQL reference](https://github.com/groktopus/proprio/blob/main/doc/DATABASE.md#3-hosted-postgresql)
for separate runtime and migration roles. For Supabase:

1. Create a [Supabase project](https://database.new). In the dashboard, open
   **Connect** and copy the **Direct connection** host. It uses IPv6 by default.
   Use IPv6-capable hosting or add the provider's dedicated IPv4 option for a
   direct connection from an IPv4-only network.
   [Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres)
2. Obtain the database CA certificate and enable SSL enforcement in your database
   settings. Set `NODE_EXTRA_CA_CERTS` to the CA file before starting Node.
   [Supabase database SSL instructions](https://supabase.com/docs/guides/platform/ssl-enforcement)
3. Use the verified provisioning connection from the reference to create a separate
   database named `proprio` within the project. Connect to `proprio` before applying
   the reference scripts or running migrations. Keep the provider's default
   `postgres` database and its grants intact. Supabase platform roles rely on
   that database's existing privileges. The separate database does not isolate
   login roles at the instance level. Review the
   [effective access checks](https://github.com/groktopus/proprio/blob/main/doc/DATABASE.md#database-access-outside-the-reference-database)
   before using a shared instance.
   [Additional Supabase databases](https://supabase.com/kb/troubleshooting/manually-created-databases-are-not-visible-in-the-supabase-dashboard-4415aa)
   [Supabase database privilege guidance](https://supabase.com/kb/troubleshooting/custom-role-inherits-privileges-that-were-not-explicitly-granted-ddaa1c)
4. Confirm that provider-managed backups are active and rehearse recovery. After
   that, disable scheduled Proprio backups for this restricted runtime role.

```sh
export NODE_EXTRA_CA_CERTS=/etc/proprio/postgres/provider-ca.pem
export PROPRIO_DB_BACKUP_ENABLED=false
export DATABASE_URL='postgresql://proprio_runtime:<runtime-secret>@db.<project-ref>.supabase.co:5432/proprio?sslmode=verify-full'
export DATABASE_MIGRATION_URL='postgresql://proprio_migrate:<migration-secret>@db.<project-ref>.supabase.co:5432/proprio?sslmode=verify-full'
DATABASE_URL="$DATABASE_MIGRATION_URL" pnpm db:migrate
```

The separate database is reachable through the direct PostgreSQL endpoint. The
Supabase Dashboard and integrated APIs target the managed default database.
For a volume-free deployment, set `PROPRIO_DATABASE_LISTEN_URL` to the same
direct runtime URL. Verify the provider role grants, backup and restore plan,
and deployment health before switching a hosted instance. The reference was
qualified with a direct PostgreSQL fixture. Supabase's session and transaction
poolers require separate deployment verification.

## Connection Pool Settings

The server opens one postgres.js pool for its own queries (and a second one when `DATABASE_MIGRATION_URL` points at a different connection). Every setting is optional:

| Variable | Default | Effect |
|----------|---------|--------|
| `DATABASE_POOL_MAX` | `10` (driver) | Maximum pooled connections. |
| `DATABASE_IDLE_TIMEOUT_SECONDS` | `60` | Close a pooled connection after this much idle time. `0` keeps idle connections open forever (the driver default). |
| `DATABASE_CONNECT_TIMEOUT_SECONDS` | `30` (driver) | Give up on a connection attempt after this long. |
| `DATABASE_MAX_LIFETIME_SECONDS` | 30–60 min, randomized (driver) | Recycle a pooled connection once it is this old. |
| `DATABASE_APPLICATION_NAME` | `proprio:<boot id>` (server main pool) | Value of `application_name` in `pg_stat_activity`. The boot id tells the sessions of each server process apart after a restart. Find Proprio's backends with `SELECT * FROM pg_stat_activity WHERE application_name LIKE 'proprio%';` |
| `DATABASE_DEDICATED_CONNECTION_MAX` | `24` | Dedicated lock connections in use at once per process before new callers wait. Nested callers do not wait. |
| `DATABASE_DEDICATED_CONNECTION_WAIT_MS` | `30000` | After this wait, a queued caller gets a dedicated connection over the limit. |
| `DATABASE_PREPARED_STATEMENTS` | Unset | `true` opts parameterized ORM queries into preparation. `false` disables preparation. Use `false` when the pooler does not support named statements. Unset preserves existing behavior. |

The server ends its pools during shutdown (SIGINT/SIGTERM) and when startup fails after the pool was opened, so a restarting server does not leave idle backends behind. Size `max_connections` on the PostgreSQL side for at least `DATABASE_POOL_MAX` per server process plus your other clients. Each server process also opens private pools and dedicated lock connections. With the defaults, one process can open up to 73 connections: `DATABASE_POOL_MAX` (10), 9 in private pools (lease renewal, checkpoints, file storage), 2 notification listeners, and up to 52 dedicated lock connections (`application_name=proprio-workspace-finalization-lock`). `DATABASE_DEDICATED_CONNECTION_MAX` (default 24) bounds the dedicated connections in use; the worst case is twice that value plus 4 idle. Count all of these per process when you size `max_connections`, or lower `DATABASE_DEDICATED_CONNECTION_MAX` to fit.

## Switching Between Modes

| `DATABASE_URL` | Mode |
|----------------|------|
| Not set | Embedded PostgreSQL |
| `postgres://...localhost...` | Local Docker PostgreSQL |
| `postgres://...supabase.com...` | Hosted Supabase |

The Drizzle schema (`packages/db/src/schema/`) is the same regardless of mode.
