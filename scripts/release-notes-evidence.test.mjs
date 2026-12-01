import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./release-notes-evidence.mjs", import.meta.url));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "proprio-release-notes-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));

  function git(...args) {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  }

  function commit(path, body, subject) {
    writeFileSync(join(cwd, path), body);
    git("add", "--", path);
    git("commit", "--quiet", "-m", subject);
    return git("rev-parse", "HEAD");
  }

  function run(...args) {
    return spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });
  }

  function evidence(...args) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }

  git("init", "--quiet");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  return { git, commit, run, evidence };
}

test("compares the actual shipped and candidate trees and ignores work after the cut", (t) => {
  const { git, commit, evidence } = fixture(t);
  const fork = commit("settings", "legacy", "Import baseline");
  const previous = commit("hotfix", "shipped", "Stable-only hotfix");
  git("tag", "-am", "Previous public stable", "v2026.101.0");
  git("switch", "--quiet", "--detach", fork);

  const reverted = commit("transient", "flag", "Add transient feature");
  git("revert", "--no-edit", reverted);
  const source = commit("settings", "current", "Remove legacy setting");
  git("tag", "-am", "Selected beta", "beta/v2026.102.0-beta.0");
  commit("later", "unshipped", "Add work after the cut");

  const result = evidence("--source", "beta/v2026.102.0-beta.0", "--previous", "v2026.101.0");
  assert.equal(result.source, source);
  assert.equal(result.previous, previous);
  assert.deepEqual(result.commits.map(({ subject }) => subject), [
    "Remove legacy setting",
    'Revert "Add transient feature"',
    "Add transient feature",
  ]);
  assert.deepEqual(result.changes, [
    { status: "D", path: "hotfix" },
    { status: "M", path: "settings" },
  ]);
});

test("inventories only the selected snapshot for a first release", (t) => {
  const { git, commit, evidence } = fixture(t);
  commit("README.md", "start here", "Import upstream history");
  git("tag", "v0.0.5");
  const source = commit("config with spaces", "defaults", "Configure defaults");
  commit("later", "unshipped", "Work after the cut");

  assert.deepEqual(evidence("--source", source, "--first-release"), {
    source,
    previous: null,
    files: ["README.md", "config with spaces"],
  });
});

test("requires an explicit, resolvable baseline or first-release mode", (t) => {
  const { commit, run } = fixture(t);
  commit("README.md", "start here", "Import baseline");

  for (const args of [
    [],
    ["--previous", "missing"],
    ["--previous", "HEAD"],
    ["--previous", "HEAD", "--first-release"],
  ]) {
    const result = run("--source", "HEAD", ...args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Error:/);
  }
});
