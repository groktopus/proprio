import { describe, expect, it } from "vitest";
import { installationChoiceResolution } from "./github-device-attempts.js";

describe("GitHub device installation choice resolution", () => {
  it("keeps first-time users waiting while the GitHub App is not installed", () => {
    expect(installationChoiceResolution([])).toEqual({ kind: "wait" });
  });

  it("automatically approves the only eligible installation", () => {
    expect(installationChoiceResolution([{ installationId: "101" }])).toEqual({
      kind: "approve", installation: { installationId: "101" },
    });
  });

  it("requires a person to choose when authority spans several installations", () => {
    expect(installationChoiceResolution([{ id: "101" }, { id: "202" }])).toEqual({ kind: "select" });
  });
});
