import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function hash(value) { return createHash("sha256").update(value).digest("hex"); }
const MAX_RUNTIME_MANIFEST_ENTRIES = 100_000;
const MAX_VERIFIED_FILE_BYTES = 512 * 1024 * 1024;
const MAX_STARTUP_OUTPUT_BYTES = 1024 * 1024;

function safeRelative(path) {
  return path.length > 0 && !isAbsolute(path) && !/[\0\r\n\\]/u.test(path)
    && path.split("/").every(part => part !== "" && part !== "." && part !== "..");
}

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
  const lexical = resolve(base, path);
  if (!contained(root, lexical)) throw new Error(`${label} path escapes the provider-pack root`);
  const lexicalStat = lstatSync(lexical);
  if (!lexicalStat.isFile() || lexicalStat.isSymbolicLink()) throw new Error(`${label} must be a regular non-symlink file`);
  const physical = resolveContainedPath(root, base, path, label);
  if (!lstatSync(physical).isFile()) throw new Error(`${label} is not a regular file`);
  return physical;
}

export function runtimeManifestEntries(root) {
  const physicalRoot = realpathSync(root);
  const entries = [];
  const visit = (directory, prefix = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(path, relativePath);
      else if (entry.isFile()) {
        if (entries.length >= MAX_RUNTIME_MANIFEST_ENTRIES) throw new Error("Pi runtime manifest exceeds its 100000-entry bound");
        entries.push({ path: relativePath, kind: "file", sha256: `sha256:${readRegularSingleLinkFile(path, relativePath).sha256}` });
      } else if (entry.isSymbolicLink()) {
        let physical;
        try { physical = realpathSync(path); }
        catch (error) { throw new Error(`Pi runtime symlink is missing or dangling: ${relativePath}`, { cause: error }); }
        if (!contained(physicalRoot, physical)) throw new Error(`Pi runtime symlink escapes its payload: ${relativePath}`);
        const target = readlinkSync(path);
        if (isAbsolute(target)) throw new Error(`Pi runtime symlink has an absolute target: ${relativePath}`);
        if (!contained(physicalRoot, resolve(directory, target))) throw new Error(`Pi runtime symlink target escapes its payload lexically: ${relativePath}`);
        if (entries.length >= MAX_RUNTIME_MANIFEST_ENTRIES) throw new Error("Pi runtime manifest exceeds its 100000-entry bound");
        entries.push({ path: relativePath, kind: "symlink", target, sha256: `sha256:${hash(target)}` });
      } else throw new Error(`Pi runtime contains a non-file entry: ${relativePath}`);
    }
  };
  visit(physicalRoot);
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return entries;
}

function canonicalManifestEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error("Pi runtime manifest entries are missing");
  if (entries.length > MAX_RUNTIME_MANIFEST_ENTRIES) throw new Error("Pi runtime manifest exceeds its 100000-entry bound");
  const seen = new Set();
  return entries.map(entry => {
    if (!entry || typeof entry !== "object" || !safeRelative(entry.path) || seen.has(entry.path)) throw new Error("Pi runtime manifest entry path is invalid or duplicated");
    seen.add(entry.path);
    if (!/^sha256:[a-f0-9]{64}$/u.test(entry.sha256) || !["file", "symlink"].includes(entry.kind)) throw new Error("Pi runtime manifest entry is invalid");
    const keys = Object.keys(entry).sort();
    const expectedKeys = entry.kind === "file" ? ["kind", "path", "sha256"] : ["kind", "path", "sha256", "target"];
    if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) throw new Error("Pi runtime manifest entry schema is invalid");
    if (entry.kind === "symlink" && (typeof entry.target !== "string" || isAbsolute(entry.target))) throw new Error("Pi runtime manifest symlink target is invalid");
    return entry.kind === "file"
      ? { path: entry.path, kind: entry.kind, sha256: entry.sha256 }
      : { path: entry.path, kind: entry.kind, target: entry.target, sha256: entry.sha256 };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export function assertRuntimeManifestMatches(root, manifestEntries) {
  const expected = canonicalManifestEntries(manifestEntries);
  const actual = runtimeManifestEntries(root);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("Pi runtime manifest does not match the installed files");
  return actual;
}

export function resolveContainedDirectory(root, base, path, label) {
  const lexical = resolve(base, path);
  if (!contained(root, lexical)) throw new Error(`${label} path escapes the provider-pack root`);
  const lexicalStat = lstatSync(lexical);
  if (lexicalStat.isSymbolicLink()) throw new Error(`${label} must not be a symlink`);
  let physical;
  try {
    physical = realpathSync(lexical);
  } catch (error) {
    throw new Error(`${label} path is missing or contains a dangling symlink`, { cause: error });
  }
  if (!contained(root, physical)) throw new Error(`${label} path escapes the provider-pack root`);
  if (!lstatSync(physical).isDirectory()) throw new Error(`${label} is not a directory`);
  return physical;
}

export function hashTree(root, containmentRoot = root) {
  const physicalContainmentRoot = realpathSync(containmentRoot);
  const physicalRoot = resolveContainedPath(containmentRoot, containmentRoot, root, "Pi payload");
  const digest = createHash("sha256");
  const visit = (directory, prefix = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        digest.update(`directory\0${relativePath}\n`);
        visit(absolute, relativePath);
      } else if (entry.isFile()) {
        if (lstatSync(absolute).size > MAX_VERIFIED_FILE_BYTES) throw new Error(`Pi payload file exceeds the 512 MiB verification limit: ${relativePath}`);
        digest.update(`file\0${relativePath}\0sha256:${hash(readFileSync(absolute))}\n`);
      } else if (entry.isSymbolicLink()) {
        let physical;
        try {
          physical = realpathSync(absolute);
        } catch (error) {
          throw new Error(`Pi payload symlink is missing or dangling: ${relativePath}`, { cause: error });
        }
        if (!contained(physicalContainmentRoot, physical)) throw new Error(`Pi payload symlink escapes the provider-pack root: ${relativePath}`);
        const target = readlinkSync(absolute);
        if (isAbsolute(target) || !contained(containmentRoot, resolve(directory, target))) {
          throw new Error(`Pi payload symlink escapes the provider-pack root lexically: ${relativePath}`);
        }
        digest.update(`symlink\0${relativePath}\0${target}\n`);
      } else {
        throw new Error(`Unsupported Pi payload entry: ${relativePath}`);
      }
    }
  };
  visit(physicalRoot);
  return `sha256:${digest.digest("hex")}`;
}

function readRegularSingleLinkFile(path, relativePath) {
  const descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = fstatSync(descriptor);
    if (!before.isFile() || before.nlink !== 1) throw new Error(`Pi native closure entry is not a regular single-link file: ${relativePath}`);
    if (before.size > MAX_VERIFIED_FILE_BYTES) throw new Error(`Pi runtime file exceeds the 512 MiB verification limit: ${relativePath}`);
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mode !== after.mode
      || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error(`Pi native closure entry changed during verification: ${relativePath}`);
    }
    return { sha256: hash(bytes), size: before.size, executable: Boolean(before.mode & 0o111) };
  } finally {
    closeSync(descriptor);
  }
}

export function nativeClosureEntries(root) {
  const entries = [];
  const visit = (directory, prefix = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(path, relativePath);
      else if (entry.isFile()) entries.push({ path: relativePath, ...readRegularSingleLinkFile(path, relativePath) });
      else throw new Error(`Pi native closure contains a non-file entry: ${relativePath}`);
    }
  };
  visit(root);
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return entries;
}

export function nativeClosureDigest(root) {
  return `sha256:${hash(JSON.stringify(nativeClosureEntries(root)))}`;
}

export function assertNativeClosureDigest(root, expected) {
  const actual = nativeClosureDigest(root);
  if (actual !== expected) throw new Error(`Installed native Pi closure differs from the checked-out pin: expected ${expected}, got ${actual}`);
  return actual;
}

export function parseInitializeResponse(stdout, requestId) {
  const messages = stdout.split(/\r?\n/u).filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch (error) { throw new Error(`Pi ACP emitted invalid JSON: ${line}`, { cause: error }); }
  });
  const response = messages.find(message => message?.id === requestId);
  if (!response) throw new Error("Pi ACP did not return the initialize response for the request ID");
  if (response.jsonrpc !== "2.0") throw new Error("Pi ACP initialize response is not JSON-RPC 2.0");
  if (response.error !== undefined) throw new Error("Pi ACP initialize returned an error");
  if (response.result?.protocolVersion !== 1) throw new Error("Pi ACP initialize response is invalid");
  return response.result;
}

