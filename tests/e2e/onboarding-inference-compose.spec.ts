import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

test("authenticated public onboarding keeps a signed-out Codex draft blocked", async ({ page, request }) => {
  const base = process.env.SMOKE_BASE_URL!;
  const adminEmail = process.env.SMOKE_ADMIN_EMAIL!;
  const adminPassword = process.env.SMOKE_ADMIN_PASSWORD!;
  const bootstrapUserId = process.env.SMOKE_BOOTSTRAP_USER_ID!;
  const baseOrigin = new URL(base).origin;
  const sameOriginPost = (url: string, data?: Record<string, unknown>) => page.request.post(url, {
    ...(data === undefined ? {} : { data }),
    headers: { origin: baseOrigin },
  });
  expect(bootstrapUserId, "smoke bootstrap must record the authenticated fixture user").toBeTruthy();
  const healthResponse = await request.get("/api/health");
  expect(healthResponse.ok()).toBeTruthy();
  expect(await healthResponse.json()).toMatchObject({ deploymentMode: "authenticated", deploymentExposure: "public" });

  const signedOut = await request.get("/api/companies");
  expect(signedOut.status()).toBe(403);
  await page.goto("/auth");
  await expect(page.getByRole("heading", { name: "Sign in to Proprio" })).toBeVisible();
  await page.getByLabel("Email").fill(adminEmail);
  await page.getByLabel("Password").fill(adminPassword);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page).not.toHaveURL(/\/auth/, { timeout: 20_000 });

  const sessionResponse = await page.request.get(`${base}/api/auth/get-session`);
  expect(sessionResponse.ok()).toBeTruthy();
  const session = await sessionResponse.json() as { user?: { id?: string } };
  expect(session.user?.id).toBe(bootstrapUserId);
  const accessResponse = await page.request.get(`${base}/api/cli-auth/me`);
  expect(accessResponse.ok()).toBeTruthy();
  const access = await accessResponse.json() as { userId?: string; isInstanceAdmin?: boolean };
  expect(access).toMatchObject({ userId: bootstrapUserId, isInstanceAdmin: true });
  const companyResponse = await sameOriginPost(`${base}/api/companies`, { name: `Compose inference ${Date.now()}` });
  expect(companyResponse.ok(), await companyResponse.text()).toBeTruthy();
  const company = await companyResponse.json() as { id: string; issuePrefix: string };

  const draftResponse = await sameOriginPost(`${base}/api/companies/${company.id}/agents`, {
    setupId: randomUUID(), name: "Ada", adapterType: "codex_local", runner: "legacy",
    adapterConfig: { model: "gpt-5-codex", engine: "cli", command: "/proprio-onboarding-fixture/codex" }, metadata: { setupAdapterPending: false },
  });
  expect(draftResponse.ok()).toBeTruthy();
  const draft = await draftResponse.json() as { id: string; pauseReason: string; adapterConfig: { model: string; engine?: string; command?: string } };
  expect(draft).toMatchObject({ pauseReason: "setup", adapterConfig: { model: "gpt-5-codex", engine: "cli", command: "/proprio-onboarding-fixture/codex" } });

  // No Codex credential is installed in the fresh Compose data directory.
  // Explicit CLI engine selection runs the controlled fixture and reports its
  // missing-auth diagnostic without contacting a live provider.
  const probe = await sameOriginPost(`${base}/api/companies/${company.id}/adapters/codex_local/test-environment`, {
    agentId: draft.id, adapterConfig: draft.adapterConfig, runner: "legacy",
  });
  const probeResult = await probe.json() as { status?: string; checks?: Array<{ code?: string }> };
  expect(probe.ok(), JSON.stringify(probeResult)).toBeTruthy();
  expect(probeResult.status, JSON.stringify(probeResult)).toBe("warn");
  expect(probeResult.checks, JSON.stringify(probeResult)).toContainEqual(expect.objectContaining({ code: "codex_hello_probe_auth_required" }));

  // The setup hold prevents conversation creation until the adapter is ready.
  const heldConversationResponse = await sameOriginPost(`${base}/api/companies/${company.id}/chats/${draft.id}/onboarding`);
  expect(heldConversationResponse.status()).toBe(409);
  expect(await heldConversationResponse.json()).toMatchObject({
    code: "onboarding_agent_not_ready",
    details: { code: "onboarding_agent_not_ready", reason: "lifecycle_in_progress" },
  });
  const fixtureLogPath = path.join(process.env.SMOKE_DATA_DIR!, "onboarding-codex-fixture.jsonl");
  await expect.poll(() => {
    try { return readFileSync(fixtureLogPath, "utf8").trim().split("\n").map(line => JSON.parse(line)); }
    catch { return []; }
  }).toEqual([
    { event: "probe", credentialPresent: false, model: "gpt-5-codex", fixture: true },
  ]);
  const afterProbe = await page.request.get(`${base}/api/agents/${draft.id}?companyId=${company.id}`);
  expect(afterProbe.ok()).toBeTruthy();
  expect(await afterProbe.json()).toMatchObject({ id: draft.id, pauseReason: "setup", adapterConfig: {
    model: "gpt-5-codex", engine: "cli", command: "/proprio-onboarding-fixture/codex",
  } });

  // Resume the same persisted setup record through the real onboarding UI.
  // The synthetic key is validated by the local OpenAI endpoint mock;
  // inference is handled by the controlled Codex fixture. The key is never
  // sent to a live provider or written to the fixture log. Both CLI probes
  // invoke the fixture command; this one carries the synthetic credential.
  await page.evaluate(({ companyId, companyName, companyPrefix, agentId }) => {
    localStorage.setItem("proprio-onboarding-state", JSON.stringify({
      step: 4, companyName, agentName: "Ada", adapterType: "codex_local", runner: "legacy",
      credentialMode: "api", credentialModeChoice: "api", model: "gpt-5-codex",
      createdCompanyId: companyId, createdCompanyPrefix: companyPrefix,
      createdAgentId: null, setupAgentId: agentId,
    }));
  }, { companyId: company.id, companyName: company.name, companyPrefix: company.issuePrefix, agentId: draft.id });
  await page.goto(`${base}/onboarding`);
  await expect(page.getByRole("heading", { name: "Connect a model", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("radio", { name: "OpenAI API key", exact: true }).check();
  const keyInput = page.getByLabel("API key", { exact: true });
  await expect(keyInput).toBeVisible({ timeout: 30_000 });
  await keyInput.fill("sk-controlled-fixture-only");
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  await expect(connect).toBeEnabled();
  const successfulProbe = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().endsWith(`/api/companies/${company.id}/adapters/codex_local/test-environment`));
  await connect.click();
  const successfulProbeResponse = await successfulProbe;
  expect(successfulProbeResponse.ok()).toBeTruthy();
  const successfulProbeResult = await successfulProbeResponse.json();
  expect(successfulProbeResult, JSON.stringify(successfulProbeResult)).toMatchObject({ status: "pass" });
  await expect.poll(() => {
    try { return readFileSync(fixtureLogPath, "utf8").trim().split("\n").map(line => JSON.parse(line)); }
    catch { return []; }
  }).toEqual([
    { event: "probe", credentialPresent: false, model: "gpt-5-codex", fixture: true },
    { event: "probe", credentialPresent: true, model: "gpt-5-codex", fixture: true },
  ]);
  // Connect advances to Review only after the agent update storing the tested
  // credential binding has completed.
  await expect(page.getByRole("button", { name: /Get started/ })).toBeVisible({ timeout: 30_000 });
  const repaired = await (await page.request.get(`${base}/api/agents/${draft.id}?companyId=${company.id}`)).json();
  expect(repaired).toMatchObject({ id: draft.id, adapterConfig: {
    model: "gpt-5-codex", engine: "cli", command: "/proprio-onboarding-fixture/codex",
  }, runtimeConfig: { aiConnection: { provider: "openai", method: "api_key" } } });
  await page.reload();
  await expect.poll(async () => {
    const state = await page.evaluate(() => JSON.parse(localStorage.getItem("proprio-onboarding-state") ?? "null"));
    return state?.setupAgentId;
  }).toBe(draft.id);
  expect(repaired).toMatchObject({ id: draft.id, lifecycleState: "ready" });
  await page.reload();
  await expect(page.getByRole("button", { name: /Get started/ })).toBeVisible();
  const afterReload = await (await page.request.get(`${base}/api/agents/${draft.id}?companyId=${company.id}`)).json();
  expect(afterReload).toMatchObject({ id: draft.id, lifecycleState: "ready", adapterConfig: {
    model: "gpt-5-codex", engine: "cli", command: "/proprio-onboarding-fixture/codex",
  } });

  // Let the normal wizard/chat transition enqueue the first greeting. Repeated
  // calls then model duplicate submit and reload retries; both must resolve to
  // the same queued wake and one visible activity record.
  const greetingPath = `/api/companies/${company.id}/chats/${draft.id}/onboarding/greeting`;
  const greetingObservation: { requests: number; requestFailures: string[] } = { requests: 0, requestFailures: [] };
  const matchesGreetingRequest = (url: string) => new URL(url).pathname === greetingPath;
  page.on("request", request => {
    if (request.method() === "POST" && matchesGreetingRequest(request.url())) greetingObservation.requests += 1;
  });
  page.on("requestfailed", request => {
    if (request.method() === "POST" && matchesGreetingRequest(request.url())) {
      greetingObservation.requestFailures.push(request.failure()?.errorText ?? "unknown request failure");
    }
  });
  const automaticGreetingResponse = page.waitForResponse(response => response.request().method() === "POST"
    && matchesGreetingRequest(response.url()), { timeout: 15_000 }).then(async response => {
    let verdict: { started?: unknown; code?: unknown } = {};
    try {
      const body = await response.json() as Record<string, unknown>;
      verdict = { ...(typeof body.started === "boolean" ? { started: body.started } : {}),
        ...(typeof body.code === "string" ? { code: body.code } : {}) };
    } catch { /* Keep diagnostics limited to status when the response is not JSON. */ }
    return { status: response.status(), ok: response.ok(), verdict };
  }).catch(() => null);
  await page.getByRole("button", { name: /Get started/ }).click();
  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/chats/${draft.id}$`), { timeout: 30_000 });
  await expect(page.getByTestId("task-chat-composer-add")).toBeVisible({ timeout: 30_000 });
  const automaticGreeting = await automaticGreetingResponse;
  const automaticGreetingDiagnostics = {
    requests: greetingObservation.requests,
    requestFailures: greetingObservation.requestFailures,
    response: automaticGreeting,
    visibleGreetingError: await page.getByRole("alert").count() > 0,
  };
  expect(greetingObservation.requests, JSON.stringify(automaticGreetingDiagnostics)).toBeGreaterThan(0);
  expect(automaticGreeting, JSON.stringify(automaticGreetingDiagnostics)).toMatchObject({ ok: true, status: 200, verdict: { started: true } });
  // Get started already created this conversation before navigating here.
  // Read it without a second readiness-locking onboarding POST, which can
  // contend with the chat's automatic welcome transaction.
  const conversationResponse = await page.request.get(`${base}/api/companies/${company.id}/chats/${draft.id}`);
  expect(conversationResponse.ok(), await conversationResponse.text()).toBeTruthy();
  const conversation = await conversationResponse.json() as { id: string } | null;
  expect(conversation?.id).toBeTruthy();
  if (!conversation) throw new Error("Get started did not create the onboarding conversation");
  const readGreetingEvidence = async () => {
    const activityResponse = await page.request.get(`${base}/api/issues/${conversation.id}/activity`);
    const runResponse = await page.request.get(`${base}/api/issues/${conversation.id}/runs`);
    expect(activityResponse.ok()).toBeTruthy();
    expect(runResponse.ok()).toBeTruthy();
    const activities = await activityResponse.json() as Array<{ action: string }>;
    return {
      greetings: activities.filter(event => event.action === "issue.onboarding_welcome_started").length,
      runs: await runResponse.json() as unknown[],
    };
  };
  await expect.poll(async () => (await readGreetingEvidence()).greetings, {
    timeout: 30_000,
    message: `automatic greeting evidence did not appear; ${JSON.stringify(automaticGreetingDiagnostics)}`,
  }).toBe(1);
  await page.reload();
  await expect(page.getByTestId("task-chat-composer-add")).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await readGreetingEvidence()).greetings, { timeout: 30_000 }).toBe(1);
  const duplicateGreetings = await Promise.all([
    sameOriginPost(`${base}/api/companies/${company.id}/chats/${draft.id}/onboarding/greeting`),
    sameOriginPost(`${base}/api/companies/${company.id}/chats/${draft.id}/onboarding/greeting`),
  ]);
  for (const response of duplicateGreetings) {
    expect(response.ok()).toBeTruthy();
    expect(await response.json()).toMatchObject({ started: true });
  }
  const finalGreetingEvidence = await readGreetingEvidence();
  expect(finalGreetingEvidence.greetings).toBe(1);
  expect(finalGreetingEvidence.runs).toHaveLength(1);
});
