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
  assert.match(refresh, /^permissions:\n  actions: read\n  contents: read\n  pull-requests: read$/m);
  assert.doesNotMatch(refresh, /contents: write|pull-requests: write/);
  assert.match(refresh, /DEFAULT_BRANCH: main/);
  assert.match(refresh, /--branch main --status success/);
  assert.match(refresh, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(refresh, /GH_TOKEN: \$\{\{ steps\.bot-token\.outputs\.token \}\}/);
  assert.match(refresh, /git config --local credential\.helper/);
  assert.match(refresh, /git config user\.name "github-actions\[bot\]"/);
  assert.match(refresh, /actions\/create-github-app-token@[0-9a-f]{40}/);
  assert.match(refresh, /git push --force origin "HEAD:refs\/heads\/\$BRANCH"/);
  assert.match(refresh, /gh pr list --repo "\$REPOSITORY" --head "\$BRANCH" --base "\$DEFAULT_BRANCH"/);
  assert.match(refresh, /\.headRepository\.nameWithOwner == \$repository/);
  assert.match(refresh, /\.headRepositoryOwner\.login == \$owner/);
  assert.doesNotMatch(refresh, /--branch master/);
});

test('trusted policy diffs the exact event head against the exact event base', () => {
  assert.match(policy, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.doesNotMatch(policy, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(policy, /fetch-depth: 0/);
  assert.match(policy, /git fetch --no-tags origin "\$BASE_SHA" "\$HEAD_SHA"/);
  assert.match(policy, /\[\[ "\$\(git rev-parse HEAD\)" == "\$BASE_SHA" \]\]/);
  assert.match(policy, /\[\[ "\$\(git rev-parse "\$BASE_SHA\^\{commit\}"\)" == "\$BASE_SHA" \]\]/);
  assert.match(policy, /git show "\$BASE_SHA:\.github\/scripts\/lockfile-trust\.mjs"/);
  assert.match(policy, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(policy, /git rev-parse "\$HEAD_SHA\^\{commit\}"/);
  assert.doesNotMatch(policy, /git checkout .*HEAD_SHA/);
  assert.doesNotMatch(policy, /merge_commit_sha \|\| github\.sha/);
});

test('refresh clears existing auto-merge before publishing a new head', () => {
  const upsert = refresh.split('      - name: Create or update pull request\n')[1].split('      - name: Check release age')[0];
  const disable = upsert.indexOf('gh pr merge "$PR_URL" --disable-auto');
  const push = upsert.indexOf('git push --force origin "HEAD:refs/heads/$BRANCH"');
  assert.ok(disable >= 0 && disable < push, 'existing auto-merge must be disabled before pushing a new head');
  assert.match(upsert, /autoMergeRequest/);
});

test('refresh configures Git identity before generated commits', () => {
  const identity = refresh.indexOf('git config user.name');
  const initialCommit = refresh.indexOf('git commit -m "chore(lockfile): refresh pnpm lockfiles"');
  const amend = refresh.indexOf('git commit --amend --no-edit');
  assert.ok(identity >= 0 && identity < initialCommit, 'identity must precede the initial commit');
  assert.ok(identity < amend, 'identity must precede the amended commit');
});
