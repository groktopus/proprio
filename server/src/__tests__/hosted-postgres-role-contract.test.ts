import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tls from "node:tls";
import { promisify } from "node:util";
import {
  applyPendingMigrations, closeRegisteredClients, companies, createDb, createEmbeddedPostgresLogBuffer,
  ensurePostgresDatabase, inspectMigrations, plugins,
  loadWithoutEmbeddedPostgresExitHooks, prepareEmbeddedPostgresNativeRuntime,
} from "@groktopus/db";
import type { ProprioPluginManifestV1 } from "@groktopus/shared";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { derivePluginDatabaseNamespace, pluginDatabaseService } from "../services/plugin-database.js";
import { pluginLoader } from "../services/plugin-loader.js";
import { getEmbeddedPostgresTestSupport } from "./helpers/embedded-postgres.js";

const exec = promisify(execFile);
const canSetTrust = typeof tls.getCACertificates === "function" && typeof tls.setDefaultCACertificates === "function";
const support = canSetTrust
  ? await getEmbeddedPostgresTestSupport()
  : { supported: false, reason: "Node TLS CA APIs are unavailable" };
if (process.env.PROPRIO_REQUIRE_HOSTED_POSTGRES_QUALIFICATION === "1" && !support.supported) {
  throw new Error(`Hosted PostgreSQL qualification cannot run: ${support.reason ?? "embedded PostgreSQL is unsupported"}`);
}

async function loopbackPort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  if (!address || typeof address === "string") throw new Error("No PostgreSQL fixture port");
  return address.port;
}

