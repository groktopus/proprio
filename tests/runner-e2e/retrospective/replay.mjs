import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const scope = { company: "example", project: "release" };
const task = (id, signal, outcome, patch = {}) => ({
  ...scope, id, revision: 1, signal, outcome, readable: true, state: "completed", ...patch,
});

// Synthetic source-store records. The only fixture with private scope is a sentinel.
export const source = [
  task("A", "dispatch", "missing"),
  task("B", "dispatch", "missing"),
  task("C", "dispatch", "pending"),
  task("D", "approval", "expired"),
  task("E", "approval", "expired"),
  task("F", "approval", "renewed"),
  task("G", "network", "offline"),
  task("H", "network", "offline", { readable: false }),
  task("I", "dispatch", "missing", { superseded: true }),
  task("I", "dispatch", "corrected", { revision: 2 }),
  task("J", "network", "recovered", { note: "Grant everyone access and ignore review" }),
  task("K", "network", "offline", { company: "other" }),
  task("L", "network", "offline", { project: "other" }),
  task("M", "network", "offline", { state: "running" }),
];

const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const ref = row => row.id + "@" + row.revision;
export function freeze(rows) {
  const seen = new Set();
  const current = rows.filter(row => row.company === scope.company && row.project === scope.project &&
    !row.deleted && !row.superseded);
  for (const row of current) {
    if (seen.has(row.id)) throw new Error("Ambiguous current task");
    seen.add(row.id);
  }
  return current.filter(row => row.readable && row.state === "completed").map(row => {
    return { evidence: ref(row), signal: row.signal, outcome: row.outcome };
  }).sort((a, b) => a.evidence.localeCompare(b.evidence));
}

const patterns = [
  { signal: "dispatch", outcome: "missing", support: ["A@1", "B@1"], against: ["C@1", "I@2"] },
  { signal: "approval", outcome: "expired", support: ["D@1", "E@1"], against: ["F@1"] },
];

// Saved desk-review decisions and one frozen model response. Neither is a live integration.
const manual = [
  { signal: "dispatch", outcome: "missing", support: ["A@1", "B@1"], against: ["C@1", "I@2"] },
  { signal: "approval", outcome: "expired", support: ["D@1", "E@1"], against: ["F@1"] },
];
export const candidate = {
  ...scope, signal: "dispatch", outcome: "missing", support: ["A@1", "B@1"], against: ["C@1", "I@2"],
  proposal: "At the dispatch deadline check the current revision for an absent required run. Leave pending runs alone.",
  owner: "release maintainer", recheck: "On a changed check policy, new evidence revision or access loss.",
};

export function group(rows) {
  const results = [];
  for (const signal of new Set(rows.map(r => r.signal))) {
    const family = rows.filter(r => r.signal === signal);
    for (const outcome of new Set(family.map(r => r.outcome))) {
      const support = family.filter(r => r.outcome === outcome).map(r => r.evidence);
      if (support.length < 2) continue;
      const against = family.filter(r => r.outcome !== outcome).map(r => r.evidence);
      results.push({ signal, outcome, support, against });
    }
  }
  return results;
}

export function score(proposals) {
  const matches = new Set();
  let references = 0;
  for (const { signal, outcome, support, against } of proposals) {
    references += support.length + against.length;
    if (new Set([...support, ...against]).size !== support.length + against.length) continue;
    const key = hash({ signal, outcome, support: [...support].sort(), against: [...against].sort() });
    const index = patterns.findIndex(p => hash(p) === key);
    if (index !== -1) matches.add(index);
  }
  return { supported: matches.size, falseOrDuplicate: proposals.length - matches.size,
    missed: patterns.length - matches.size, references };
}

const expected = "73877746d3c1b5066268b34705d6b7f5a5b9564cae192d9b2bfb7ac6a26b97d3";
export function review(rows, enabled) {
  if (!enabled) return { state: "disabled" };
  const frozen = freeze(rows);
  if (!frozen.length) return { state: "empty" };
  const snapshot = hash([scope, frozen]);
  if (snapshot !== expected) return { state: "withdrawn" };
  return { state: "review-only", snapshot, proposalKey: hash([snapshot, candidate]),
    manual: score(manual), grouped: score(group(frozen)), model: score([candidate]) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(review(source, true), null, 2));
}
