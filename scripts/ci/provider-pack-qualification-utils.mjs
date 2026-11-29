import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function contained(root, path) {
  const suffix = relative(root, path);
  return suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

export function resolveContainedPath(root, base, path, label) {
  const lexical = resolve(base, path);
  if (!contained(root, lexical)) throw new Error(`${label} path escapes the provider-pack root`);
  let physical;
  try {
    physical = realpathSync(lexical);
  } catch (error) {
    throw new Error(`${label} path is missing or contains a dangling symlink`, { cause: error });
  }
  if (!contained(root, physical)) throw new Error(`${label} path escapes the provider-pack root`);
  return physical;
}

export function resolveContainedFile(root, base, path, label) {
  const physical = resolveContainedPath(root, base, path, label);
  if (!lstatSync(physical).isFile()) throw new Error(`${label} is not a regular file`);
  return physical;
}

export function hashTree(root, containmentRoot = root) {
  const physicalRoot = resolveContainedPath(containmentRoot, containmentRoot, root, "Pi payload");
  const digest = createHash("sha256");
  const hash = value => createHash("sha256").update(value).digest("hex");
  const visit = (directory, prefix = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        digest.update(`directory\0${relativePath}\n`);
        visit(absolute, relativePath);
      } else if (entry.isFile()) {
        digest.update(`file\0${relativePath}\0sha256:${hash(readFileSync(absolute))}\n`);
      } else if (entry.isSymbolicLink()) {
        let physical;
        try {
          physical = realpathSync(absolute);
        } catch (error) {
          throw new Error(`Pi payload symlink is missing or dangling: ${relativePath}`, { cause: error });
        }
        if (!contained(containmentRoot, physical)) throw new Error(`Pi payload symlink escapes the provider-pack root: ${relativePath}`);
        digest.update(`symlink\0${relativePath}\0${readlinkSync(absolute)}\n`);
      } else {
        throw new Error(`Unsupported Pi payload entry: ${relativePath}`);
      }
    }
  };
  visit(physicalRoot);
  return `sha256:${digest.digest("hex")}`;
}

export async function runPiStartup({ executable, entrypoint, args = [entrypoint], input, timeoutMs = 20_000, killGraceMs = 250 }) {
  const child = spawn(executable, args, { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  child.stdin.on("error", () => {});
  const closed = new Promise(resolveClosed => {
    child.once("error", error => resolveClosed({ error }));
    child.once("close", (status, signal) => resolveClosed({ status, signal }));
  });
  child.stdin.end(input);
  let timeout;
  const outcome = await Promise.race([
    closed,
    new Promise(resolveDeadline => { timeout = setTimeout(() => resolveDeadline({ timedOut: true }), timeoutMs); }),
  ]);
  if (outcome.timedOut) {
    child.kill("SIGTERM");
    const grace = await Promise.race([closed, delay(killGraceMs).then(() => ({ graceExpired: true }))]);
    if (grace.graceExpired) {
      child.kill("SIGKILL");
      await closed;
    }
    const error = new Error(`Pi ACP startup exceeded its ${timeoutMs}ms deadline`);
    error.stdout = stdout;
    error.stderr = stderr;
    throw error;
  }
  clearTimeout(timeout);
  if (outcome.error) throw outcome.error;
  return { ...outcome, stdout, stderr };
}
