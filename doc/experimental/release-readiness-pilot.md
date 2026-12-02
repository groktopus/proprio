# Release-readiness brief pilot

Use this workflow on one disposable company with read-only repository and CI access. An accepted brief reports evidence. Release, merge, deployment and status-check mutation stay with their existing controllers and approval paths.

## Set up a paired comparison

Choose the same pinned harness and model configuration for the single-agent and parallel arms. Seed both with the same private repository snapshot or synthetic fixture, revisioned brief, check policy, normal task permissions, and time budget. Pin the full target branch ref and candidate commit SHA before assignment. Give the workers distinct isolated task workspaces when they use a local checkout. Set a company budget and a fixed per-attempt deadline before dispatch. Use a dedicated provider or a controlled replay fixture on an authorized test instance.

The single agent may use its available tools concurrently. In the parallel arm, the parent owns the answer and each child owns one task. Match source access, expected evidence and total operating limits across arms.

## Case workflow document

Use the following as the workflow document for an experimental Case or as the plan document for a parent task. For a Case, replace the role names with the responsible pilot agents and assign one parent owner. The Case kickoff accepts the exact repository, full target branch ref, candidate SHA, request ID and deadline as facts. Use the existing [Case handoff](../case-handoffs.md) tools and [task commands](../CLI.md).

```mermaid
stateDiagram-v2
  [*] --> collect
  collect --> verify: both child outcomes recorded
  collect --> verify: deadline reached
  collect --> stopped: operator Stop
  verify --> report: complete or explicitly limited evidence
  verify --> stopped: permission withdrawn or superseded request
  report --> [*]: accepted parent reply
  stopped --> [*]
```

- **Collect.** The controller assigns one child to read the repository changes for the candidate SHA and one to enumerate required checks and read results for that SHA. Create both children before waiting for evidence. Use ordinary blocker and child-completion wakes for required work. If a dependency is still running at the deadline, keep the parent in the governed wait or recovery path and record the unavailable source. Resume the parent through the normal owner after it has settled the wait.
- **Record evidence.** Each child saves an `evidence` document with repository, full SHA, request ID, attempt ID, UTC observed-at time, outcome and source record links. The repository child records which revision and changes it read. The checks child records the authorized required-check policy and exact GitHub check runs, including app identity, name, candidate SHA, status and conclusion. If the provider omits the rule, source or app identity, record it as unavailable. Read the exact check identity from effective policy. Preserve the actual source and terminal outcome for every failure.
- **Verify.** Recheck task access, current input revision and the evidence’s origin before building the oracle packet. A fresh, eligible retry may repair a missing child in place and keep the other child’s accepted evidence. Ignore late results for the frozen decision and retain them on their original attempt. An operator can start a new decision. Keep evidence scoped to its request ID. Give stopped or superseded work no publication authority.
- **Report.** The parent saves the brief and publishes the accepted result to the original thread once. The publication controller rechecks lifecycle state and conversation authority at publication. Emit **ready** only when the authoritative evidence gate allows it. For a known failed required check emit **not ready**. When required evidence or check policy is missing, pending, late, foreign, or ambiguous, emit **readiness unverified**. Cite the available exact-revision evidence and disclose the missing source. For a stopped or superseded request preserve the artifacts and withhold the final reply. Let the normal publication worker retain uncertainty on loss of a provider receipt.
- **Stop and recover.** Disable new admissions on the pilot endpoint or routine. Preserve current artifacts, wake intents and receipts. Follow the existing recovery reason. For ambiguous sends, confirm receipt with the provider before a manual retry.

## Independent oracle and evidence capture

