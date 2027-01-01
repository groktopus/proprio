# Company decision models

Configure the shared decision connection at **Company Settings → Connections → Decision model**. This location is the same whether **Experimental fast responses** is on or off; that setting controls the separate fast-response feature, not decision model setup. In the streamlined UI, open **Audit → Costs → Decisions**; in Classic, open **Costs → Decisions**. The Settings page's **View usage** link opens the Decisions view directly. New companies start unconfigured. A connection manager can select or add a shared OpenAI or OpenRouter API connection and save it. With decisions enabled, they can run a billed setup test that sends a fixed synthetic support example with Boolean, choice, and score questions to the selected provider and checks its typed answers. The test does not send a user's task or workflow state. Answers appear in the current Settings view; Decisions history contains request metadata and charges, not answer content.

**Allow company-sponsored background decisions defaults on.** A system-initiated request is allowed only for a feature registered with `defineDecisionFeature(..., { background: true })` when company sponsorship and decisions are enabled. It must use a supported shared AI connection with an active organization grant and an enabled, active, healthy connection, and pass applicable company and project budget admission. These system calls run as **Proprio services** and have no responsible user. They bypass actor-scoped resource access and human connection-audience checks; human and agent calls retain their own permissions and cannot be replaced by a sponsored system request. An explicit off setting survives later edits, including changing the connection or omitting the field from an update. Deleting the selected connection or grant preserves the setting and blocks calls until a valid replacement is selected. Disabling decisions prevents new calls. It does not cancel or erase calls already dispatched.

V1 supports native OpenAI Decisions (`gpt-6-luna`) and OpenRouter Decisions (`typesafe/jev-1.13`). It accepts company-owned API keys only. Personal grants, subscription credentials, custom endpoints, fallback chains, images, and public agent/plugin execution tools are outside this version. Decision compatibility is separate from CLI-adapter compatibility.

## Internal service

Register a feature once in its server module, then call `decisionModelService(db)` with trusted server context:

```ts
const classifyTask = defineDecisionFeature("tasks.classify");
const service = decisionModelService(db, { budgetHooks });
const context = { companyId, actor: req.actor, feature: classifyTask, issueId };
const available = await service.availability(context);
if (!available.available) return existingBehavior();
const result = await service.decide(context, {
  state: { title: task.title },
  questions: {
    billing: { type: "boolean", instructions: "Is this about billing?" },
    team: { type: "choice", instructions: "Which team should handle it?",
      criteria: { billing: "Payments", support: "Product support" } },
    urgency: { type: "score", instructions: "How urgent is it?",
      criteria: ["Routine", "Soon", "Immediately"] },
  },
});
```

The settings test is the only product caller today. It is a human-initiated test, not a background job. A future internal background feature must register with `defineDecisionFeature(..., { background: true })` and pass the company sponsorship gate. Future callers must supply the existing budget enforcement hooks, handle unavailable/failure outcomes, and select their own thresholds. State, question instructions, and criteria supplied by a caller for inference are sent to the configured provider; choose that data with the provider's handling terms in mind. Boolean answers are probabilities, choice answers select a category, and scores use the ordered criteria's zero-based positions. Available distributions and provider confidence are preserved in returned answers. `succeeded` and `failed` results include an invocation ID and usage with reported, estimated, or unknown cost. Refusals and invalid responses never become invented answers.

`availability` reads local configuration and permissions only. It does not decrypt credentials, contact a provider, or promise reachability/budget admission. `availabilityForRequest()` returns a memoizing function; keep that function and its context object within one request. Dispatch never trusts this cached authorization.

Human calls use the authenticated user and retain the connection's audience checks. Agent calls reread the active persisted run and its current responsible user, check that user's current membership/resource access, and require an applicable agent/company connection installation. Task and project references must belong to that run/company. Attribution snapshots the effective identity at dispatch. Explicit internal system contexts additionally require a feature registered with `{ background: true }` and company sponsorship. A denied user/agent call cannot fall back to system context.

Credentials are resolved through the existing secret service immediately before admission, with the actual user/agent/system audit attribution. Authorization, connection/configuration revisions, current run identity, and budgets are rechecked before dispatch. Requests allow 1–20 named questions, text/JSON state, and at most 32 KB serialized request data. Execution is limited to 30 seconds and SDK paid retries are disabled.

## Accounting and privacy

`decision_invocations` records the feature, actor type/ID and responsible-user ID, applicable task/project/agent/run and identity-context IDs, connection/grant, provider/model, provider request ID, timing, status/error code, question types, token counters, and a cost-event reference. The linked cost event retains billing details, including cost status, amount, and pricing provenance. These local records do not store state, question instructions or criteria, answers, or raw provider payloads. Optional product session replay is separate: if enabled, it can capture visible answer text because the answer block is not specially masked. Decision SDK input/output telemetry is disabled separately. These statements describe Proprio's decision records, optional replay capture, and SDK telemetry; they do not describe replay retention or provider-side processing or retention. Invocation and cost records are local database records, not first-party telemetry events.

