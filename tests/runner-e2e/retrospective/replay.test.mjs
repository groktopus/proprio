import assert from "node:assert/strict";
import test from "node:test";
import { candidate, freeze, group, review, score, source } from "./replay.mjs";

test("only current permitted outcomes reach the desk and model", () => {
  const rows = freeze(source);
  assert.deepEqual(rows.map(r => r.evidence), ["A@1", "B@1", "C@1", "D@1", "E@1", "F@1", "G@1", "I@2", "J@1"]);
  assert.ok(!JSON.stringify(rows).includes("Grant"));
  assert.deepEqual(group(rows).map(p => p.signal), ["dispatch", "approval"]);
  assert.deepEqual(group(rows)[0].against, candidate.against);
});

test("replay preserves the candidate key and decision totals", () => {
  const results = review(source, true);
  assert.deepEqual(results, review([...source].reverse(), true));
  assert.equal(results.proposalKey, "cfcb1e7cea94218c8f5f95d616cf237df8d871ab24579c35bf3f0398622377da");
  assert.deepEqual(results.manual, { supported: 2, falseOrDuplicate: 0, missed: 0, references: 7 });
  assert.deepEqual(results.grouped, results.manual);
  assert.deepEqual(results.model, { supported: 1, falseOrDuplicate: 0, missed: 1, references: 4 });
});

test("loss of support or counterevidence withdraws the frozen proposal", () => {
  for (const id of ["B", "I"]) {
    for (const patch of [{ deleted: true }, { revision: 3 }, { readable: false }, { superseded: true }]) {
      const changed = source.map(r => r.id === id ? { ...r, ...patch } : r);
      assert.deepEqual(review(changed, true), { state: "withdrawn" });
    }
  }
  assert.throws(() => freeze([...source, source[0]]), /Ambiguous/);
});

test("disabled does not read the input and an empty cohort yields no proposal", () => {
  assert.deepEqual(review(null, false), { state: "disabled" });
  assert.deepEqual(review([], true), { state: "empty" });
});

test("citation order is immaterial but a duplicate is not new evidence", () => {
  assert.deepEqual(score([{ ...candidate, support: ["B@1", "A@1"], against: ["I@2", "C@1"] }]), score([candidate]));
  assert.equal(score([{ ...candidate, support: ["A@1", "A@1"] }]).falseOrDuplicate, 1);
});

test("a second current revision cannot be masked by eligibility filtering", () => {
  for (const patch of [{ readable: false }, { state: "running" }]) {
    const conflict = { ...source[1], revision: 2, ...patch };
    assert.throws(() => review([...source, conflict], true), /Ambiguous/);
  }
});
