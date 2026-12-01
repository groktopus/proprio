import { describe, expect, it } from "vitest";
import { wizardPreviewTestEvidence } from "./wizard-preview-evidence";

describe("wizard preview test evidence", () => {
  it("emits native Claude evidence when the resolved runner is native", () => {
    expect(wizardPreviewTestEvidence("claude_local", undefined, "proprio")).toMatchObject({
      adapterType: "proprio_runner",
      status: "pass",
      checks: [{ code: "claude_hello_probe_passed" }],
    });
  });

  it("honors an explicit Legacy probe even when preview defaults to native", () => {
    expect(wizardPreviewTestEvidence("claude_local", "legacy", "proprio")).toMatchObject({
      adapterType: "claude_local",
      status: "pass",
      checks: [{ code: "claude_hello_probe_passed" }],
    });
  });

  it("emits the native Codex check with native adapter evidence", () => {
    expect(wizardPreviewTestEvidence("codex_local", undefined, "proprio")).toMatchObject({
      adapterType: "proprio_runner",
      status: "pass",
      checks: [{ code: "proprio_runner_codex_hello_probe_passed" }],
    });
  });
});
