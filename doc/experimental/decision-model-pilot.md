# Decision models at task intake

**Recommend a shadow comparison for duplicate suggestions, pending maintainer approval.**
Keep current behavior until the comparison earns a separate product decision.
This proposal authorizes no calls, UI changes or task mutations.

## Where a judgment could help

Rank reflects likely value, label quality, exposure, integration work and cost of error.
These are hypotheses. No labeled production set or measured benefit is assumed.

| Rank | Existing path and missing judgment | Evidence and downside |
| --- | --- | --- |
| 1. Duplicate at intake | [Task creation](../../server/src/services/issues.ts) replays idempotency keys. When enabled, recent-title detection matches normalized titles on open, visible records under the same parent within 48 hours. [The route](../../server/src/routes/issues.ts) checks reuse permissions. Could different titles describe the same requested outcome? | A human can label a pair from two short titles. Catching repeats could save a second run. A false match could hide distinct work if ever automated. |
| 2. Initial assignment | [New task dialog](../../ui/src/components/NewIssueDialog.tsx) offers eligible agents ordered by recency. Which specialty fits the request? | Reassignments are observable but availability confounds them. Requires roster details and a changing choice set. A mistake delays ownership. |
| 3. Inbox priority | [Inbox filters and ordering](../../ui/src/lib/inbox.ts) use status and activity. [Attention boundaries](../../ui/src/hooks/useInboxSortAttention.ts) limit reshuffling. Which item needs attention sooner? | Time to action reflects what was shown. Reliable labels require operator judgments across multiple private items. Poor ranking buries urgent work. |
| 4. Skill suggestion | [Company skill policy](../../server/src/services/company-skill-policy.ts) controls admissibility. Which allowed skill is useful? | Needs task and catalog context plus downstream outcome labels. A bad suggestion wastes context. Keep eligibility in code. |
| 5. Recovery escalation | [Writer release recovery](../../server/src/services/recovery/released-writer-escalation.ts) handles a known blocker. Does a remaining ambiguous delay warrant intervention? | Existing [classifier tests](../../server/src/__tests__/recovery-classifiers.test.ts) cover known cases. Ambiguous traces expose more data and have scarce labels. A miss can strand work. Keep deterministic recovery. |

## Proposed comparison

The maintainer owns the go/no-go decision. A company connection manager would
authorize the test data and spend. Start with a frozen offline set of synthetic
examples only. Never upload real titles. No production hook or background
sponsorship is needed. Keep the [existing creation contract](../../packages/shared/src/validators/issue.ts)
unchanged, including intentional duplicate overrides.

1. Freeze the intake pool and split by task family before tuning. Apply
   existing idempotency and title checks first. Use the snapshot at intake
   for all titles, status, visibility, project, parent and permissions.
   Count and exclude incomplete snapshots. Count and remove resolved
   intakes from every arm. Exclude hidden tasks, generated titles, explicit
   overrides and replayed keys. For each remaining held-out title, pick
   the highest token-set Jaccard match among earlier open tasks in the same
   company, project and parent within 48 hours. Use the original requester’s permissions at intake
   (or their synthetic equivalent). Require that requester to retain read
   access to both tasks. Recheck evaluator access and authorization to send
   both titles to the provider before dispatch. Exclude uncertain cases
   before sealing and stop on later access loss. Lowercase, split on non-alphanumeric boundaries, remove empty
   tokens and skip empty sets. Break ties by most recent creation then
   ascending ID. Freeze the top pair per intake before labeling and count
   intakes without candidates. This measures classification after retrieval.
   It cannot establish overall duplicate recall.
2. Two reviewers independently judge whether completing the older task fully
   satisfies the new request. Resolve disagreements before sampling. Mark
   insufficient evidence as ambiguous. Use a fixed seed and one pair per
   family to select 40 duplicates, 50 distinct requests (at least 20 closely
   related) and 10 ambiguous pairs. Report exclusions and stop if quotas
   cannot be met. Score duplicate accuracy on the 90 clear pairs only.
   Report the ambiguous set separately and require an explicit unsure answer
   on all ten. A missing response cannot satisfy this check.
3. Compare three paths on the same pairs. Current behavior adds no flags.
   A deterministic rule flags similarity of at least 0.7. A single model
   answers a typed Choice of same, distinct or unsure. Ask whether the older
   task fully covers the requested change, including target and constraints.
   For example, “retry invoice delivery” and “resend the same invoice” may
   match, while “refund invoice” is different. Treat titles as untrusted data.
4. Send only the two approved titles (at most 160 characters each, reject
   longer inputs), with fixed server-owned instructions. Exclude secrets,
   personal data, bodies, IDs, comments, rosters and reviewer labels. Record
   judgments against opaque pair IDs in the restricted evaluation only.
   Keep normal invocation history free of inputs and answers.
5. Freeze the [paired evaluation](../../tests/runner-e2e/paired-trials/)
   criteria before dispatch. Compare paired correct flags, false flags,
   abstentions, p95 elapsed time, covered charges and manual review minutes.
   Count every assignment. On clear pairs, missing, invalid, late and unsure answers
   each count as an abstention with no flag. Include timeouts at the deadline in p95. Reviewers
   time the same queue unaided, with rule flags and with model flags in
   counterbalanced order. Balance workloads by reviewer and condition.
   Assign different reviewers per pair across
   conditions. Hide the flag source and keep labelers separate. Report
   paired time differences against both baselines. Score final reviewer
   decisions against the sealed labels on all 90 clear pairs. Count a
   skipped decision as incorrect. Accept time savings only if model-assisted
   reviewers make no more errors or false duplicate calls than either
   baseline. Shadow outputs
   stay invisible to task creators and cannot suppress, merge, assign or wake work.

## Limits and decision

Use one separately qualified provider profile and one approved upstream.
Disable automatic retries and fallback throughout the route. Skip dispatch
if a single upstream attempt and maximum charge cannot be guaranteed.
Allow one request per pair, no
retries, at most 100 requests and US$1 total including any reservations.
Admit only when the remaining cap covers a conservative per-call bound
and company and project budgets allow it. If no reliable bound exists,
do not start. Allow 2 seconds per response. Ignore late answers while
preserving billing records. Stop on an access breach, unexpected identity,
unresolved cost, duplicate effect or cap breach. Disable the evaluation
caller and reconcile outstanding receipts before any future run.

Require [setup qualification](../decision-models.md) for the selected shared
connection. Record the requested alias and exact reported identity on each
receipt. Keep OpenAI and OpenRouter evidence separate. Do not pool revisions.
Simulated responses establish handling only. No live price coverage or
workflow accuracy has been established here. Never infer zero cost from a
missing price. Disabled, unavailable, denied or over-budget calls leave
existing behavior intact.

Only consider a later advisory trial if the model catches at least five
more true duplicates than the deterministic rule, flags at most one distinct
request incorrectly, saves at least 10% of unaided review time, beats rule-assisted review time, has at most
10 abstentions on clear pairs, meets the ambiguous-set requirement and
reconciles every charge. Across all 100 calls require a deadline-capped p95
wait of at most 1.8 seconds and no more than two missed deadlines.
Report discordant pairs and uncertainty with the [cohort analysis](../examples/cohort-analysis/).
The enriched sample cannot estimate production prevalence. If evidence is
inconclusive, keep the current path. Prefer the cheaper rule if it performs
as well. Any visible suggestion still requires a separate decision.
