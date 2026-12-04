import { describe, expect, it } from "vitest";
import { taskGitHubRecoveryRepository } from "./TaskGitHubRepositoryRecovery";

const connectionFailure = { schemaVersion: 1, provider: "git", operation: "clone", reason: "authentication_failed" };

describe("task GitHub repository recovery", () => {
  it("uses the repository identified by the failed checkout", () => {
    expect(taskGitHubRecoveryRepository({
      connectionFailure,
      workspaceValidation: { materializationFailures: [{ repoUrl: "https://github.com/Acme/Private.git" }] },
    }, "https://github.com/acme/other")).toBe("acme/private");
  });

  it("does not suggest a connection for unrelated or ambiguous failures", () => {
    expect(taskGitHubRecoveryRepository({
      connectionFailure: { ...connectionFailure, reason: "connection_timeout" },
    }, "https://github.com/acme/private")).toBeUndefined();
    expect(taskGitHubRecoveryRepository({
      connectionFailure,
      workspaceValidation: { materializationFailures: [
        { repoUrl: "https://github.com/acme/private" }, { repoUrl: "https://github.com/acme/other" },
      ] },
    })).toBeUndefined();
    expect(taskGitHubRecoveryRepository({ connectionFailure }, "https://gitlab.com/acme/private")).toBeUndefined();
  });
});
