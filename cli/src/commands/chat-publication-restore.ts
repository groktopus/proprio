import { createDb, holdRestoredChatPublications } from "@groktopus/db";

type RestoreOptions = { company: string; endpoint: string; restoreId: string; confirmOffline?: boolean };

export async function chatPublicationRestoreCommand(options: RestoreOptions): Promise<void> {
  const connectionString = process.env.RESTORE_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("Set RESTORE_DATABASE_URL explicitly to the offline restored target");
  const target = URL.canParse(connectionString) ? new URL(connectionString) : null;
  if (!target || !["postgres:", "postgresql:"].includes(target.protocol) || !target.hostname || target.pathname.length <= 1) {
    throw new Error("RESTORE_DATABASE_URL must be a PostgreSQL URL with an explicit host and database name");
  }
  if (!options.confirmOffline) throw new Error("Stop all Proprio processes using the restored target, then pass --confirm-offline");
  const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
  if (![options.company, options.endpoint, options.restoreId].every((value) => uuid.test(value))) {
    throw new Error("Company, endpoint, and restore ID must be UUIDs");
  }
  const input = { companyId: options.company.toLowerCase(), endpointId: options.endpoint.toLowerCase(), restoreId: options.restoreId.toLowerCase() };
  // postgres.js otherwise inherits PGPORT when the URL omits a port.
  if (!target.port) target.port = "5432";
  const db = createDb(target.toString(), { maxConnections: 1 });
  try {
    const result = await holdRestoredChatPublications(db, input);
    console.log(JSON.stringify({ ...input, ...result }));
  } finally {
    await db.$client.end({ timeout: 1 });
  }
}
