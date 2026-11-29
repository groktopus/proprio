import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const policy = readFileSync(new URL('../../workflows/pr-trusted.yml', import.meta.url), 'utf8');
const refresh = readFileSync(new URL('../../workflows/refresh-lockfile.yml', import.meta.url), 'utf8');

test('trusted PR policy supplies every lockfile-trust input from the pull request event', () => {
  for (const name of ['BASE_SHA', 'HEAD_SHA', 'PR_NUMBER', 'PROPRIO_CI_HEAD_SHA', 'PROPRIO_CI_PR_NUMBER']) {
    assert.ok(policy.includes(`${name}: $` + '{{ github.event.pull_request.'), name);
  }
  assert.match(policy, /export DEFAULT_BRANCH=main/);
  assert.match(policy, /grep -q '\^writer=' "\$GITHUB_OUTPUT"/);
});

test('refresh is main-scoped, authenticates its push, and pins the app action', () => {
  assert.match(refresh, /DEFAULT_BRANCH: main/);
  assert.match(refresh, /--branch main --status success/);
  assert.match(refresh, /git config --local credential\.helper/);
  assert.match(refresh, /git config user\.name "github-actions\[bot\]"/);
  assert.match(refresh, /actions\/create-github-app-token@[0-9a-f]{40}/);
  assert.doesNotMatch(refresh, /--branch master/);
});

test('refresh configures Git identity before generated commits', () => {
  const identity = refresh.indexOf('git config user.name');
  const initialCommit = refresh.indexOf('git commit -m "chore(lockfile): refresh pnpm lockfiles"');
  const amend = refresh.indexOf('git commit --amend --no-edit');
  assert.ok(identity >= 0 && identity < initialCommit, 'identity must precede the initial commit');
  assert.ok(identity < amend, 'identity must precede the amended commit');
});
