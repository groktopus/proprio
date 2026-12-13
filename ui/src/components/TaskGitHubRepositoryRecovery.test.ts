import { describe, expect, it } from "vitest";
import { ApiError } from "@/api/client";
import { taskGitHubRecoveryManagementState, taskGitHubRecoveryRepository } from "./TaskGitHubRepositoryRecovery";

const recovery = { kind: "bootstrap", providerWorkStarted: false };
const authenticationFailure = { schemaVersion: 1, provider: "git", operation: "clone", reason: "authentication_failed" };

describe("task GitHub repository recovery", () => {
  it("names a single repository from the failed checkout", () => {
    expect(taskGitHubRecoveryRepository({
      executionRecovery: recovery,
      connectionFailure: authenticationFailure,
      workspaceValidation: { materializationFailures: [{ repoUrl: "https://github.com/Acme/Private.git" }] },
    }, "https://github.com/acme/other")).toBe("acme/private");
    expect(taskGitHubRecoveryRepository({ executionRecovery: recovery, connectionFailure: authenticationFailure }, "git@github.com:Acme/Private.git")).toBe("acme/private");
  });

  it("rejects unrelated, ambiguous, unproven, and credential-bearing repository URLs", () => {
    expect(taskGitHubRecoveryRepository({ connectionFailure: authenticationFailure }, "https://github.com/acme/private")).toBeUndefined();
    expect(taskGitHubRecoveryRepository({ executionRecovery: recovery, connectionFailure: { ...authenticationFailure, reason: "connection_timeout" } }, "https://github.com/acme/private")).toBeUndefined();
    expect(taskGitHubRecoveryRepository({ executionRecovery: recovery, connectionFailure: authenticationFailure,
      workspaceValidation: { materializationFailures: [
        { repoUrl: "https://github.com/acme/private" }, { repoUrl: "https://github.com/acme/other" },
      ] },
    })).toBeUndefined();
    expect(taskGitHubRecoveryRepository({ executionRecovery: recovery, connectionFailure: authenticationFailure }, "https://user:secret@github.com/acme/private")).toBeUndefined();
  });

  it("distinguishes management access, access denial, unavailable checks, and setup", () => {
    expect(taskGitHubRecoveryManagementState({ pending: true, error: null })).toBe("checking");
    expect(taskGitHubRecoveryManagementState({ pending: false, error: new ApiError("Forbidden", 403, {}) })).toBe("request");
    expect(taskGitHubRecoveryManagementState({ pending: false, error: new ApiError("Unavailable", 503, {}) })).toBe("retry");
    expect(taskGitHubRecoveryManagementState({ pending: false, error: null, available: true })).toBe("manage");
    expect(taskGitHubRecoveryManagementState({ pending: false, error: null, available: false })).toBe("setup");
  });
});
