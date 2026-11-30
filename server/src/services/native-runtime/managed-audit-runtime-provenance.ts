import { and, eq, inArray } from "drizzle-orm";
import { companySkillVersions, companySkills, type Db } from "@groktopus/db";
import type { ToolRunRuntimeProvenance } from "@groktopus/shared";
import { parseNativeExecutionInput } from "../../vendor/proprio-runner/index.js";
import { skillAccessService } from "../skill-access.js";
import type { AuthorizationActor } from "../authorization.js";

const unknown: ToolRunRuntimeProvenance = { source: "unknown" };

function readNativeModelFallback(value: unknown, admittedModel: string | null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const requestedModel = record.requestedModel;
  const effectiveModel = record.effectiveModel;
  const codexCliVersion = record.codexCliVersion;
  const boundedIdentity = (candidate: unknown, max: number) => typeof candidate === "string"
    && candidate.length > 0 && candidate.length <= max && candidate === candidate.trim()
    && !/[\u0000-\u001f\u007f]/.test(candidate);
  if (!boundedIdentity(requestedModel, 200) || !boundedIdentity(effectiveModel, 200)
    || requestedModel === effectiveModel || effectiveModel !== admittedModel
    || typeof codexCliVersion !== "string" || !boundedIdentity(codexCliVersion, 80)
    || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(codexCliVersion)) return null;
  return effectiveModel as string;
}

/** Project only validated native admission fields and skills readable by this actor. */
export async function managedAuditRuntimeProvenance(db: Db, actor: AuthorizationActor, run: {
  id: string;
  companyId: string;
  agentId: string;
  issueId: string | null;
  runtimeMode: string | null;
  driverKind: string | null;
  driverVersion: string | null;
  runnerProfileJson: Record<string, unknown> | null;
}): Promise<ToolRunRuntimeProvenance> {
  if (run.runtimeMode !== "native") return unknown;
  try {
    const input = parseNativeExecutionInput(run.runnerProfileJson?.nativeExecutionInput);
    if (input.binding.runId !== run.id || input.binding.companyId !== run.companyId
      || input.binding.agentId !== run.agentId || input.binding.issueId !== run.issueId
      || !("runtimeContext" in input)) return unknown;

    const context = input.runtimeContext;
    const ids = [...new Set(context.skills.flatMap(skill => skill.versionId ? [skill.versionId] : []))];
    const visible = new Map<string, { key: string; versionId: string; bundleDigest: string }>();
    if (ids.length) {
      const condition = await skillAccessService(db, actor).condition(run.companyId);
      const rows = await db.select({
        versionId: companySkillVersions.id,
        key: companySkills.key,
      }).from(companySkillVersions).innerJoin(companySkills,
        eq(companySkillVersions.companySkillId, companySkills.id)).where(and(
        eq(companySkillVersions.companyId, run.companyId),
        eq(companySkills.companyId, run.companyId),
        inArray(companySkillVersions.id, ids),
        condition,
      ));
      for (const row of rows) {
        const admitted = context.skills.find(skill => skill.versionId === row.versionId && skill.key === row.key);
        if (admitted && /^[a-f0-9]{64}$/.test(admitted.bundle.digest)) {
          visible.set(row.versionId, { key: row.key, versionId: row.versionId, bundleDigest: admitted.bundle.digest });
        }
      }
    }
    const fallbackModel = input.provider.kind === "codex"
      ? readNativeModelFallback(run.runnerProfileJson?.nativeModelFallback, input.provider.model ?? null)
      : null;
    return {
      source: "native_admission",
      provider: input.provider.kind,
      providerAgent: input.provider.kind === "acpx" ? input.provider.agent : null,
      model: fallbackModel ?? input.provider.model ?? null,
      modelSource: fallbackModel ? "compatibility_fallback" : "admission",
      driverKind: run.driverKind ?? "unknown",
      driverVersion: run.driverVersion ?? "unknown",
      runtimeContextDigest: /^[a-f0-9]{64}$/.test(context.aggregateDigest) ? context.aggregateDigest : null,
      mcpAssignmentDigest: context.mcp && /^[a-f0-9]{64}$/.test(context.mcp.digest) ? context.mcp.digest : null,
      skills: context.skills.flatMap(skill => skill.versionId && visible.has(skill.versionId)
        ? [visible.get(skill.versionId)!] : []),
    };
  } catch {
    return unknown;
  }
}
