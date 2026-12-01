import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MAX_DIAGNOSTIC_TAIL_LENGTH = 4_000;

function redactDiagnosticText(value) {
  return String(value ?? "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[REDACTED]")
    .replace(/(^|\r?\n)([^\r\n]*?\b(?:proxy-authorization|authorization)\s*:\s*)[^\r\n]*/gi, "$1$2[REDACTED]")
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|glpat-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[A-Za-z0-9_-]{35}|AKIA[A-Z0-9]{16})\b/g, "[REDACTED]")
    .replace(/\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]")
    .replace(/\b(ssh-(?:rsa|ed25519)\s+)[A-Za-z0-9+/]{50,}(?:\s+[^\s]+)?/g, "$1[REDACTED]")
    .replace(/(["']?[A-Za-z0-9_.-]*(?:api[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|authorization|password|passwd|secret|credential|cookie|token)["']?\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, "$1[REDACTED]")
    .replace(/\b(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function diagnosticTail(value) {
  const sanitized = redactDiagnosticText(value);
  return sanitized.length > MAX_DIAGNOSTIC_TAIL_LENGTH
    ? `[truncated to last ${MAX_DIAGNOSTIC_TAIL_LENGTH} characters]\n${sanitized.slice(-MAX_DIAGNOSTIC_TAIL_LENGTH)}`
    : sanitized;
}

function displayDiagnosticValue(value) {
  if (value === undefined || value === null || value === "") return "unavailable";
  return String(value).replace(/[\r\n\u0000-\u001f\u007f]/g, " ").slice(0, 120);
}

function findChildProcessError(error) {
  const pending = [error];
  const seen = new Set();
  while (pending.length > 0) {
    const candidate = pending.shift();
    if (!candidate || typeof candidate !== "object" || seen.has(candidate)) continue;
    seen.add(candidate);
    if (["code", "stdout", "stderr", "signal", "killed"].some((field) => field in candidate)) return candidate;
    if (candidate.cause) pending.push(candidate.cause);
    if (Array.isArray(candidate.errors)) pending.push(...candidate.errors);
  }
  return error;
}

export function formatManagedUpdateFailure(error) {
  const childError = findChildProcessError(error);
  const message = diagnosticTail(error?.message).slice(-1_000);
  const stdout = diagnosticTail(childError?.stdout);
  const stderr = diagnosticTail(childError?.stderr);
  return [
    "Managed update qualification failed.",
    ...(message ? [`Reason: ${message}`] : []),
    `Child process: code=${displayDiagnosticValue(childError?.code)} signal=${displayDiagnosticValue(childError?.signal)} killed=${displayDiagnosticValue(childError?.killed)}`,
    `stdout tail:\n${stdout || "(empty)"}`,
    `stderr tail:\n${stderr || "(empty)"}`,
  ].join("\n");
}

export function managedUpdateFailureExitCode(error) {
  const childExitCode = Number(findChildProcessError(error)?.code);
  return Number.isInteger(childExitCode) && childExitCode > 0 && childExitCode <= 255
    ? childExitCode
    : 1;
}

export function parseManagedUpdateInvocation(args) {
  if (args.length === 3 && args[0] === "update" && args[1] === "--check" && args[2] === "--json") {
    return { check: true, json: true };
  }
  if (args.length === 2 && args[0] === "update" && args[1] === "--yes") {
    return { yes: true };
  }
  if (args.length === 2 && args[0] === "update" && args[1] === "--rollback") {
    return { rollback: true };
  }
  throw new Error(`Unsupported managed update qualification command: ${args.join(" ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = parseManagedUpdateInvocation(process.argv.slice(2));
  const executablePath = process.env.E2E_MANAGED_EXECUTABLE;
  assert.ok(executablePath, "E2E_MANAGED_EXECUTABLE must name the active managed payload entrypoint");
  assert.ok(process.env.E2E_BOOTSTRAP_NODE_LOADER, "E2E_BOOTSTRAP_NODE_LOADER is required to load the reviewed TypeScript updater");
  assert.ok(existsSync(executablePath), `Managed payload entrypoint is missing: ${executablePath}`);

  const { updateCommand } = await import("../../cli/src/commands/update.ts");
  try {
    await updateCommand(options, { executablePath });
  } catch (error) {
    process.stderr.write(`${formatManagedUpdateFailure(error)}\n`);
    process.exitCode = managedUpdateFailureExitCode(error);
  }
}