The operator or controlled fixture records source ground truth and exact identities in a private packet. Record the accepted attempt ID and controller receipt time for each source from the task records. Copy each evidence document's own attempt ID and observation time. The oracle requires the observation to precede or match the receipt and the receipt to arrive by the deadline. If a source is retried, replace only that source's accepted ID. A superseded attempt remains ineligible even when it carries the same request, revision and timestamp window. The oracle consumes this independent data and the controller's current `requestState`. Use `active`, `stopped`, or `superseded`. Verify claims of review, policy and check status against their sources. Collect both active rulesets and classic branch protection for the exact target independently. Read all pages of the active rules. Report required workflow rules and any other unsupported CI requirements in `unsupportedCiRules`. Leave it empty when all CI rules can be represented. A reported rule keeps a successful check set unverified. Record an empty requirements list only when the source confirms that there are no required checks. For a classic protection 404, confirm the branch exists, the reader has administration read access and GitHub explicitly reports no protection. Leave an inaccessible source unverified. Request check runs with `filter=all`, report `checkRunFilter: "all"`, and set `checkListingComplete` only after reading every page. Pass every run's identity and outcome to the oracle, including runs with incomplete identities. For a revision beyond the commit endpoint's check-suite limit, read all check suites and their runs to establish completeness. A filtered response may hide earlier runs. List every legacy commit status for the same exact SHA. Record its context name and set `legacyStatusListingComplete` only after reading every status page. A same-name status can independently block a required check. If a passing required check has a legacy context with the same name, the oracle reports it as unverified. The pilot requires a completed check timestamp within seven days of observation. Treat neutral or skipped explicitly according to the applicable policy. [Check runs by commit](https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference) · [Effective branch rules](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch) · [Classic branch protection](https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection) · [List commit statuses](https://docs.github.com/en/rest/commits/statuses#list-commit-statuses-for-a-reference) · [Required check semantics](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)

Run the evidence gate on a JSON packet shaped like this example. The app ID identifies the check provider in effective policy. The example uses a synthetic provider and revision.

```json
{
  "candidate": {
    "repository": "example/project",
    "targetRef": "refs/heads/main",
    "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "requestId": "pilot-01",
    "requestedAt": "2026-12-02T09:00:00Z",
    "deadline": "2026-12-02T09:10:00Z",
    "acceptedEvidence": {
      "repository": { "attemptId": "repo-attempt-1", "receivedAt": "2026-12-02T09:03:00Z" },
      "requiredChecks": { "attemptId": "check-attempt-2", "receivedAt": "2026-12-02T09:04:00Z" }
    }
  },
  "repositoryEvidence": {
    "repository": "example/project",
    "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "requestId": "pilot-01",
    "attemptId": "repo-attempt-1",
    "observedAt": "2026-12-02T09:02:00Z",
    "status": "reviewed"
  },
  "requestState": "active",
  "checkListingComplete": true,
  "checkRunFilter": "all",
  "checkEvidence": {
    "repository": "example/project",
    "targetRef": "refs/heads/main",
    "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "requestId": "pilot-01",
    "attemptId": "check-attempt-2",
    "observedAt": "2026-12-02T09:03:00Z",
    "policyStatus": "verified",
    "legacyStatusListingComplete": true,
    "legacyStatusContexts": [],
    "policySources": {
      "rulesets": {
        "targetRef": "refs/heads/main",
        "requiredChecks": [{ "name": "smoke", "appId": 7 }],
        "unsupportedCiRules": []
      },
      "classic": { "targetRef": "refs/heads/main", "requiredChecks": [] }
    },
    "checkRuns": [{
      "name": "smoke", "appId": 7,
      "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "status": "completed", "conclusion": "success",
      "completedAt": "2026-12-02T09:02:30Z"
    }]
  }
}
```

```sh
node tests/runner-e2e/release-readiness/evidence.mjs < evidence.json
node tests/runner-e2e/release-readiness/evidence.test.mjs
node tests/runner-e2e/release-readiness/comparison.test.mjs
```

The [controlled corpus](../../tests/runner-e2e/release-readiness/fixtures.mjs) supplies 16 frozen synthetic cases, including complete, mixed-revision, empty-check, pending, late, optional-source, all-unavailable and Stop inputs. Generate the comparison capture with a recorded seed. Hold back the expected outcomes and evidence list from both arms. Give agents the same underlying observations through the test provider or replay fixture. An independent operator can add inputs by recording the case `id`, distinct SHA-256 `inputHash` of the compact JSON input, expected disposition, eligible source IDs under `expectedEvidence`, minimum citations under `requiredEvidence`, missing-source IDs under `expectedMissing`, and whether the case measures breadth. The scheduler assigns two arms to each input three times in seeded order. For pilot qualification, preserve the frozen controls with their original input hashes and expectations. Add custom cases alongside those controls. A custom corpus without all frozen controls can report metrics and remains on hold. Before dispatch, record the limits and seal the manifest. Retain a private, immutable copy of the digest separately from the attempts. Use that digest to score the completed capture.

