import assert from "node:assert/strict";
import test from "node:test";
import { verifyGitHubAgentRun } from "./verify-github-agent-run.mjs";

const repository = "example/disposable";
const branch = "work/451";
const sha = "a".repeat(40);
const actor = "fixture[bot]";
const receipt = { repository, branch, sha, actor, number: 7 };
const repo = { full_name: repository, private: true };
const pr = {
  number: 7, html_url: "https://github.com/example/disposable/pull/7", user: { login: actor },
  head: { repo, ref: branch, sha }, base: { repo }, body: "never include response bodies",
};
const ref = { ref: "refs/heads/" + branch, object: { type: "commit", sha } };

test("corroborates the private PR and remote branch independently and limits output", () => {
  const paths = [];
  const result = verifyGitHubAgentRun(receipt, path => {
    paths.push(path);
    return paths.length === 1 ? pr : ref;
  });
  assert.deepEqual(paths, ["repos/example/disposable/pulls/7", "repos/example/disposable/git/ref/heads/work/451"]);
  assert.deepEqual(result, { repository, branch, sha, actor, url: pr.html_url });
});

for (const [name, change] of Object.entries({
  "different actor": { user: { login: "human" } },
  "different PR": { number: 8 },
  "fork": { head: { ...pr.head, repo: { ...repo, full_name: "fork/disposable" } } },
  "public destination": { base: { repo: { ...repo, private: false } } },
  "different SHA": { head: { ...pr.head, sha: "b".repeat(40) } },
  "different branch": { head: { ...pr.head, ref: "other" } },
  "different URL": { html_url: "https://example.org" },
})) {
  test("rejects " + name, () => {
    assert.throws(() => verifyGitHubAgentRun(receipt, () => ({ ...pr, ...change })), /PR mismatch/);
  });
}
test("rejects stale remote evidence", () => {
  assert.throws(() => verifyGitHubAgentRun(receipt, path => path.includes("/pulls/") ? pr :
    { ...ref, object: { ...ref.object, sha: "b".repeat(40) } }), /Remote ref mismatch/);
});
test("rejects invalid receipt fields before calling GitHub", () => {
  for (const change of [{ branch: "../main" }, { repository: "../foo" }, { number: -1 }, { sha: "aaa" }, { actor: "" }]) {
    assert.throws(() => verifyGitHubAgentRun({ ...receipt, ...change }, () => assert.fail()), /Invalid/);
  }
});
