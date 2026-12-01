import { beforeEach, describe, expect, it } from "vitest";
import {
  resetOnboardingFixtureState,
  setOnboardingFixtureState,
  storybookEnvironmentTest,
} from "./onboardingEnvironment";

describe("onboarding environment test fixture", () => {
  beforeEach(() => resetOnboardingFixtureState());

  it("returns inference evidence for saved credentials when host auth is absent", () => {
    setOnboardingFixtureState({ authSignal: "absent" });

    for (const adapterType of ["claude_local", "codex_local"]) {
      expect(storybookEnvironmentTest(adapterType, true)).toMatchObject({
        adapterType,
        status: "pass",
        checks: [expect.objectContaining({
          code: `${adapterType.replace(/_local$/, "")}_hello_probe_passed`,
          level: "info",
        })],
      });
    }
  });

  it("keeps unauthenticated host fixtures warning without inference evidence", () => {
    setOnboardingFixtureState({ authSignal: "absent" });

    expect(storybookEnvironmentTest("claude_local")).toMatchObject({
      status: "warn",
      checks: [expect.objectContaining({ code: "adapter_auth_missing" })],
    });
  });
});