function linuxDescendantPids(rootPids) {
  if (process.platform !== "linux") return [];
  const descendants = [];
  const pending = rootPids.filter(Boolean);
  const seen = new Set(pending);
  while (pending.length > 0) {
    const pid = pending.pop();
    let tasks;
    try {
      tasks = readdirSync(`/proc/${pid}/task`, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && /^\d+$/u.test(entry.name))
        .map(entry => entry.name);
    } catch { continue; }
    for (const task of tasks) {
      let children;
      try { children = readFileSync(`/proc/${pid}/task/${task}/children`, "utf8").trim(); }
      catch { continue; }
      for (const value of children ? children.split(/\s+/u) : []) {
        const childPid = Number(value);
        if (!Number.isSafeInteger(childPid) || childPid <= 0 || seen.has(childPid)) continue;
        seen.add(childPid);
        descendants.push(childPid);
        pending.push(childPid);
      }
    }
  }
  return descendants;
}

export async function runPiStartup({ executable, entrypoint, args = [entrypoint], input, env, timeoutMs = 20_000, killGraceMs = 250 }) {
  const child = spawn(executable, args, { detached: process.platform === "linux", env, stdio: ["pipe", "pipe", "pipe"] });
  const stdout = { value: "", bytes: 0, overflowed: false };
  const stderr = { value: "", bytes: 0, overflowed: false };
  const capture = (output, chunk) => {
    const chunkBytes = Buffer.from(chunk, "utf8");
    if (output.bytes >= MAX_STARTUP_OUTPUT_BYTES) {
      if (chunkBytes.length > 0) output.overflowed = true;
      return;
    }
    const bytes = chunkBytes.subarray(0, MAX_STARTUP_OUTPUT_BYTES - output.bytes);
    output.value += bytes.toString("utf8");
    output.bytes += bytes.length;
    if (bytes.length < chunkBytes.length) output.overflowed = true;
  };
  child.stdout.setEncoding("utf8").on("data", chunk => capture(stdout, chunk));
  child.stderr.setEncoding("utf8").on("data", chunk => capture(stderr, chunk));
  child.stdin.on("error", () => {});
  const signalProbe = signal => {
    if (process.platform === "linux" && child.pid) {
      try { process.kill(-child.pid, signal); return; }
      catch (error) { if (error?.code !== "ESRCH") throw error; }
    }
    child.kill(signal);
  };
  const processGroupAlive = () => {
    if (process.platform === "linux" && child.pid) {
      try { process.kill(-child.pid, 0); return true; }
      catch (error) {
        if (error?.code === "ESRCH") return false;
        if (error?.code === "EPERM") return true;
        throw error;
      }
    }
    return child.exitCode === null && child.signalCode === null;
  };
  const processAlive = pid => {
    try { process.kill(pid, 0); return true; }
    catch (error) {
      if (error?.code === "ESRCH") return false;
      if (error?.code === "EPERM") return true;
      throw error;
    }
  };
  const signalDescendants = (pids, signal) => {
    for (const pid of pids) {
      try { process.kill(pid, signal); }
      catch (error) { if (error?.code !== "ESRCH") throw error; }
    }
  };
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
    const descendantPids = new Set(linuxDescendantPids([child.pid]));
    const discoverDescendants = () => {
      for (const pid of linuxDescendantPids([child.pid, ...descendantPids])) descendantPids.add(pid);
    };
    signalProbe("SIGTERM");
    discoverDescendants();
    signalDescendants(descendantPids, "SIGTERM");
    const discoveryTimer = setInterval(discoverDescendants, Math.max(1, Math.min(10, killGraceMs)));
    await delay(killGraceMs);
    clearInterval(discoveryTimer);
    discoverDescendants();
    const needsForceKill = processGroupAlive() || [...descendantPids].some(processAlive);
    if (needsForceKill) {
      signalProbe("SIGKILL");
      signalDescendants(descendantPids, "SIGKILL");
      await Promise.race([closed, delay(killGraceMs)]);
    }
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    const error = new Error(`Pi ACP startup exceeded its ${timeoutMs}ms deadline`);
    error.stdout = stdout.value;
    error.stderr = stderr.value;
    throw error;
  }
  clearTimeout(timeout);
  if (outcome.error) throw outcome.error;
  if (stdout.overflowed || stderr.overflowed) {
    const error = new Error(`Pi ACP startup output exceeded its ${MAX_STARTUP_OUTPUT_BYTES}-byte capture limit`);
    error.stdout = stdout.value;
    error.stderr = stderr.value;
    throw error;
  }
  return { ...outcome, stdout: stdout.value, stderr: stderr.value };
}