Cost events have `usageKind: decision` and may have no agent. Agentless reporting uses **Proprio services**. The public agent cost-reporting API still requires an agent; only the internal service receipt path accepts agentless charges. Decision events snapshot responsible-user attribution; historical run costs continue to use their existing attribution rules. Decision events have no heartbeat receipt reference, so run receipt reconciliation cannot count them again.

Paid admission and settlement use independent operation transactions. Admission keeps shared manual-control fences and best-effort budget observations; concurrent starts can exceed the same observed balance. Settlement does not acquire a company writer mutex. Company and applicable agent/project budgets include held reservations and observed spend. Reservations use the largest configured applicable reservation amount. Settlement is idempotent. Explicit provider authentication/validation/rate-limit rejection releases the hold when no model work occurred. Uncertain dispatches, timeouts without an authoritative receipt or confirmed uncharged OpenRouter rejection, and unknown prices remain unpriced with the reservation held. Startup and deadline-driven accounting recovery marks stale invocations interrupted without resubmitting them. Late authoritative receipts can correct provisional interrupted accounting without another provider call. Use the existing audited cost adjustment workflow to resolve an otherwise unknown charge and release its hold, including a verified zero charge when appropriate.

OpenRouter's confirmed pre-inference 402 (insufficient credits or quota) and 413 (payload too large) rejections release the reservation when there is no evidence of work or a charge. Confirmation requires the documented error envelope with its pinned SDK's null `type` and `param` defaults; only documented 402 limit metadata (`limit_source`, `reason`, and `remedy_hint`) is allowed. Unknown fields, work signals such as a payload ID, usage, answers, or annotations, and upstream markers such as `provider_code` keep an unpriced response unresolved. A transport correlation header alone does not. Only confirmed rejections show specific corrective steps and suggest another test. A reported cost, including an explicit zero, settles the reservation and directs the operator to Costs without suggesting another test, even when the test times out. An inconclusive response, including an upstream error relay without an OpenRouter receipt, keeps the reservation and directs the operator to Costs without assuming a cause. Only authoritative top-level costs are recorded, not raw upstream diagnostics. The test never retries the provider automatically.

OpenRouter-reported USD costs are converted to fractional cents. OpenAI uses a dedicated, versioned Decisions rate snapshot: $0.10 per million input tokens for the bounded short requests at the native default endpoint. No chat-model price is substituted. The OpenAI rate applies when the response confirms the supported model. Missing usage, missing model evidence, or an unsupported model leaves the cost unknown. The ledger retains seven decimal places in cents. Pricing provenance accompanies the cost event and remains available to accounting corrections.

The invocation's `model` is the configured request alias. `reportedModel` records the identity in the provider response, including on a mismatch. OpenAI accepts an exact match. OpenRouter accepts an exact match or the [documented Jev revision](https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-request) `typesafe/jev-1.13-20260917` for `typesafe/jev-1.13`. Both providers withhold answers when the identity is absent or unexpected. The SDK's requested-alias fallback does not supply identity evidence. Identity failures retain the receipt and use normal accounting settlement. Earlier history rows show a null reported identity.

History follows company cost visibility and rechecks task access before returning task/run links. It shows the latest 100 requests in the selected date window. State, question wording and criteria, and answer contents are not included in Decision history.

## HTTP surface

All paths are under `/api/companies/:companyId/decision-model`:

| Method/path | Access and behavior |
| --- | --- |
| `GET /` | Board; returns manager capability and settings/compatible choices to connection managers |
| `PUT /` | Connection manager; validates and audits configuration |
| `GET /availability` | Authenticated company caller; local authorization check |
| `POST /test` | Connection manager; fixed synthetic three-question sample (Boolean, choice, score); ignores client prompts, model, identity, and background flag |
| `GET /history` | Existing company cost-read rules; date bounds and limit up to 500 |

There is no general HTTP decision execution endpoint.

## Provider dependencies and verification

The experimental Vercel contract is hidden behind Proprio-owned types. Dependencies are pinned to `ai@7.0.130`, `@ai-sdk/openai@4.0.86`, and `@openrouter/ai-sdk-provider@3.1.0`. That OpenRouter release calls its compatible model factory `evaluationModel`; the wrapper adapts it to the current Decisions interface. Upgrade these together and rerun native wire-format tests.

CI owns lockfile updates. Before a direct Docker build of a feature checkout whose dependency manifests changed, refresh the local build context with `pnpm install --resolution-only --ignore-scripts --no-frozen-lockfile`. Do not commit that generated lockfile; the hosted Docker workflow performs the same preparation and the lockfile bot updates master.

References: [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions), [Vercel AI SDK](https://ai-sdk.dev/docs/reference/ai-sdk-core/decide), [OpenRouter Decisions](https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-questions-and-answers-request).

Automated coverage lives in the provider contract and database-backed decision service tests. Provider tests use actual pinned SDK adapters with simulated HTTP responses; they do not establish live account/model availability. Storybook's **Decision models** group uses production components and includes settings states, metadata history, and a settings-to-history journey. A live acceptance check must run the fixed setup test with each authorized shared provider connection and inspect the corresponding persisted invocation/charge. Record live and simulated evidence separately.
