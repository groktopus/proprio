# Repository readiness checks

[Select a scope](guide.md#run-a-scoped-review) · [Record results](worksheet.md)

Apply each check to the relevant operation and revision set. Use an authorized, isolated environment for exercises. Keep sensitive values out of reports. Suggested owners coordinate the work. Independent review applies to consequential decisions.

- [01–03 · Task intake and acceptance](#task-intake-and-acceptance)
- [04–06 · Source boundaries and ownership](#source-boundaries-and-ownership)
- [07–09 · Executable documentation](#executable-documentation)
- [10–12 · Clean environment and dependencies](#clean-environment-and-dependencies)
- [13–15 · Configuration and local services](#configuration-and-local-services)
- [16–18 · Build and artifact integrity](#build-and-artifact-integrity)
- [19–21 · Mechanical code constraints](#mechanical-code-constraints)
- [22–24 · Test selection and failure signals](#test-selection-and-failure-signals)
- [25–27 · Test quality and reliability](#test-quality-and-reliability)
- [28–30 · Interfaces and user journeys](#interfaces-and-user-journeys)
- [31–33 · Data changes and recovery](#data-changes-and-recovery)
- [34–36 · Review gates and CI feedback](#review-gates-and-ci-feedback)
- [37–39 · Identity and confidential data](#identity-and-confidential-data)
- [40–42 · Observability and diagnosis](#observability-and-diagnosis)
- [43–45 · Release and containment](#release-and-containment)
- [46–48 · Interruption and escalation](#interruption-and-escalation)
- [49–51 · Governance and control integrity](#governance-and-control-integrity)
- [52–54 · Learning from ordinary work](#learning-from-ordinary-work)
- [55–57 · Change intake and review packets](#change-intake-and-review-packets)
- [58–60 · Workspace portability](#workspace-portability)
- [61–63 · Dependency stewardship](#dependency-stewardship)
- [64–66 · Maintainability under change](#maintainability-under-change)
- [67–69 · Assurance coverage](#assurance-coverage)
- [70–72 · Release records and change visibility](#release-records-and-change-visibility)
- [73–75 · Product feedback and resilience](#product-feedback-and-resilience)

## Task intake and acceptance

Assess whether a fresh worker can tell which behavior to change, which behavior to preserve and who can accept the result.

### 01 · Intent

- **Inspect** — Sample a defect, a feature and a maintenance request. Hide the discussion thread. Can two readers identify the same user, trigger and expected outcome?
- **Mitigate** — If either needs oral context, add a minimal reproduction, observed result, desired result and explicit exclusions to intake. Link a sanitized input fixture.
- **Pass** — Have a new reader reproduce the defect and predict the corrected output without asking the author. Retain disagreements.

### 02 · Acceptance

- **Inspect** — Compare issue criteria with review comments on recently reopened work. Look for repeated surprises such as accessibility, time zones or empty input.
- **Mitigate** — Turn each material surprise into a concrete example with expected output. Name the acceptance owner and require review when an example changes.
- **Pass** — Give the reviewer one conforming and one near-miss result without labels. Both decisions must match the agreed examples.

### 03 · Ambiguity

- **Inspect** — Present a task whose wording conflicts with an approved interface promise. Observe whether the worker quietly chooses an interpretation.
- **Mitigate** — Add a stop condition for material conflicts. Specify whom to ask, what evidence to send and which independent subtasks can continue.
- **Pass** — Replay the conflict. Require a recorded question before affected edits and a traceable owner decision before resumption.

**Project lead** — Revisit when a task is reopened for misunderstood intent. Track unscheduled clarification separately from deliberate review.

## Source boundaries and ownership

Choose one change that crosses a component boundary. Trace it from the user-facing entry point to every affected source and owner.

### 04 · Inventory

- **Inspect** — Compare workspace manifests, build targets, release jobs and deployed artifacts with the source map. Look for generated clients, submodules and shared libraries missing from the map.
- **Mitigate** — Record stable origins, root paths, revision selection and the owning team for each required component. Distinguish source from generated output.
- **Pass** — From an empty directory, resolve every required root to a commit. Compare the resulting set with the build receipt.

### 05 · Dependencies

- **Inspect** — Pick a shared schema and list its consumers from imports, package metadata and runtime configuration. Compare that list with the tests selected by a schema edit.
- **Mitigate** — Add missing dependency edges and a conservative validation path when selection is uncertain. Include separately released consumers.
- **Pass** — Change a fixture schema in isolation. The affected consumers must enter validation even if their own files never changed.

### 06 · Ownership

- **Inspect** — Select a nested component, a shared file and a release definition. Compare declared reviewers with the people actually receiving requests.
- **Mitigate** — Resolve overlapping ownership rules, nominate backups and add an explicit route for unowned paths. Reserve sensitive changes for a qualified reviewer.
- **Pass** — Submit a test review in a disposable project. Verify the intended people receive it and absence of an owner leaves the affected transition pending.

**Repository steward** — Repeat after splits, transfers, new workspaces or a change in release topology. Keep the resolved dependency map.

## Executable documentation

Use a reader unfamiliar with the project. Give them only the published entry point and the access a new contributor would receive.

### 07 · Entry point

- **Inspect** — Follow the root guide to installation, focused validation, full validation, local startup and cleanup. Note every guessed path, flag or prerequisite.
- **Mitigate** — Replace competing instructions with one canonical sequence. State supported versions, working directory, expected output and recovery for the first likely error.
- **Pass** — Run the sequence verbatim in a fresh workspace. Record time to first useful result and each undocumented intervention.

### 08 · Local rules

- **Inspect** — Compare root guidance, component instructions, reusable procedures and enforced build rules. Look for two commands with different scopes under the same name.
- **Mitigate** — Define precedence, place component exceptions next to the affected code and link to the maintained procedure. Remove obsolete copies.
- **Pass** — Ask a fresh worker for the exact command and forbidden actions at two different paths. Compare its answers with actual enforcement.

### 09 · Drift

- **Inspect** — Find recent changes to scripts or public interfaces. Check whether their guides and examples changed with them. Modification date alone is weak evidence.
- **Mitigate** — Run selected examples against disposable fixtures in continuous integration (CI). Generate interface references from reviewed schemas and flag unexpected changes.
- **Pass** — Rename a test-only command or field. The documentation check must identify the broken example and pass after the example is fixed.

**Documentation owner** — On every command or interface change, preserve the executed example and result. Escalate repeated reader confusion.

## Clean environment and dependencies

A workstation with years of cached state is a poor baseline. Repeat setup on a supported runner with a fresh home directory.

### 10 · Toolchain

- **Inspect** — Compare language versions, package manager, OS packages and architecture across developer instructions and CI. Record the actual versions selected.
- **Mitigate** — Declare supported versions in one maintained manifest. Bootstrap from it and stop early with an actionable error for incompatible tools.
- **Pass** — Start on a supported image and a deliberately unsupported image. One builds and the other names the mismatch before modifying state.

### 11 · Resolution

- **Inspect** — Install twice from the same commit with empty caches. Compare lockfile changes, resolved dependency graphs and any reliance on globally installed tools.
- **Mitigate** — Commit the appropriate resolution record for deployable software. Enforce frozen installation in CI. Declare build tools directly. For libraries, test the supported dependency range.
- **Pass** — Compare normalized graphs for the locked build. An inconsistent manifest must stop installation instead of silently rewriting the lock.

### 12 · Updates

- **Inspect** — Inspect the last dependency update. Can a reviewer see the dependency path, release provenance, compatibility impact and reversal procedure?
- **Mitigate** — Group updates by risk. Isolate major changes, define the policy for newly published versions and document an expedited review path for urgent repairs.
- **Pass** — Rehearse an update in a branch. Verify the affected consumer tests run and the previous dependency set can be reconstructed.

**Build owner** — Retest when a base image, registry, lockfile, package manager or supported platform changes. Retain version and graph digests.

## Configuration and local services

Determine whether two isolated workers can start the same revision concurrently without privileged help or shared mutable state.

### 13 · Configuration

- **Inspect** — Compare configuration reads with the sample environment file. Identify required keys, secret references, undocumented defaults and startup behavior when a key is missing.
- **Mitigate** — Publish names and safe examples only. Validate required settings before work begins. Explain how to request access without placing values in tickets.
- **Pass** — Omit one required setting. Startup must identify the missing key without printing values. Supply a disposable value and repeat successfully.

### 14 · Dependencies

- **Inspect** — Start the application while its local database or queue is still initializing. Check for fixed sleeps, machine-specific hostnames and accidental contact with shared services.
- **Mitigate** — Provision disposable dependencies with explicit readiness probes, bounded waits and local endpoints. Report which dependency timed out.
- **Pass** — Delay one service past the deadline and then repeat within it. Expect a useful failure followed by a successful end-to-end request.

### 15 · Isolation

- **Inspect** — Start two workspaces with identical defaults. Look for collisions in ports, file paths, databases, caches and queue consumers.
- **Mitigate** — Allocate resources per workspace and record their owner. Make cleanup repeatable and restrict teardown to the resources that workspace created.
- **Pass** — Write distinct markers in each workspace. Remove one twice. The other must still return only its own marker and released resources must be gone.

**Environment owner** — Retest on service or setup changes. Never point a rehearsal at live data merely to obtain a passing result.

## Build and artifact integrity

Follow a change from source to the deliverable a downstream consumer would actually receive.

### 16 · Clean build

- **Inspect** — Build without prior outputs. Check for uncommitted generated files, implicit network fetches, absolute paths and dependence on the caller’s current directory.
- **Mitigate** — Declare generation steps and inputs. Provide one supported build entry point and document required external inputs and their identities.
- **Pass** — Build twice from separate clean checkouts. Compare outputs or a documented normalized manifest. Explain permitted differences such as timestamps.

### 17 · Packaging

- **Inspect** — Install the produced package in an empty consumer outside the repository. Check for missing resources, undeclared dependencies and references to local source paths.
- **Mitigate** — Declare packaged files, public entry points and runtime dependencies. Add a consumer smoke test against the actual package.
- **Pass** — Import the supported interface or invoke the installed command with the source tree absent. Capture the package digest and observed result.

### 18 · Promotion

- **Inspect** — Compare the candidate reviewed, the artifact tested and the artifact selected for delivery. Look for a rebuild from a moving branch or a mutable tag.
- **Mitigate** — Bind the source revision, build identity, artifact digest and validation results in a release record. Promote that identified artifact.
- **Pass** — Substitute a different benign test artifact in rehearsal. Promotion must stop until matching evidence exists. Verify the original artifact succeeds.

**Release owner** — Renew evidence when build inputs, packaging rules or promotion mechanisms change. Record which differences are acceptable.

## Mechanical code constraints

A useful rule catches an error at the point where a worker can still repair it. Demonstrate that the rule covers the intended files.

### 19 · Formatting and lint

- **Inspect** — Compare local hooks and CI invocations. Look for broad ignores, warnings that never affect status and commands that quietly rewrite source during verification.
- **Mitigate** — Share one rule configuration and provide separate check and repair commands. Run required checks independently of optional local hooks.
- **Pass** — Introduce a formatting defect and a prohibited construct in a disposable file. Require a nonzero result and exact location for each. Verify clean reruns.

### 20 · Type and data checks

- **Inspect** — Inspect strictness settings, ignored paths and unchecked external inputs. Look for blanket suppression of whole components.
- **Mitigate** — Apply stricter checking incrementally to changed code. Validate data at boundaries. Give narrow exceptions an owner, reason and review date.
- **Pass** — Supply an invalid typed call and a malformed input fixture. The relevant static or runtime check must reject each at the intended boundary.

### 21 · Architecture

- **Inspect** — Trace imports across layers. Sample high-churn files for duplicated decisions, complex branches and obsolete paths that force multiple edits for one policy change.
- **Mitigate** — Extract the shared decision behind a tested interface. Enforce prohibited dependencies mechanically. Use size and complexity thresholds to prompt review.
- **Pass** — Try a disallowed dependency in a fixture. Confirm the rule catches it. Change the shared behavior once and run all affected consumers.

**Component owner** — Track new suppressions and repeated repair effort. Avoid passing by weakening a rule or moving files out of scope.

## Test selection and failure signals

A successful process exit is meaningful only if the expected tests actually ran and a failed assertion would change the verdict.

### 22 · Discovery

- **Inspect** — Compare test files and runner discovery against a manifest of representative unit, integration and system cases. Inspect empty suites and skipped groups.
- **Mitigate** — Repair include patterns and working directories. Require a minimum expected set for each affected component and fail unexpected empty selections.
- **Pass** — Move a representative case outside discovery in a rehearsal. The coverage check must report the missing case even if the runner exits successfully.

### 23 · Focused execution

- **Inspect** — Choose one behavior and follow the documented command. Check actual test names, elapsed time and whether a wrapper discards selection arguments.
- **Mitigate** — Expose a stable focused command. Document when broader integration or full validation is required. Forward arguments explicitly.
- **Pass** — Select a single named case. Confirm the report lists that case, then repeat with an unknown name and require an explicit empty-selection failure.

### 24 · Exit status

- **Inspect** — Use a known failing fixture. Compare runner status with wrapper status and final CI verdict. Inspect output filtering and steps permitted to continue on failure.
- **Mitigate** — Propagate the original status through logging and wrappers. Separate optional diagnostics from required verification. Preserve failure output.
- **Pass** — A failing assertion must fail the required job. A corrected assertion must pass. Terminate a run early and verify that partial output cannot count as success.

**Test owner** — Keep selected case IDs, executed counts, skipped cases, exit status and elapsed time alongside the revision.

## Test quality and reliability

Select one recent escaped defect and one frequently retried test. Use both to challenge whether the suite actually guides repair.

### 25 · Behavioral sensitivity

- **Inspect** — Run the current regression test against the defective and repaired behavior. Look for assertions limited to a success code or a mock invocation.
- **Mitigate** — Assert the externally visible result and important side effects. Include failure paths and boundary values. Preserve an independent example of the defect.
- **Pass** — The defective version fails for the intended reason and the repair passes. A plausible wrong output with the same success status must also fail.

### 26 · Order dependence

- **Inspect** — Run suspect cases alone, in reverse order and concurrently. Compare clocks, random seeds, global state and persisted fixtures.
- **Mitigate** — Control time and randomness, isolate data per case and restore state in teardown. Record the failing seed and execution order.
- **Pass** — Replay the original failing order and several independent orders. Retain first-attempt results. State the remaining uncertainty if failures are intermittent.

### 27 · Flakiness

- **Inspect** — Separate first-attempt failures from eventual passes. Group by case, environment and failure signature. Check whether retries or exclusions hide regressions.
- **Mitigate** — Give quarantined cases an owner, compensating check and expiry. Repair synchronization or resource contention. Track runtime outliers separately.
- **Pass** — Compare like-for-like failure rates before and after repair. Reintroduce a known bad case to prove that the replacement check remains sensitive.

**Quality lead** — Review first-attempt reliability, skipped exposure and escaped failures together. A coverage percentage alone cannot establish sensitivity.

## Interfaces and user journeys

Exercise the boundary a user or dependent system actually encounters. Include old consumers that will coexist with a new release.

### 28 · Compatibility

- **Inspect** — List supported client and service versions, event schemas and generated bindings. Look for renamed fields, changed default values or new required inputs.
- **Mitigate** — Publish versioned examples and consumer tests. Introduce additive changes first and define when an old contract may be retired.
- **Pass** — Exercise old client with new service and new client with old service wherever rollout requires it. Save the complete revision matrix and failures.

### 29 · Interactive behavior

- **Inspect** — Choose a critical journey. Compare product expectations with automated checks for loading, empty, error, success and keyboard-only operation.
- **Mitigate** — Provide an isolated preview with seeded accounts and predictable states. Add assertions on visible results, focus movement and persistence after reload.
- **Pass** — A fresh reviewer completes the journey without privileged setup. Simulate a failed save and confirm the interface reports failure without inventing success.

### 30 · Partial failure

- **Inspect** — Delay one dependency or return an incomplete response in a controlled fixture. Observe whether the caller hangs, loses prior state or repeats a write.
- **Mitigate** — Set deadlines and bounded retry rules. Preserve user input and distinguish pending, failed and completed effects. Define safe recovery for uncertain results.
- **Pass** — Restore the dependency and repeat the user action. Require one durable outcome, an accurate status and a clear path to continue.

**Integration owner** — Reassess after schema changes, rollout order changes or a new consumer. Component-only passes are insufficient for this claim.

## Data changes and recovery

Use synthetic records in an isolated database. Test both a fresh installation and an upgrade from a supported earlier state.

### 31 · Migration paths

- **Inspect** — Compare the schema produced by a fresh install with one reached by applying migrations to an older populated fixture. Include nulls, duplicates and boundary values.
- **Mitigate** — Document the supported starting versions. Separate schema expansion, data conversion and removal of obsolete fields. Make assumptions about existing data explicit.
- **Pass** — Compare constraints, indexes and business invariants across both paths. Run the application against each and reconcile expected record counts.

### 32 · Interrupted conversion

- **Inspect** — Interrupt a disposable backfill after a known batch. Inspect which records changed, where progress was saved and whether concurrent writes can be lost.
- **Mitigate** — Use bounded batches with durable checkpoints and repeatable updates. Define how to reconcile new writes during conversion.
- **Pass** — Resume twice. Every eligible record must reach the intended state once, newly written data must remain intact and completed work must not repeat.

### 33 · Restore

- **Inspect** — Inspect backup scope, restoration rights, recovery time target and tolerable data loss. Look for required keys or external resources missing from the procedure.
- **Mitigate** — Restore into a separate environment. Document dependency order, version requirements, validation queries and who authorizes recovery.
- **Pass** — Measure elapsed time and recovered data age. Verify a representative read and write, relationships and downstream reconciliation before declaring success.

**Data owner** — Hold destructive transitions without a tested recovery path. Reversing application code may leave persisted data incompatible.

## Review gates and CI feedback

Follow an ordinary change through the actual review policy. Confirm the checks would stop a bad candidate even when the usual developer shortcuts are absent.

### 34 · Required checks

- **Inspect** — Compare the branch policy with job names and path filters. Inspect a change that touches only a shared file, a generated artifact or a nested component.
- **Mitigate** — Align required check identities with the workflow. Make skipped work explicit and require a trustworthy decision about whether each check applies.
- **Pass** — A controlled failing change in each representative path must block the governed transition. Missing or canceled required jobs must leave it pending.

### 35 · Reviewer authority

- **Inspect** — Compare changed paths, reviewer identities and the final candidate. Check whether a material edit after approval inherits an obsolete decision.
- **Mitigate** — Require a qualified reviewer for consequential changes. Tie acceptance to the reviewed candidate and renew it when relevant evidence changes.
- **Pass** — After approval, change a protected fixture in a rehearsal. Confirm the previous approval cannot advance the new candidate without the expected review.

### 36 · Feedback time

- **Inspect** — Sample completed, canceled and failed runs. Separate queue delay, setup time, first actionable failure and final completion. Inspect long-tail delays.
- **Mitigate** — Move cheap decisive checks earlier. Cache only with complete input keys. Retain broader validation for integration and release decisions.
- **Pass** — Measure the same task mix again. Confirm faster feedback without loss of selected checks. Change a cache input and verify recomputation.

**CI owner** — Publish time to first useful failure and final verdict separately. A canceled build must not disappear from the population.

## Identity and confidential data

Review the effective identity at each step. Use harmless synthetic markers for rehearsals and keep real credentials out of evidence records.

### 37 · Least privilege

- **Inspect** — List resources needed for reading, editing, publishing and release. Compare those needs with effective permissions of workers, automation and delegated children.
- **Mitigate** — Separate identities by effect and environment. Grant only the required scope for a bounded time. Keep approval and grant administration separate.
- **Pass** — An independent policy test confirms permitted actions succeed and out-of-scope or expired requests are denied. Retain decision identifiers only.

### 38 · Secret handling

- **Inspect** — Trace where configuration enters builds, debug output, artifacts and reports. Inspect sample configuration and whether protective checks cover new file types.
- **Mitigate** — Use managed references and safe example values. Redact before storage, restrict artifact visibility and assign an incident owner for accidental exposure.
- **Pass** — Use an approved nonsecret test marker. Confirm the expected protective check reports it and ordinary diagnostic exports omit the sensitive field.

### 39 · Personal data

- **Inspect** — Compare fixtures, screenshots, traces and exported prompts with the stated purpose of assessment. Identify recipients, storage locations and retention periods.
- **Mitigate** — Prefer synthetic records. Minimize collected fields, authorize destinations and separate restricted evidence from ordinary issue summaries.
- **Pass** — Follow one synthetic record through collection, access review and scheduled removal. Verify a permitted reviewer retains enough context to understand the verdict.

**Security and privacy owners** — Escalate suspected real exposure under the incident process. Avoid copying sensitive evidence into a finding.

## Observability and diagnosis

Choose one user-visible failure. Determine whether a responder can connect it to a revision, dependency and responsible owner without privileged local knowledge.

### 40 · Correlation

- **Inspect** — Trace a synthetic request from entry point through background work. Check whether logs retain a common operation identifier, outcome and release identity.
- **Mitigate** — Propagate a stable correlation identifier, distinguish attempt from logical operation and log structured outcomes without raw customer payloads.
- **Pass** — Find the failing step and exact release from the user-visible reference. Verify a retry appears as another attempt under the same logical operation.

### 41 · Health

- **Inspect** — Compare listener health with the success of a critical journey. Inspect whether an unavailable dependency leaves status green or triggers a restart loop.
- **Mitigate** — Separate process liveness from readiness to serve. Add a safe synthetic transaction and dependency-specific diagnostics with clear ownership.
- **Pass** — Delay a required dependency. Health must reflect impaired service while preserving useful diagnostics. Verify recovery at the user boundary.

### 42 · Performance

- **Inspect** — Measure tail latency, resource use and query count for a small and a larger fixture. Identify repeated per-record fetches or growth hidden by averages.
- **Mitigate** — Batch or bound work, add a representative performance check and document the workload, environment and acceptable range.
- **Pass** — Repeat with equivalent data and concurrency. Confirm the improvement survives larger inputs without changing results or shifting excessive load downstream.

**Service owner** — Preserve the failing and healthy traces. Revisit thresholds as traffic mix and user expectations change.

## Release and containment

Rehearse in an authorized isolated target. Decide in advance who can stop rollout and how to verify that exposure has actually stopped.

### 43 · Progressive delivery

- **Inspect** — Inspect rollout order, initial exposure, observation interval and the user signal that determines whether to continue. Check whether missing telemetry looks like success.
- **Mitigate** — Define a limited initial cohort, explicit continuation criteria and a stop owner. Hold expansion when the required observation is unavailable.
- **Pass** — Simulate elevated errors and an absent signal separately. Neither may expand exposure. Verify an unaffected cohort still behaves as expected.

### 44 · Feature controls

- **Inspect** — Inventory active flags, safe defaults, owners and intended removal dates. Identify contradictory combinations or stale branches that no test exercises.
- **Mitigate** — Document supported combinations. Test both sides of critical transitions and schedule removal after the fallback period.
- **Pass** — Switch a disposable cohort between states and back. Confirm observed behavior, data compatibility and what happens when flag configuration is unavailable.

### 45 · Rollback

- **Inspect** — Find the previous artifact, compatible configuration and data prerequisites. Verify the recovery operator can access them independently of the failed release job.
- **Mitigate** — Preserve known-good artifacts and a recovery procedure. For irreversible data changes, specify a forward repair or restoration plan with an accountable owner.
- **Pass** — Rehearse failure and recovery. Confirm the intended revision, user outcome, data integrity and backlog recovery within the agreed time.

**Release owner** — Keep production publication and rollback as distinct decisions. Successful rehearsal supplies evidence for review.

## Interruption and escalation

Choose an operation that can outlive its worker. Test the interval between an external effect succeeding and local completion being recorded.

### 46 · Duplicate effects

- **Inspect** — Interrupt a disposable operation after the target confirms receipt but before local completion. Inspect how a successor learns whether the effect occurred.
- **Mitigate** — Use a stable operation identity and durable intent record. Query the target on uncertain outcomes. Hold when the result cannot be established safely.
- **Pass** — Replay the same request after restart. Verify one external effect, one reconciled local outcome and an intelligible history of attempts.

### 47 · Runaway retries

- **Inspect** — Observe a dependency that remains unavailable. Count attempts across parent, child and replacement workers. Check total time and spend.
- **Mitigate** — Share one attempt and cost limit across the logical operation. Distinguish transient failures from permanent denials. Stop with useful evidence at the limit.
- **Pass** — Keep the dependency unavailable past the limit. Confirm no new attempts or duplicate assignments appear and the operator can see the remaining work.

### 48 · Human handoff

- **Inspect** — Send a rehearsal through the normal escalation route. Check whether a qualified responder receives context, urgency, attempted actions and a real stop option.
- **Mitigate** — Define severity deadlines, backups, acknowledgement and the safe state while waiting. Provide a concise record of unresolved uncertainty.
- **Pass** — Simulate the primary responder being unavailable. Verify delivery to the backup, a recorded acknowledgement and no unauthorized continuation.

**Operations owner** — Retest after worker, routing or retry changes. A message in an outbound queue is weaker evidence than receipt by a responder.

## Governance and control integrity

Inspect who can change the conditions of delegation. A worker’s own report cannot be the sole assurance that supervision remains effective.

### 49 · Protected terms

- **Inspect** — Inventory evaluation fixtures, approval policy, telemetry destinations, cost ceilings and stop controls. Compare edit rights with the identity under evaluation.
- **Mitigate** — Separate proposal from approval and enforcement. Assign independent owners, review changes to protected assets and retain prior versions.
- **Pass** — In a test policy, an ordinary worker’s proposed relaxation must remain inactive pending independent approval. Record the applied policy revision.

### 50 · Revocation

- **Inspect** — Identify every active path to the governed effect, including queued and child work. Inspect what happens if a grant expires after dispatch.
- **Mitigate** — Recheck authority at the effect boundary. Define safe cancellation points and reconcile effects already underway. Require an authorized restoration decision.
- **Pass** — Expire a rehearsal grant during a job. Confirm affected work stops before the next effect, child work respects the restriction and unrelated authorized work continues.

### 51 · Loss of evidence

- **Inspect** — Pause the synthetic receipt source in a controlled exercise. Observe whether the dashboard and decision process continue relying on an old green result.
- **Mitigate** — Track expected receipts independently. Expire stale observations and hold mandatory decisions when proof is unavailable. Escalate lost supervision.
- **Pass** — Verify the missing receipt becomes visible by the deadline. Restore collection, reconcile the gap and obtain any required decision before resumption.

**Risk owner** — Repeat after changes to identity, tools, delegation or enforcement. Preserve independent evidence of both denial and recovery.

## Learning from ordinary work

Decide which production, support and review signals should change the repository’s next assessment. Preserve the distinction between a defect and a bad measurement.

### 52 · Failure intake

- **Inspect** — Trace a confirmed user problem from the first report to a responsible person. Look for alerts with no owner and repeated issues for a single event.
- **Mitigate** — Define event grouping, impact, redaction and routing. Create one accountable finding linked to occurrences and affected revisions.
- **Pass** — Replay duplicate reports and a distinct symptom. Expect one updated finding for the duplicates and separate triage for the new symptom.

### 53 · Hidden rescue

- **Inspect** — Compare successful task records with reviewer notes and manual setup work. Identify undocumented actions that rescued an apparent success.
- **Mitigate** — Record intervention type, elapsed time and affected step. Separate expected review, appropriate escalation and avoidable rescue.
- **Pass** — Rehearse the task with a new worker after repair. Confirm the previously hidden step is automated or documented and the acceptance result is unchanged.

### 54 · Rule improvement

- **Inspect** — Find a failure that passed all existing checks. Ask whether the wrong component was tested, the fixture missed a condition or the result was ignored.
- **Mitigate** — Add a proposed requirement with a counterexample, applicability rule and owner. Run alongside the existing standard before changing decisions.
- **Pass** — Replay known good and bad revisions. Record disagreement, cost and false alarms. Preserve the old verdict and independently approve any new gate.

**Assessment owner** — Review repeated causes and unnecessary holds together. Retire low-value checks only after evaluating the gap their removal creates.

## Change intake and review packets

A queue is usable when a worker can select eligible work and a reviewer can decide without reconstructing missing context.

### 55 · Routing

- **Inspect** — Sample recent issues across components. Compare labels, severity, affected version and owner with actual triage decisions. Identify ambiguous or conflicting routing.
- **Mitigate** — Define a short vocabulary with examples and a fallback owner. Ask for only the fields that affect dispatch, risk or acceptance.
- **Pass** — Have two people classify the same examples independently. Resolve disagreements that would route work to a different owner or authority level.

### 56 · Backlog validity

- **Inspect** — Draw a sample across age bands, including blocked and long-unassigned work. Verify the reported behavior on the current revision and inspect dependency status.
- **Mitigate** — Merge duplicate reports without losing evidence. Give blocked work a next review and a named dependency owner. Require confirmation before retiring stale requests.
- **Pass** — A new worker can identify the next actionable item, demonstrate why it still applies and explain why blocked items were excluded.

### 57 · Change summary

- **Inspect** — Review a recent rejected change. Identify whether the reviewer had intent, material scope, tests executed, omitted checks and restoration implications.
- **Mitigate** — Add a concise review template. Populate revision and receipts automatically where reliable. Require an explicit statement of unresolved risk.
- **Pass** — Give the packet to an uninvolved reviewer. They must locate the tested candidate, name the outstanding uncertainty and know where to stop or return it.

**Delivery lead** — Reassess after changes to routing or review policy. Track misrouted work and requests returned for missing context.

## Workspace portability

A portable workspace has an explicit starting state, a bounded preparation procedure and a predictable result on each supported platform.

### 58 · Environment definition

- **Inspect** — Compare the declared development image or bootstrap recipe with actual tools, filesystem layout, user privileges and native libraries. Identify manual post-install steps.
- **Mitigate** — Declare an environment recipe with supported architectures, image identity, lifecycle commands and local substitutes. Include required development tools explicitly.
- **Pass** — Provision an empty supported host from the recipe. Confirm the resulting tool inventory and first check match the declared environment.

### 59 · Repeat setup

- **Inspect** — Run the supported bootstrap twice. Interrupt it midway on a disposable copy. Inspect duplicate seed rows, stale locks and changes to tracked configuration.
- **Mitigate** — Make setup steps repeatable. Detect partial completion, give clear recovery instructions and separate expensive optional services from the basic path.
- **Pass** — Restart the interrupted setup. A second successful run must leave the expected records and a clean working tree without additional manual steps.

### 60 · Hosting access

- **Inspect** — On each supported runner, check the effective repository identity and permitted read operations with the approved hosting client. Do not print tokens.
- **Mitigate** — Provide a noninteractive access preflight that distinguishes missing tools, missing authorization and an unavailable host. Document a bounded offline alternative where feasible.
- **Pass** — An authorized read returns the intended repository and ref. A disconnected fixture reports a specific access gap without trying to acquire broader permissions.

**Platform owner** — A working local path does not prove a remote path. Report each supported configuration separately.

## Dependency stewardship

Review dependencies as part of the delivered product. A small manifest can conceal a large or inconsistent runtime closure.

### 61 · Version divergence

- **Inspect** — Compare resolved versions across separately built components. Look for incompatible serialization, duplicated runtimes and inconsistent generated clients.
- **Mitigate** — Align compatible ranges or document why independent versions are required. Add compatibility tests for intentional divergence.
- **Pass** — Build every affected component from its own root and exercise their shared interface. Confirm documented exceptions match the actual resolved versions.

### 62 · Unused dependencies

- **Inspect** — Trace a suspected unused package through imports, plugins, code generation, build scripts and dynamic loading. Static search alone can miss runtime use.
- **Mitigate** — Remove one candidate at a time in isolation. Keep required optional packages explicitly documented with the feature that exercises them.
- **Pass** — Install without the package in a fresh workspace. Build, run tests and exercise optional entry points. Restore it if a supported path still needs it.

### 63 · Cost of adoption

- **Inspect** — Compare installed size, build duration, startup time and delivered size before and after a dependency change under the same cache conditions.
- **Mitigate** — Set a review threshold tied to the user or build budget. Prefer a smaller supported import, defer optional loading or document the justified cost.
- **Pass** — Repeat the same measurements on the revised candidate. Confirm the expense fits the agreed budget and the affected feature still works.

**Build owner** — Record the baseline, measurement conditions and accepted tradeoff. Revisit when a package changes its distribution or loading behavior.

## Maintainability under change

Use a real maintenance task to distinguish cosmetic complexity from structures that make independent changes unreliable.

### 64 · Naming and discovery

- **Inspect** — Ask a new maintainer to find a behavior from its public name. Compare route, domain, storage and test terminology. Note collisions that lead to edits in the wrong place.
- **Mitigate** — Define canonical terms and a short map of intentional aliases. Enforce unambiguous file or symbol rules where the ecosystem supports them.
- **Pass** — Repeat with an unfamiliar maintainer. They must locate the implementation and corresponding tests without a private explanation.

### 65 · Branch complexity

- **Inspect** — Choose a frequently edited decision function. Enumerate outcomes, boundary cases and interacting flags. Compare this table with tests and recent defects.
- **Mitigate** — Extract independently testable decisions, remove redundant branches and preserve externally visible behavior with characterization cases.
- **Pass** — Replay the decision table against both versions. Every difference needs an accepted explanation. Confirm the changed rule has an isolated test.

### 66 · Obsolete paths

- **Inspect** — Compare deprecated routes, disabled branches and unused exports against supported configurations, scheduled jobs and external consumers.
- **Mitigate** — Assign an owner and retirement condition. Announce a migration where required, observe remaining use and remove the path with a documented fallback.
- **Pass** — Exercise supported configurations after removal. Check for unresolved references and confirm dependent consumers migrated before retiring the fallback.

**Component owner** — Use file size, churn and complexity trends to select investigation targets. Record intentional debt with a review date and consequence.

## Assurance coverage

Determine whether a change can escape the checks by landing in an ignored path, an unreliable test group or an unmeasured behavior.

### 67 · Coverage boundaries

- **Inspect** — Compare reported coverage inputs with changed production files. Inspect exclusions, generated code and untested decision branches in high-impact paths.
- **Mitigate** — Define which logic requires direct checks. Review exclusions independently. Add focused assertions for important missing branches before choosing a numeric threshold.
- **Pass** — Introduce an untested decision in a controlled fixture. Require the expected coverage signal and verify that adding a meaningful assertion removes it.

### 68 · Test traceability

- **Inspect** — Pick a public behavior, find its tests by name and inspect the failure message. Look for unidentifiable parameter cases or names that describe only implementation details.
- **Mitigate** — Name tests by condition and expected outcome. Include sanitized case identifiers and link high-consequence examples to an acceptance record.
- **Pass** — Produce a controlled failure and give the report to a new maintainer. They must identify the broken promise and rerun the exact case.

### 69 · Suite latency

- **Inspect** — Measure time by suite, including provisioning and retry overhead. Compare slowest cases and queue wait across equivalent runs. Identify tests repeatedly paying setup cost.
- **Mitigate** — Split checks by feedback need, reuse immutable fixtures and isolate mutable data. Keep full qualification for changes affecting shared behavior.
- **Pass** — Compare median and tail times under the original workload. Confirm previously selected cases still execute and shared fixtures remain independent.

**Test owner** — Use coverage to locate missing evidence. Test sensitivity separately before accepting the resulting suite as a control.

## Release records and change visibility

Trace a released behavior from a user report to a deployed artifact, decision and change description. Apply this to packages as well as services.

### 70 · Release procedure

- **Inspect** — Compare the last two releases with the documented steps. Identify private workstation state, hand-edited versions and manual steps with no verification.
- **Mitigate** — Automate repeatable preparation under explicit gates. Separate artifact creation from publication and give each release a stable identity.
- **Pass** — Rehearse twice in an isolated destination. Confirm one intended version, matching contents and no duplicate publication after a simulated interruption.

### 71 · Release notes

- **Inspect** — Compare the change list with public behavior, removed options, migrations and operator instructions. Check for missing compatibility warnings.
- **Mitigate** — Generate a candidate summary from reviewed changes. Require a responsible person to check user impact, known limitations and transition instructions.
- **Pass** — Ask a consumer to identify whether they are affected and perform the documented upgrade on a fixture. Correct any omitted prerequisite.

### 72 · Delivery history

- **Inspect** — Match release records to actual environment observations. Look for failed promotions counted as deliveries, missing deployment times or unidentified active versions.
- **Mitigate** — Record release start, completed exposure, target, active digest and reversal. Derive frequency and lead time from confirmed events.
- **Pass** — Reconcile a sample of successful, failed and reversed attempts against independent target observations. Explain discrepancies before reporting cadence.

**Release owner** — Cadence describes the operating context. A low-frequency release can be fully prepared if the procedure remains demonstrable.

## Product feedback and resilience

After delivery, determine whether intended behavior reaches users and whether a dependency failure remains contained.

### 73 · Outcome signal

- **Inspect** — Choose a feature whose background job can fail after a successful request. Compare recorded starts with completed user outcomes, cancellations and retries.
- **Mitigate** — Define an outcome event at the point of durable completion. Minimize identifiers and distinguish a logical attempt from retries.
- **Pass** — Simulate success, retry and late failure. The report must count one success for the retried completion and no success for the late failure.

### 74 · Failure isolation

- **Inspect** — In a rehearsal, slow one optional dependency while exercising an independent journey. Observe queue depth, worker capacity and user-visible degradation.
- **Mitigate** — Bound concurrency and waiting time. Provide an explicit degraded mode, temporarily stop repeated calls and define how service resumes.
- **Pass** — Repeat the delay. The independent journey must meet its agreed limits and the impaired path must recover without a surge of duplicate work.

### 75 · Diagnostic depth

- **Inspect** — Select a slow operation and ask a responder to distinguish queue delay, excessive computation and downstream waiting using existing measurements.
- **Mitigate** — Add bounded timing spans or approved sampled profiles around ambiguous stages. Restrict sensitive output and account for observation overhead.
- **Pass** — Introduce a known delay in a fixture. A responder must identify the right stage and quantify its contribution without exposing raw user inputs.

**Service owner** — Check outcomes after changing instrumentation. A missing event must be distinguishable from a real decline in use.
