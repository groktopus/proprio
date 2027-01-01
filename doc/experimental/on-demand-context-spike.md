# On-demand context spike

This offline study for [#522](https://github.com/groktopus/proprio/issues/522) pins Proprio main at `755f462aa581b25bbc0b89df4d0d8388ac6814c9`. It uses synthetic task text, skills and tool schemas, plus a disposable embedded PostgreSQL database. It makes no network or model calls. The adapter tests capture what the runtime hands to the provider boundary. A separate deterministic comparison exercises discovery through the scoped tool gateway.

From the repository root, after the repository's normal test dependency setup, run with Node 24. Leave `PROPRIO_TEST_POSTGRES_ADMIN_URL` unset to select the disposable database.

```sh
cd server
PROPRIO_CONTEXT_SPIKE=1 pnpm exec vitest run --disableConsoleIntercept src/__tests__/context-delivery-spike.test.ts
```

## Context sent by the adapters

The fixture asserts that goal, acceptance, authority, owner and unresolved effects survive delivery. The native session captures the actual turn message and the backend open or recover call. Native catalog and skill versions label the fixture supplied to the runner. The backend boundary in this test observes the turn envelope and session arguments. Native recovery uses the original fixture inputs and the saved checkpoint. The alternate native case opens without a checkpoint to measure a fresh envelope for the alternate catalog. The legacy changed case supplies the prior session and checks that the executor starts a fresh one. The legacy Claude ACP executor captures the actual prompt, session and assigned MCP attachment, and hashes the copied skill files. It checks the attachment URL and authentication with synthetic values and logs only the server name. Both stop at injected provider boundaries.

| Adapter and state | Prompt bytes | Approximate tokens | Skills and policy |
| --- | ---: | ---: | --- |
| Native Codex cold | 744 | 186 | Fresh open. The envelope requests inspect and verify with catalog 1 as fixture input |
| Native Codex resume | 548 | 137 | Recovery from the saved provider checkpoint. The continuation omits the requested skill list |
| Native Codex fresh alternate | 735 | 184 | Fresh open. The envelope requests inspect with catalog 2 as fixture input |
| Legacy Claude ACP cold | 1,586 | 397 | Copies inspect and verify v1 and attaches assigned MCP |
| Legacy Claude ACP resume | 1,586 | 397 | Reuses the provider session with the same files and attachment |
| Legacy Claude ACP changed | 1,373 | 344 | Starts a new provider session, copies inspect v2 and removes assigned MCP |

Token estimates round up at four bytes per token. They apply to the measured prompt bytes only. Legacy prompt bytes include fixture paths. The trace emits exact digests, envelope versions and skill versions, including a path-normalized digest for the legacy prompt.

## Discovery comparison

The acceptance check requires exactly two named, approved tools and exactly one expected path at the expected revision for each of the two required skills. The eager arm reads tool keys and schemas directly from its serialized scoped listing. The candidate reads only the serialized index during discovery, then resolves the requested keys against a separately read schema snapshot. The test measures serialized discovery payloads separately from adapter prompts and checks both arms against the same accepted outcome.

| Visible tools | Scoped listing bytes | Compact index and exact schemas bytes | Approximate tokens, scoped / compact | Scoped list time |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 3,516 | 2,252 | 879 / 563 | 36 ms |
| 94 | 68,612 | 11,072 | 17,153 / 2,768 | 69 ms |

Both arms passed both positive cases with zero wrong selections and zero oracle retries. The candidate held each negative control for ambiguity, missing tool, omitted required tool, duplicate tool, missing skill, stale skill, duplicate skill, wrong skill reference, stale schema and revoked tool. Each size made one allowed call to the fake upstream and zero calls after revocation. The existing native on-demand binding exposed 1,714 bytes of definitions and returned 1,341 bytes across two exact-schema replies at each size. Each exact reply matched its distinct expected schema. The two schema lookups took 49 ms and 47 ms in the respective fixtures. The existing binding retained the admitted schema after a catalog edit, while its authorization check rejected revoked access. The candidate declined the stale schema. All costs were zero because the provider boundaries were fakes. Oracle times were below 0.1 ms. These timings are local observations from one execution.

## Decision

Keep the current delivery defaults. Compact discovery reduced the fixture discovery payload and passed the deterministic checks. The existing native on-demand mode already provides an exact-schema lookup path. The fixture provides no estimate of model acceptance, model token use, context-cache effects, provider latency, or deployment spending. A rollout decision requires paired measurements through the actual adapters for those outcomes, including risky selection and resume cases.
