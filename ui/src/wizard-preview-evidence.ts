type PreviewRunner = "legacy" | "proprio";

/** Return the fake test result the preview server should emit for its chosen runner. */
export function wizardPreviewTestEvidence(
  adapterType: string,
  requestedRunner: unknown,
  defaultRunner: PreviewRunner,
) {
  const runner = requestedRunner === "legacy" || requestedRunner === "proprio"
    ? requestedRunner
    : defaultRunner;
  const probePrefix = adapterType.endsWith("_local")
    ? adapterType.slice(0, -"_local".length)
    : adapterType;

  return {
    adapterType: runner === "proprio" ? "proprio_runner" : adapterType,
    status: "pass" as const,
    checks: [{
      code: runner === "proprio" && adapterType === "claude_local"
        ? "claude_hello_probe_passed"
        : `${runner === "proprio" ? "proprio_runner_" : ""}${probePrefix}_hello_probe_passed`,
      level: "info" as const,
      message: "The selected model completed its hello probe.",
    }],
    testedAt: new Date().toISOString(),
  };
}
