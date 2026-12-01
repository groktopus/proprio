import { execFileSync } from "node:child_process";
import { appendFileSync, rmSync } from "node:fs";

export default async function teardown() {
  const name = process.env.SMOKE_CONTAINER_NAME;
  if (!name) return;
  const logPath = process.env.SMOKE_LOG_FILE;
  try {
    const logs = execFileSync("docker", ["logs", name], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (logPath) appendFileSync(logPath, logs);
  } catch {}
  try { execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" }); } catch {}

  const providerMock = `${name}-provider-mock`;
  let providerMockStopped = false;
  try {
    execFileSync("docker", ["stop", providerMock], { stdio: "ignore" });
    providerMockStopped = true;
  } catch {}
  try {
    execFileSync("docker", ["rm", "-f", providerMock], { stdio: "ignore" });
    providerMockStopped = true;
  } catch {}

  const dataDir = process.env.SMOKE_DATA_DIR;
  if (providerMockStopped && dataDir) {
    try { rmSync(`${dataDir}-provider-mock`, { recursive: true, force: true }); } catch {}
  }
}
