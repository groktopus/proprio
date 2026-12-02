import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

// Paid provider acceptance is deliberately excluded from the ordinary browser
// suite. Run only against a disposable authenticated HTTPS instance with the secret
// supplied in the environment; Playwright artifacts are disabled below.
test.skip(
  process.env.PROPRIO_E2E_LIVE_NOUS !== "1",
  "Set PROPRIO_E2E_LIVE_NOUS=1 and NOUS_API_KEY for the live Nous acceptance",
);
test.use({ screenshot: "off", trace: "off", video: "off" });

const NOUS_URL = "https://inference-api.nousresearch.com/v1";
const NOUS_MODEL = "openai/gpt-6.2-sol";

test("repairs a saved Codex gateway draft with live Nous Responses inference", async ({ page, request }) => {
  test.setTimeout(180_000);
  const key = process.env.NOUS_API_KEY;
  if (!key) throw new Error("NOUS_API_KEY is required for live Nous acceptance");
  const base = new URL(process.env.SMOKE_BASE_URL!);
  expect(base.origin).toBe("https://localhost:3132");
  const health = await request.get("/api/health");
  expect(health.ok()).toBeTruthy();
  expect(await health.json()).toMatchObject({ deploymentMode: "authenticated", deploymentExposure: "public" });
  expect((await request.get("/api/companies")).status()).toBe(403);
  await page.goto("/auth");
  await page.getByLabel("Email").fill(process.env.SMOKE_ADMIN_EMAIL!);
  await page.getByLabel("Password").fill(process.env.SMOKE_ADMIN_PASSWORD!);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page).not.toHaveURL(/\/auth/, { timeout: 20_000 });
  const session = await page.request.get("/api/auth/get-session");
  expect(session.ok()).toBeTruthy();
  expect(await session.json()).toMatchObject({ user: { id: process.env.SMOKE_BOOTSTRAP_USER_ID } });
  const post = (url: string, data?: Record<string, unknown>) => page.request.post(url, {
    headers: { origin: base.origin },
    ...(data ? { data } : {}),
  });
  const companyResponse = await post("/api/companies", { name: `Nous onboarding ${Date.now()}` });
  expect(companyResponse.ok(), await companyResponse.text()).toBeTruthy();
  const company = await companyResponse.json() as { id: string; name: string; issuePrefix: string };

  const setupId = randomUUID();
  const draftResponse = await post(`/api/companies/${company.id}/agents`, {
    setupId,
    name: "Nous repair agent",
    adapterType: "codex_local",
    runner: "legacy",
    adapterConfig: { model: "gpt-5-codex", engine: "cli" },
    metadata: { setupAdapterPending: false },
  });
  expect(draftResponse.ok(), await draftResponse.text()).toBeTruthy();
  const draft = await draftResponse.json() as { id: string; pauseReason: string; adapterConfig: Record<string, unknown> };
  expect(draft.pauseReason).toBe("setup");

  const signedOutProbe = await post(`/api/companies/${company.id}/adapters/codex_local/test-environment`, {
    agentId: draft.id,
    adapterConfig: draft.adapterConfig,
    runner: "legacy",
  });
  expect(signedOutProbe.ok()).toBeTruthy();
  const signedOutResult = await signedOutProbe.json() as { status?: string; checks?: Array<{ code?: string }> };
  expect(signedOutResult.status).not.toBe("pass");
  expect(signedOutResult.checks?.map(check => check.code)).toContain("codex_hello_probe_auth_required");

  const held = await post(`/api/companies/${company.id}/chats/${draft.id}/onboarding`);
  expect(held.status()).toBe(409);

  // Resume the exact persisted draft. The key remains only in this page's
  // in-memory field and the normal connection-save request; it is not placed
  // in localStorage, logs, assertions, or failure attachments.
  await page.evaluate(({ companyId, companyName, companyPrefix, agentId }) => {
    localStorage.setItem("proprio-onboarding-state", JSON.stringify({
      step: 4,
      companyName,
      agentName: "Nous repair agent",
      adapterType: "codex_local",
      runner: "legacy",
      credentialMode: "api",
      credentialModeChoice: "api",
      model: "openai/gpt-6.2-sol",
      createdCompanyId: companyId,
      createdCompanyPrefix: companyPrefix,
      createdAgentId: null,
      setupAgentId: agentId,
    }));
  }, { companyId: company.id, companyName: company.name, companyPrefix: company.issuePrefix, agentId: draft.id });

  await page.goto("/onboarding");
  await expect(page.getByRole("heading", { name: "Connect a model", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("radio", { name: "OpenAI API key", exact: true }).check();
  await page.getByText("Advanced", { exact: true }).click();
  await page.getByRole("button", { name: "Use a custom gateway", exact: true }).click();

  const gatewayDialog = page.getByRole("dialog");
  await expect(gatewayDialog.getByRole("heading", { name: "Custom gateway connection", exact: true })).toBeVisible();
  await gatewayDialog.getByLabel("Provider URL", { exact: true }).fill(NOUS_URL);
  await gatewayDialog.getByRole("button", { name: "Change", exact: true }).click();
  await gatewayDialog.getByLabel("Model IDs", { exact: true }).fill(NOUS_MODEL);
  try {
    await gatewayDialog.getByLabel("API key", { exact: true }).fill(key);
  } catch {
    throw new Error("Could not enter the credential in the gateway dialog");
  }
  await gatewayDialog.getByRole("button", { name: "Save connection", exact: true }).click();
  await expect(gatewayDialog).toBeHidden({ timeout: 30_000 });

  await expect(page.getByText(/Gateway connection saved/)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Model", { exact: true }).selectOption(NOUS_MODEL);
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  await expect(connect).toBeEnabled();
  const probeResponse = page.waitForResponse(response => response.request().method() === "POST"
    && response.url().includes(`/api/companies/${company.id}/adapters/codex_local/test-environment`));
  await connect.click();
  const probe = await probeResponse;
  expect(probe.ok()).toBeTruthy();
  const probeBody = await probe.json() as { status?: string; checks?: Array<{ code?: string; status?: string }> };
  expect(probeBody.status, JSON.stringify({ status: probeBody.status, checks: probeBody.checks?.map(check => check.code) })).toBe("pass");
  expect(probeBody.checks?.map(check => check.code)).toContain("codex_hello_probe_passed");

  await expect(page.getByRole("button", { name: /Get started/ })).toBeVisible({ timeout: 30_000 });
  // The lifecycle worker persists the repaired agent asynchronously after the
  // probe succeeds. Wait for that durable state rather than racing its first
  // API read; the saved model and delegated connection must become ready too.
  await expect.poll(async () => {
    const response = await page.request.get(`/api/agents/${draft.id}?companyId=${company.id}`);
    if (!response.ok()) return { lifecycleState: `http_${response.status()}` };
    const body = await response.json() as {
      id: string;
      lifecycleState?: string;
      adapterConfig?: { model?: string };
      runtimeConfig?: { aiConnection?: { provider?: string; method?: string; mode?: string; connectionId?: string; grantId?: string } };
    };
    const binding = body.runtimeConfig?.aiConnection;
    return {
      id: body.id,
      lifecycleState: body.lifecycleState,
      model: body.adapterConfig?.model,
      provider: binding?.provider,
      method: binding?.method,
      mode: binding?.mode,
      hasSavedBinding: Boolean(binding?.connectionId && binding?.grantId),
    };
  }, { timeout: 60_000, intervals: [250, 500, 1_000, 2_000] }).toMatchObject({
    id: draft.id,
    lifecycleState: "ready",
    model: NOUS_MODEL,
    provider: "openai",
    method: "api_key",
    mode: "delegated",
    hasSavedBinding: true,
  });
  await page.reload();
  await expect(page.getByRole("button", { name: /Get started/ })).toBeVisible({ timeout: 30_000 });
});
