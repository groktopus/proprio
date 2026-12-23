import { expect, test, type APIResponse } from "@playwright/test";
import { createDb, issueComments, issues } from "../../packages/db/src/index.ts";
import { readTestServerDatabaseUrl } from "./server-database-url.ts";

async function json(response: APIResponse) {
  expect(response.ok(), `${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

test("reaches older touched tasks after a retry without moving the viewport", async ({ page, request }) => {
  const company = await json(await request.post("/api/companies", { data: { name: "Touched task verification" } }));
  const session = await json(await request.get("/api/auth/get-session"));
  const preferences = await json(await request.get("/api/workspace-preferences/me"));
  const preferencePath = `/api/companies/${company.id}/workspace-preferences/me`;
  const db = createDb(await readTestServerDatabaseUrl());
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  try {
    await json(await request.put(preferencePath, { data: { coordinatorWorkspaceEnabled: false } }));
    const fixtures = Array.from({ length: 205 }, (_, i) => {
      const n = i + 1;
      return {
        id: `${company.id.slice(0, 23)}-${String(n).padStart(12, "0")}`,
        companyId: company.id,
        title: n === 1 ? "Older unfinished task" : `Touched task ${n}`,
        identifier: `${company.issuePrefix}-${n}`,
        status: "todo",
        createdByUserId: session.user.id,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      };
    });
    await db.insert(issues).values(fixtures);
    // Give every row equal activity and unread state without starting an agent.
    await db.insert(issueComments).values(fixtures.map((issue) => ({
      companyId: issue.companyId, issueId: issue.id, createdAt: new Date("2026-01-01T00:00:01Z"), body: "Synthetic follow-up",
    })));
    const reads: string[] = [];
    const pattern = `**/api/companies/${company.id}/issues?*afterUpdated=*`;
    let rejectNext = true;
    await page.route(pattern, async (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("afterUpdated")!;
      if (cursor !== "start") reads.push(cursor);
      if (cursor !== "start" && rejectNext) {
        rejectNext = false;
        await hold;
        await route.fulfill({ status: 500, json: { error: "Fixture page two failure" } });
      } else await route.continue();
    });
    await page.goto(`/${company.issuePrefix}/inbox/recent`);
    const load = page.getByRole("button", { name: "Load older tasks" });
    const older = page.getByRole("link", { name: /Older unfinished task/ });
    const rows = page.locator("[data-inbox-item] [data-issue-id]");
    await expect(rows).toHaveCount(100);
    await expect(older).toHaveCount(0);
    await load.scrollIntoViewIfNeeded();
    // Reach the button using normal tab order, then activate it without a pointer.
    await load.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(load).toBeFocused();
    const lastOnFirstPage = rows.last();
    const baseline = await lastOnFirstPage.boundingBox();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Loading older tasks" })).toBeVisible();
    await page.keyboard.press("Enter");
    expect(reads).toHaveLength(1);
    release();
    const retry = page.getByRole("button", { name: "Retry loading older tasks" });
    await expect(retry).toBeFocused();
    await expect(rows).toHaveCount(100);
    expect((await lastOnFirstPage.boundingBox())?.y).toBeCloseTo(baseline!.y, 0);
    await page.keyboard.press("Enter");
    await expect(rows).toHaveCount(200);
    expect(reads).toEqual([reads[0], reads[0]]);
    expect((await rows.nth(99).boundingBox())?.y).toBeCloseTo(baseline!.y, 0);
    await load.scrollIntoViewIfNeeded();
    const beforeFinalAppend = await rows.nth(199).boundingBox();
    await load.press("Enter");
    await expect(rows).toHaveCount(205);
    await expect(older).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "No more older tasks." })).toBeFocused();
    expect((await rows.nth(199).boundingBox())?.y).toBeCloseTo(beforeFinalAppend!.y, 0);
    await page.keyboard.press("Shift+Tab");
    await expect(older).toBeFocused();
    expect(await rows.evaluateAll(elements => new Set(elements.map(element => element.getAttribute("data-issue-id"))).size)).toBe(205);

    const newest = rows.first();
    await expect(newest).toHaveAttribute("data-unread", "true");
    const readReceipt = page.waitForResponse(response => response.request().method() === "POST"
      && new URL(response.url()).pathname === `/api/issues/${fixtures[204]!.id}/read`, { timeout: 10_000 });
    await newest.getByRole("link", { name: /Touched task 205/ }).click();
    expect((await readReceipt).ok()).toBe(true);
    const refreshed = page.waitForResponse(response => new URL(response.url()).searchParams.get("afterUpdated") === "start", { timeout: 10_000 });
    await page.goBack();
    expect((await refreshed).ok()).toBe(true);
    await expect(newest).not.toHaveAttribute("data-unread", "true");
    await expect(rows).toHaveCount(205);
    await expect(older).toBeVisible();
  } finally {
    release();
    await db.$client.end();
    await request.put(preferencePath, { data: { coordinatorWorkspaceEnabled: preferences.coordinatorWorkspaceEnabled } });
    await request.patch(`/api/companies/${company.id}`, { data: { status: "archived" } });
  }
});
