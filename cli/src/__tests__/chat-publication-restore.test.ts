import { afterEach, expect, it, vi } from "vitest";
import { createDb, holdRestoredChatPublications } from "@groktopus/db";
import { chatPublicationRestoreCommand } from "../commands/chat-publication-restore.js";

vi.mock("@groktopus/db", () => ({ createDb: vi.fn(), holdRestoredChatPublications: vi.fn() }));

const options = { company: "10000000-0000-4000-8000-000000000001", endpoint: "20000000-0000-4000-8000-000000000002", restoreId: "30000000-0000-4000-8000-00000000000F", confirmOffline: true };
const target = "postgres://localhost/isolated_restore_target";

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("never opens a database without an explicit target, offline confirmation, and valid scope", async () => {
  vi.stubEnv("DATABASE_URL", "postgres://localhost/source");
  vi.stubEnv("RESTORE_DATABASE_URL", undefined);
  await expect(chatPublicationRestoreCommand(options)).rejects.toThrow("RESTORE_DATABASE_URL explicitly");
  vi.stubEnv("RESTORE_DATABASE_URL", "postgres://localhost/");
  await expect(chatPublicationRestoreCommand(options)).rejects.toThrow("host and database name");
  vi.stubEnv("RESTORE_DATABASE_URL", target);
  await expect(chatPublicationRestoreCommand({ ...options, confirmOffline: false })).rejects.toThrow("--confirm-offline");
  await expect(chatPublicationRestoreCommand({ ...options, endpoint: "not a UUID" })).rejects.toThrow("must be UUIDs");
  expect(createDb).not.toHaveBeenCalled();
});

it.each(["held", "already_held", "failed"] as const)("reports the %s outcome and always closes the target connection", async (outcome) => {
  vi.stubEnv("DATABASE_URL", "postgres://localhost/source");
  vi.stubEnv("RESTORE_DATABASE_URL", target);
  vi.stubEnv("PGPORT", "6543");
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const end = vi.fn(async () => {});
  const db = { $client: { end } } as unknown as ReturnType<typeof createDb>;
  vi.mocked(createDb).mockReturnValue(db);
  if (outcome === "failed") {
    vi.mocked(holdRestoredChatPublications).mockRejectedValue(new Error("cutover rejected"));
    await expect(chatPublicationRestoreCommand(options)).rejects.toThrow("cutover rejected");
    expect(output).not.toHaveBeenCalled();
  } else {
    vi.mocked(holdRestoredChatPublications).mockResolvedValue({ outcome, heldCount: 2 });
    await chatPublicationRestoreCommand(options);
    expect(JSON.parse(output.mock.calls[0][0])).toEqual({
      companyId: options.company, endpointId: options.endpoint, restoreId: options.restoreId.toLowerCase(), outcome, heldCount: 2,
    });
  }
  expect(createDb).toHaveBeenCalledWith("postgres://localhost:5432/isolated_restore_target", { maxConnections: 1 });
  expect(holdRestoredChatPublications).toHaveBeenCalledWith(db, { companyId: options.company, endpointId: options.endpoint, restoreId: options.restoreId.toLowerCase() });
  expect(end).toHaveBeenCalledTimes(1);
});
