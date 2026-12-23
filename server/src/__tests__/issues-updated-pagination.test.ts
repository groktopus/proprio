import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { expect, it } from "vitest";
import { issueComments, issues } from "@groktopus/db";
import { issueRoutes } from "../routes/issues.js";
import { issueService } from "../services/issues.js";
import { describeEmbeddedPostgres, routeApp, seedCompanyWithBoardAccess, useEmbeddedPostgres } from "./helpers/route-test-harness.js";

describeEmbeddedPostgres("updated-order touched task pages", () => {
  const ctx = useEmbeddedPostgres("proprio-touched-pages-");

  it("rejects year zero in either cursor timestamp before querying PostgreSQL", async () => {
    const { companyId, actor } = await seedCompanyWithBoardAccess(ctx.db, "Touched cursor validation");
    const http = request(routeApp(ctx.db, actor, issueRoutes));
    const valid = "2026-01-01T00:00:00.000000Z";
    const yearZero = "0000-01-01T00:00:00.000000Z";
    const id = "00000000-0000-4000-8000-000000000001";
    const send = (activity: string, updated: string) => http.get(`/api/companies/${companyId}/issues`).query({
      touchedByUserId: "me", view: "index", sortField: "updated", sortDir: "desc", afterUpdated: `${activity},${updated},${id}`,
    });
    await send(valid, valid).expect(200);
    const bad = await Promise.all([send(yearZero, valid), send(valid, yearZero)]);
    expect(bad.map(response => response.status)).toEqual([400, 400]);
    expect(bad[0]!.body.error).toContain("afterUpdated requires a valid cursor");
    expect(bad[1]!.body).toEqual(bad[0]!.body);
  });

  it("traverses 205 tasks and keeps the boundary after it moves or becomes unreadable", async () => {
    const db = ctx.db;
    const { companyId, userId, actor } = await seedCompanyWithBoardAccess(db, "Touched pages");
    const other = await seedCompanyWithBoardAccess(db, "Other pages");
    const idAt = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const fixtureDate = new Date("2026-03-01T12:00:00Z");
    const fixture = { companyId, title: "Touched task", status: "todo", updatedAt: fixtureDate, createdByUserId: userId };
    await db.insert(issues).values([
      ...Array.from({ length: 205 }, (_, i) => ({
        ...fixture, id: idAt(i + 1), originKind: i === 0 ? "routine_execution" : "manual",
        assigneeUserId: i === 0 ? userId : null,
      })),
      { ...fixture, id: idAt(206), visibility: "private", createdByUserId: other.userId },
      { ...fixture, id: idAt(207) },
      { ...fixture, id: idAt(208), companyId: other.companyId },
      { ...fixture, id: idAt(209), status: "done" },
      { ...fixture, id: idAt(210), createdByUserId: other.userId },
    ]);
    await db.insert(issueComments).values({ companyId, issueId: idAt(206), authorUserId: userId, body: "Prior participation", createdAt: fixtureDate });
    const svc = issueService(db);
    await svc.archiveInbox(companyId, idAt(207), userId, new Date("2026-03-02"));
    const http = request(routeApp(db, actor, issueRoutes));
    const path = `/api/companies/${companyId}/issues`;
    const getPage = (afterUpdated = "start", limit = 100) => http.get(path).query({
      touchedByUserId: "me", inboxArchivedByUserId: "me", status: "todo", view: "index", limit,
      sortField: "updated", sortDir: "desc", includeRoutineExecutions: true, includeLiveDescendantSummary: true, afterUpdated,
    }).expect(200);
    const ids = (page: { body: Array<{ id: string }> }) => page.body.map(({ id }) => id);
    const cursor = (page: Awaited<ReturnType<typeof getPage>>) => {
      const value = page.headers["x-proprio-next-after-updated"];
      expect(value).toEqual(expect.any(String));
      return value as string;
    };
    const expected = Array.from({ length: 205 }, (_, i) => idAt(205 - i));
    const first = await getPage();
    expect(ids(first)).toEqual(expected.slice(0, 100));
    const second = await getPage(cursor(first));
    const third = await getPage(cursor(second));
    expect([...ids(first), ...ids(second), ...ids(third)]).toEqual(expected);
    expect(third.headers["x-proprio-has-more"]).toBe("false");
    expect(third.body[4]).toMatchObject({ originKind: "routine_execution", listProjection: "index", liveDescendantCount: 0 });

    // Move a previously unseen task before the cursor without offsetting that movement with a removal.
    await db.update(issues).set({ updatedAt: new Date("2026-03-03") }).where(eq(issues.id, idAt(105)));
    const next = await getPage(cursor(first));
    expect(ids(next)).toEqual(expected.slice(101, 201));
    // Revoke the old boundary's read access without removing the viewer's participation.
    await db.insert(issueComments).values({ companyId, issueId: idAt(106), authorUserId: userId, body: "Prior participation", createdAt: fixtureDate });
    await db.update(issues).set({ visibility: "private", createdByUserId: other.userId }).where(eq(issues.id, idAt(106)));
    expect(ids(await getPage(cursor(first)))).toEqual(expected.slice(101, 201));
    const refreshed = await getPage();
    expect(ids(refreshed)[0]).toBe(idAt(105));
    expect(ids(refreshed)).not.toContain(idAt(106));
    await http.get(`/api/companies/${other.companyId}/issues`).query({ afterUpdated: cursor(first) }).expect(403);

    // Exactly 200 eligible tasks must not require an empty third request.
    for (const n of [1, 2, 3, 4]) {
      await db.update(issues).set({ status: "done" }).where(eq(issues.id, idAt(n)));
    }
    const exact = await getPage(cursor(await getPage()));
    expect(exact.body).toHaveLength(100);
    expect(exact.headers["x-proprio-has-more"]).toBe("false");
    expect(exact.headers["x-proprio-next-after-updated"]).toBeUndefined();

    // Adjacent activity values can differ below JS Date precision. The SQL
    // boundary must still include the task with slightly less recent activity.
    await db.update(issues).set({ updatedAt: sql`'2026-03-04T00:00:00.000001Z'::timestamptz` }).where(eq(issues.id, idAt(203)));
    await db.update(issues).set({ updatedAt: sql`'2026-03-04T00:00:00.000002Z'::timestamptz` }).where(eq(issues.id, idAt(204)));
    const precise = await getPage("start", 1);
    expect(ids(precise)).toEqual([idAt(204)]);
    expect(ids(await getPage(cursor(precise), 1))).toEqual([idAt(203)]);
    await http.get(path).query({ afterUpdated: "invalid", view: "index", sortField: "updated", sortDir: "desc", touchedByUserId: "me" }).expect(400);
  });
});