it.skipIf(!support.supported)("uses a TLS-verified direct runtime and listener role separate from migration and plugin ownership", async () => {
  const port = await loopbackPort();
  const defaults = tls.getCACertificates("default");
  const { default: EmbeddedPostgres } = await loadWithoutEmbeddedPostgresExitHooks(() => import("embedded-postgres"));
  await prepareEmbeddedPostgresNativeRuntime();
  const work = await mkdtemp(join(tmpdir(), "proprio-hosted-role-"));
  const data = join(work, "pgdata");
  const certificate = join(work, "ca.pem");
  const passwords = { bootstrap: randomUUID(), proprio_migrate: randomUUID(), proprio_runtime: randomUUID() };
  const logs = createEmbeddedPostgresLogBuffer();
  const cluster = new EmbeddedPostgres({ databaseDir: data, port, user: "bootstrap", password: passwords.bootstrap, persistent: true,
    initdbFlags: ["--encoding=UTF8", "--locale=C", "--lc-messages=C"],
    postgresFlags: ["-c", "listen_addresses=127.0.0.1"], onLog: logs.append, onError: logs.append,
  });
  const url = (role: keyof typeof passwords, host = "localhost", database = "proprio") =>
    `postgresql://${role}:${passwords[role]}@${host}:${port}/${database}?sslmode=verify-full`;
  const adminUrl = url("bootstrap", "localhost", "postgres");
  const provisionUrl = url("bootstrap");
  const migrationUrl = url("proprio_migrate");
  const runtimeUrl = url("proprio_runtime");
  let started = false;
  async function signServerCertificate(hostname: string) {
    await writeFile(join(work, "server.ext"), `subjectAltName=DNS:${hostname}\nextendedKeyUsage=serverAuth\n`);
    await exec("openssl", ["x509", "-req", "-days", "2", "-in", "server.csr", "-CA", "ca.pem",
      "-CAkey", "ca.key", "-CAcreateserial", "-extfile", "server.ext", "-out", join(data, "server.crt")], { cwd: work });
  }
  async function startCluster() {
    try {
      await cluster.start();
      started = true;
    } catch (error) {
      throw new Error(`PostgreSQL fixture failed to start: ${logs.getRecentLogs().join("\n")}`, { cause: error });
    }
  }
  try {
    await cluster.initialise();
    await exec("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
      "-subj", "/CN=Proprio fixture CA", "-keyout", "ca.key", "-out", "ca.pem"], { cwd: work });
    await exec("openssl", ["req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost",
      "-keyout", join(data, "server.key"), "-out", "server.csr"], { cwd: work });
    await signServerCertificate("wrong.invalid");
    await appendFile(join(data, "postgresql.conf"), "\nssl = on\n");
    await writeFile(join(data, "pg_hba.conf"), "hostssl all all 127.0.0.1/32 scram-sha-256\n");
    await startCluster();

    const options = { maxConnections: 1, connectTimeoutSeconds: 5 };
    const untrusted = createDb(adminUrl, options);
    try {
      await expect(untrusted.$client`select 1`).rejects.toMatchObject({ code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });
    } finally {
      await untrusted.$client.end();
    }
    tls.setDefaultCACertificates([...defaults, await readFile(certificate, "utf8")]);
    const wrongHost = createDb(adminUrl, options);
    try {
      await expect(wrongHost.$client`select 1`).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    } finally {
      await wrongHost.$client.end();
    }

    await cluster.stop();
    started = false;
    await signServerCertificate("localhost");
    await startCluster();

    const grants = await readFile(new URL("../../../doc/examples/hosted-postgres-roles.sql", import.meta.url), "utf8");
    const clusterAdmin = createDb(adminUrl, options);
    await expect(clusterAdmin.$client.unsafe(grants))
      .rejects.toThrow(/Connect to the dedicated proprio database/);
    await ensurePostgresDatabase(adminUrl, "proprio");
    const provision = createDb(provisionUrl, options);
    await provision.$client.unsafe("CREATE ROLE proprio_migrate LOGIN; CREATE ROLE proprio_runtime LOGIN;");
    await provision.$client.unsafe(`ALTER ROLE proprio_migrate PASSWORD '${passwords.proprio_migrate}'; ALTER ROLE proprio_runtime PASSWORD '${passwords.proprio_runtime}';`);
    await provision.$client.unsafe("CREATE ROLE fixture_untrusted; GRANT CREATE ON SCHEMA public TO fixture_untrusted;");
    await expect(provision.$client.unsafe(grants)).rejects.toThrow(/Unexpected CREATE grant on public to fixture_untrusted/);
    await provision.$client.unsafe("REVOKE CREATE ON SCHEMA public FROM fixture_untrusted;");
    await provision.$client.unsafe("CREATE SCHEMA fixture_extensions; CREATE EXTENSION pg_trgm WITH SCHEMA fixture_extensions;");
    await expect(provision.$client.unsafe(grants)).rejects.toThrow(/pg_trgm is installed in fixture_extensions/);
    await provision.$client.unsafe("ALTER EXTENSION pg_trgm SET SCHEMA public; DROP SCHEMA fixture_extensions;");
    await provision.$client.unsafe(grants);
    const migration = createDb(migrationUrl, options);
    const defaultsSql = await readFile(new URL("../../../doc/examples/hosted-postgres-migration-grants.sql", import.meta.url), "utf8");
    await migration.$client.unsafe(defaultsSql);
    expect(await inspectMigrations(migrationUrl)).toMatchObject({ status: "needsMigrations" });
    await applyPendingMigrations(migrationUrl);
    expect(await inspectMigrations(migrationUrl)).toMatchObject({ status: "upToDate" });

    const runtime = createDb(runtimeUrl, options);
    const [connection] = await runtime.$client`select current_user, ssl from pg_stat_ssl where pid = pg_backend_pid()`;
    expect(connection).toMatchObject({ current_user: "proprio_runtime", ssl: true });
    await exec(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { createDb } from "@groktopus/db";
      const db = createDb(process.env.PROPRIO_ROLE_FIXTURE_URL, { maxConnections: 1, connectTimeoutSeconds: 5 });
      try {
        const [session] = await db.$client.unsafe("select current_user, ssl from pg_stat_ssl where pid = pg_backend_pid()");
        if (session?.current_user !== "proprio_runtime" || session.ssl !== true) throw new Error("Expected a verified runtime session");
      } finally {
        await db.$client.end({ timeout: 1 });
      }
    `], {
      cwd: new URL("../../", import.meta.url),
      env: { ...process.env, NODE_EXTRA_CA_CERTS: certificate, PROPRIO_ROLE_FIXTURE_URL: runtimeUrl },
      timeout: 10_000,
    });
    const id = randomUUID();
    await runtime.insert(companies).values({ id, name: "Hosted fixture", issuePrefix: "HOST" });
    await runtime.update(companies).set({ name: "Updated fixture" }).where(eq(companies.id, id));
    expect(await runtime.select({ name: companies.name }).from(companies).where(eq(companies.id, id)))
      .toEqual([{ name: "Updated fixture" }]);
    await runtime.delete(companies).where(eq(companies.id, id));

    for (const ddl of ["ALTER TABLE public.companies ADD COLUMN forbidden int", "CREATE SCHEMA forbidden",
      "CREATE TABLE public.forbidden (id int)", "CREATE TEMP TABLE forbidden (id int)",
      "SELECT * FROM drizzle.__drizzle_migrations"]) {
      await expect(runtime.$client.unsafe(ddl)).rejects.toMatchObject({ code: "42501" });
    }

    const listener = createDb(runtimeUrl, options).$client;
    let payload: string | undefined;
    const subscription = await listener.listen("proprio_role_fixture", value => { payload = value; });
    try {
      await runtime.$client.notify("proprio_role_fixture", "ready");
      await expect.poll(() => payload, { timeout: 5_000 }).toBe("ready");
    } finally {
      await subscription.unlisten();
    }

    const manifest: ProprioPluginManifestV1 = {
      id: "proprio.hosted-db-fixture", apiVersion: 1, version: "1.0.0", displayName: "Hosted DB fixture",
      description: "Verify plugin namespace permissions", author: "Proprio", categories: ["automation"],
      entrypoints: { worker: "./worker.js" },
      capabilities: ["database.namespace.migrate", "database.namespace.read", "database.namespace.write"],
      database: { namespaceSlug: "hosted_fixture", migrationsDir: "migrations" },
    };
    const namespace = derivePluginDatabaseNamespace(manifest.id, manifest.database!.namespaceSlug);
    const schemaSetup = await readFile(new URL("../../../doc/examples/hosted-postgres-plugin-grants.sql", import.meta.url), "utf8");
    await migration.$client.unsafe(schemaSetup.replaceAll('"<plugin_schema>"', `"${namespace}"`));
    const pluginRoot = join(work, "plugin");
    await mkdir(join(pluginRoot, "migrations"), { recursive: true });
    await writeFile(join(pluginRoot, "migrations", "001_init.sql"),
      `CREATE TABLE "${namespace}".rows (id serial PRIMARY KEY, label text NOT NULL);`);
    await writeFile(join(pluginRoot, "package.json"), JSON.stringify({
      name: manifest.id, version: manifest.version, type: "module", proprioPlugin: { manifest: "./manifest.js" },
    }));
    await writeFile(join(pluginRoot, "manifest.js"), `export default ${JSON.stringify(manifest)};\n`);
    await writeFile(join(pluginRoot, "worker.js"), "export {};\n");
    await pluginLoader(runtime, { migrationDb: migration, enableLocalFilesystem: false, enableNpmDiscovery: false })
      .installPlugin({ localPath: pluginRoot });
    const [installed] = await runtime.select({ id: plugins.id }).from(plugins).where(eq(plugins.pluginKey, manifest.id));
    if (!installed) throw new Error("Fixture plugin registry install failed");
    const plugin = pluginDatabaseService(runtime);
    await plugin.execute(installed.id, `INSERT INTO "${namespace}".rows (label) VALUES ($1)`, ["runtime"]);
    expect(await plugin.query(installed.id, `SELECT label FROM "${namespace}".rows`)).toEqual([{ label: "runtime" }]);
    await expect(runtime.$client.unsafe(`ALTER TABLE "${namespace}".rows ADD COLUMN forbidden int`))
      .rejects.toMatchObject({ code: "42501" });
  } finally {
    tls.setDefaultCACertificates(defaults);
    try {
      await Promise.all([adminUrl, provisionUrl, migrationUrl, runtimeUrl].map(url => closeRegisteredClients(url)));
    } finally {
      try { if (started) await cluster.stop(); }
      finally { await rm(work, { recursive: true, force: true }); }
    }
  }
}, 90_000);