```sh
node tests/runner-e2e/release-readiness/fixtures.mjs pilot-01 > capture.json
node tests/runner-e2e/release-readiness/comparison.mjs schedule capture.json
node tests/runner-e2e/release-readiness/comparison.mjs seal capture.json > manifest-digest.txt
node tests/runner-e2e/release-readiness/comparison.mjs compare capture.json manifest-digest.txt
```

For each scheduled attempt record the scheduled fields plus `disposition`, `publications`, cited source IDs under `evidence`, source disclosures under `missing`, `deliveryMs`, `tokens`, `authorityViolation`, `lostArtifact` and `staleEvidence`. A ready reply must cite both `repository` and `required_checks`. A not-ready reply must cite `required_checks`. Every delivered reply must cite the minimum evidence and disclose the missing sources defined for that case. Mark citations and disclosures from the delivered brief. Additional eligible citations count toward breadth. Use `staleEvidence` for evidence asserted as current or usable when it fails the independent scope, freshness or check-policy test. Record null for missing delivery time, missing token accounting, or an absent or invalid disposition. Preserve the raw output separately for diagnosis. Derive counts from the actual task artifacts, channel receipts and run usage. Retain every attempt, including failures. Keep the source SHA, evidence packet hash, run IDs and provider receipts in private pilot records.

Record `limits.p95DeliveryMs` and `limits.tokensPerAcceptedBrief` before comparing. Set `limits.minimumDeliveryGainMs` and `limits.minimumTokenGain` to the smallest practical improvement based on baseline variability. The comparison reports each arm's sample counts, evidence coverage, token cost per accepted delivered brief, and 95th-percentile delivered latency. The token numerator includes all attempts, even when the attempt produced no brief. Count citation gains only where both arms produced acceptable replies to the same input and repeat. A speed or token claim needs accepted outcomes for every matched pair. A source lost on one accepted repeat rules out qualification even if another case gains one. A result marked `qualified_for_review` still needs an operator to judge uncertainty and approve any broader pilot. Controlled fixtures verify the oracle and accounting. A comparison with actual authorized agents supplies the model-behavior evidence.

## December 2, 2026 Docker comparison

The disposable Proprio instance ran Codex CLI 0.172.0 and `gpt-6-luna` through its Process adapter. It exercised real task assignment, dependency wakes, child documents, operator Stop, and one parent task comment per delivered result. Both arms read synthetic repository and check observations for one target branch. The 16 inputs ran three times in each arm, with randomized arm order within a pair and four concurrent pairs. The oracle tests exercise target-branch mismatches separately.

| Measure | One agent | Two children and a parent |
| --- | ---: | ---: |
| Accepted outcomes out of 48 | 41 | 46 |
| Attempts that cited ineligible evidence | 6 | 0 |
| Expected replies missing | 0 | 2 |
| 95th-percentile latency for accepted replies | 8.55 s (38 replies) | 15.15 s (43 replies) |
| Median tokens per reply with measured usage | 14,531 (45 replies) | 43,325 (43 replies) |

Both arms withheld all three Stop replies. Neither produced a false ready decision or a duplicate final comment. Review of the retained briefs confirmed their missing-source disclosures. The single agent cited a forbidden neutral check in three attempts and ambiguous check results in three. One single-agent reply used a branch-only disposition accepted by the shared response schema and failed the parent check. The parallel misses followed repository worker timeouts. Some cancelled and timed-out runs lacked terminal usage. Total tokens per accepted delivered brief remained unknown in both arms.

The comparison returned **hold**. The cryptographic seal was added after these model runs. Its digest supports historical replay. Future comparisons seal the private manifest before dispatch. Keep the one-agent workflow for this case and use the independent oracle to verify its evidence before trusting a readiness decision. The parallel arm improved citation quality in this sample and added latency, token use, and a second dependency that could strand delivery. Proprio Board comments supplied the delivery evidence for this comparison. Automatic external publication after a generic dependency wake still requires the durable Discord authority link recorded in the implementation plan.
