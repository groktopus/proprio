import { describe, expect, it } from "vitest";
import { providerRetryAfterSeconds, providerRetryAt } from "./provider-retry-after.js";
import { githubContinuityRevision, githubGrantContinuityDeadline } from "./tool-access/github-grant-continuity.js";
const now = Date.parse("2026-01-01T00:00:00Z");
describe("provider and credential deadlines", () => {
  it("accepts bounded Retry-After seconds/dates and ignores malformed or expired advice", () => {
    expect(providerRetryAt("120", now)).toBe(now + 120_000);
    expect(providerRetryAt(new Date(now + 60_000).toUTCString(), now)).toBe(now + 60_000);
    expect(providerRetryAt("999999999999", now)).toBe(now + 24 * 3600_000);
    for (const value of [null, "", "unknown", "-3", new Date(now - 1).toUTCString()]) expect(providerRetryAt(value, now)).toBeUndefined();
  });
  it("accepts only valid HTTP Retry-After values within the 24-hour limit", () => {
    expect(providerRetryAfterSeconds("120", now)).toBe(120);
    expect(providerRetryAfterSeconds("86400", now)).toBe(86400);
    expect(providerRetryAfterSeconds("Thu, 01 Jan 2026 00:01:00 GMT", now)).toBe(60);
    expect(providerRetryAfterSeconds("Thursday, 01-Jan-26 00:01:00 GMT", now)).toBe(60);
    for (const value of [
      null,
      "",
      "0",
      "-3",
      "86401",
      "9007199254740991",
      "9007199254740992",
      "not a date",
      "2099-01-01T00:00:00Z",
      "Wed, 01 Jan 2026 00:01:00 GMT",
      "\u00a060\u00a0",
      new Date(now - 1).toUTCString(),
    ]) {
      expect(providerRetryAfterSeconds(value, now)).toBeUndefined();
    }
  });
  it("accepts only RFC asctime day padding", () => {
    expect(providerRetryAfterSeconds("Thu Jan  1 00:01:00 2026", now)).toBe(60);
    expect(providerRetryAfterSeconds("Fri Jan 02 00:01:00 2026", Date.parse("2026-01-02T00:00:00Z"))).toBe(60);
    expect(providerRetryAfterSeconds("Thu Jan 1 00:01:00 2026", now)).toBeUndefined();
    expect(providerRetryAfterSeconds("Thu Jan  01 00:01:00 2026", now)).toBeUndefined();
  });
  it("accepts the HTTP-date leap second", () => {
    expect(providerRetryAfterSeconds("Sat, 31 Dec 2016 23:59:60 GMT", Date.parse("2016-12-31T23:59:55Z"))).toBe(5);
    expect(providerRetryAfterSeconds("Thu, 01 Jan 2026 00:00:60 GMT", Date.parse("2026-01-01T00:00:55Z"))).toBeUndefined();
  });
  it("reconstructs expiry, continuity and saved retries and preempts a retry when credentials change", () => {
    const connection = { config: { sourceTemplateKey: "github", oauth: { connectorProfile: "github.code" } } };
    const github = { userId: "42", login: "owner", installationCount: 1, repositoryCount: 1, repositorySelection: "all" as const,
      installationIds: ["101"], installationOwnerLogins: ["owner"], lastAccessRefreshAt: new Date(now).toISOString() };
    const grant = { providerTenant: { github, oauth: { accessTokenExpiresAt: new Date(now + 8 * 3600_000).toISOString(), refreshedAt: new Date(now).toISOString() } } };
    expect(githubGrantContinuityDeadline(connection, grant)).toBe(now + 7 * 3600_000);
    const retried = { providerTenant: { ...grant.providerTenant, github: { ...github,
      continuityRetry: { at: new Date(now + 10 * 3600_000).toISOString(), attempts: 2, revision: githubContinuityRevision(grant) } } } };
    expect(githubGrantContinuityDeadline(connection, retried)).toBe(now + 10 * 3600_000);
    retried.providerTenant.oauth.accessTokenExpiresAt = new Date(now + 2 * 3600_000).toISOString();
    expect(githubGrantContinuityDeadline(connection, retried)).toBe(now + 3600_000);
    expect(githubGrantContinuityDeadline(connection, { providerTenant: { github } })).toBe(now + 30 * 24 * 3600_000);
    expect(githubGrantContinuityDeadline({ config: {} }, grant)).toBeNull();
  });
});
