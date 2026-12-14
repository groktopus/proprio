# Reliability as a sequence of product decisions

[Product strategy](autonomous-organization.md) · Proposal for discovery. Examples are illustrative.

The service owner needs to know whether a customer can complete an important journey, what risks a change creates, and whether recovery really occurred. Start with interrupted assignments in Proprio. Keep this experience optional for companies without a software operations remit. Reserve the label SLO for a service promise with a defined indicator, population and window.

Before enforcement, agree how to handle stale, missing or uncertain evidence. Keep affected ordinary rollouts on hold when required proof is unavailable. Never clear a restriction or declare recovery from missing data. Test a telemetry outage during a freeze and after its scheduled expiry. A time limit may end the freeze, but the separate evidence requirement remains. Provide a separately authorized, time-limited emergency recovery path with a named approver, bounded scope and follow-up verification. Reassess normal rollout only with fresh evidence and current authority.

## Three candidate releases

**R1 — Incident review and follow-through.** An operator declares an incident against a service or a journey even if it has no SLO yet. Capture customer impact, incident commander, timeline, evidence, mitigation, unresolved effects and next update. Distinguish mitigated, recovery verified, human-confirmed closure and review complete. Every managed incident gets a proportionate blameless review. Use a short form for low-impact incidents and a facilitated review for serious, repeated or poorly understood ones. Accept near misses. Track follow-up tasks with owners and dates past incident closure, then verify whether recurrence or impact fell.

**R2 — Service commitments.** Give the owner a Reliability page for each journey. Define the eligible population, good event, measurement source, target, observation window, exclusions, freshness, volume and responsible team. Show performance alongside error budget remaining, rate of consumption and affected projects. For sparse traffic show counts, uncertainty and supporting tests separately. Never mix test traffic into the customer denominator. Start with evidence from existing observability tools. Defer building telemetry storage, paging or a replacement for incident chat.

**R3 — Change decisions.** Agree on a policy before a release is at stake. Show its consequence first as an advisory on relevant change requests. Compare the advisory to operator decisions and customer outcomes. Only enforce a restriction when the service scope, exceptions, approver, evidence freshness and way back to normal have been exercised. A freeze can delay a risky rollout while allowing offline experiments and explicitly approved recovery. Restrict the affected service rather than reflexively freezing the whole company.

R1 and R2 can be piloted in either order. Teams with mature SLOs should be able to bring them immediately. R3 depends on trustworthy measures and evidence of enforcement.

## A postmortem is an opportunity to change the contract

Imagine a scheduler restarts cleanly while customer work remains stranded. Ask whether an existing promise looked healthy during the impact. Replay the incident against the proposed change. Would it have detected harm earlier, changed an actual decision or guided recovery? If the only benefit is another red dashboard, look for a simpler intervention.

| Finding | Candidate decision |
|---|---|
| The existing indicator exposed harm promptly | Retain the SLO and repair the failure or response process |
| Scheduler uptime concealed stuck assignments | Revise the indicator or add a distinct customer journey |
| Alerting lagged a valid indicator | Change alerting or escalation |
| A repeat action could cause an irreversible duplicate | Establish a hard constraint and verify it separately |
| The service promise costs more than its demonstrated benefit | Propose simplification, renegotiation or retirement |
| A new measure would have changed nothing | Record why no new guardrail is warranted |

For a proposed SLO, compare expected harm avoided, false alarms, on-call burden, engineering cost, release delays and alternatives. Include a baseline period and review date. Let agents draft the change. The accountable service and product owners decide, retain the prior version and apply changes prospectively. A team cannot erase an incident by relaxing its target retrospectively.

## Worked measurement

For each eligible interrupted customer assignment, did the customer obtain the intended verified result within its recovery deadline? Count each assignment once using a cohort whose deadline has passed. An unresolved effect misses the deadline. A safe escalation is good incident handling but does not make fulfillment successful. Track time to safe classification separately. If collection itself is broken, label coverage unknown and apply the missing-evidence policy.

With a hypothetical 99% target and 1,000 eligible assignments over 28 days, ten misses are allowed. Eight misses leave two. Show how quickly they occurred. Eight in an hour deserves a different response from eight spread across four weeks. Do not recommend this target until volume and customer expectations are known.

A duplicate external effect violates a separate integrity rule irrespective of remaining budget. Human incident closure requires independent customer-facing evidence, state correctness, backlog recovery and an agreed observation period. A green scheduler alone is insufficient.

**Success tests.** Track recurrence by failure class, time to customer recovery, unknown outcomes, corrective actions whose effect was verified, unnecessary interruptions and time releases spent restricted. A rising count of SLOs or postmortems is not success.

## Further reading

Google SRE Workbook on [SLOs](https://sre.google/workbook/implementing-slos/), [error budgets](https://sre.google/workbook/error-budget-policy/) and [postmortems](https://sre.google/workbook/postmortem-culture/)
