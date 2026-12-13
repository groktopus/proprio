import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@/lib/router";
import { parseGitHubSkillRepositoryUrl } from "@groktopus/shared";
import { copyTextToClipboard } from "@/lib/clipboard";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { api, ApiError } from "@/api/client";
import { Button } from "./ui/button";

/** Returns a repository name only for an unambiguous, credential-free GitHub clone failure. */
export function taskGitHubRecoveryRepository(
  result: Record<string, unknown> | null | undefined,
  workspaceUrl?: string | null,
): string | undefined {
  const failure = asRecord(result?.connectionFailure);
  const recovery = asRecord(result?.executionRecovery);
  if (failure?.provider !== "git" || failure.operation !== "clone"
    || !["authentication_failed", "repository_unavailable"].includes(String(failure.reason))
    || recovery?.kind !== "bootstrap" || recovery.providerWorkStarted !== false) return undefined;

  const validation = asRecord(result?.workspaceValidation);
  const failures = Array.isArray(validation?.materializationFailures) ? validation.materializationFailures : [];
  const repos = failures.map((entry) => {
    const repoUrl = asRecord(entry)?.repoUrl;
    return typeof repoUrl === "string" ? safeGitHubRepositoryName(repoUrl) : undefined;
  });
  if (repos.length) {
    const distinct = [...new Set(repos)];
    return distinct.length === 1 && distinct[0] ? distinct[0] : undefined;
  }
  return typeof workspaceUrl === "string"
    ? safeGitHubRepositoryName(workspaceUrl)
    : undefined;
}

export function taskGitHubRecoveryManagementState(input: {
  pending: boolean;
  error: unknown;
  available?: boolean;
}): "checking" | "request" | "retry" | "manage" | "setup" {
  if (input.pending) return "checking";
  if (input.error instanceof ApiError) return input.error.status === 403 ? "request" : "retry";
  if (input.error) return "retry";
  return input.available ? "manage" : "setup";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function safeGitHubRepositoryName(value: string): string | undefined {
  const https = parseGitHubSkillRepositoryUrl(value)?.fullName;
  if (https) return https.toLowerCase();
  const ssh = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(value.trim());
  if (!ssh) return undefined;
  const owner = ssh[1];
  const repository = ssh[2]?.replace(/\.git$/i, "");
  if (!owner || !repository || repository === "." || repository === ".." || repository.includes(":") || repository.includes("@")) return undefined;
  return `${owner}/${repository}`.toLowerCase();
}

export function TaskGitHubRepositoryRecovery({
  companyId,
  repository,
  authenticationFailed,
  projectName,
  returnTo,
}: {
  companyId: string;
  repository: string;
  authenticationFailed: boolean;
  projectName?: string;
  returnTo: string;
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const managementAccess = useQuery({
    queryKey: ["github-device", companyId, "availability"],
    queryFn: () => api.get<{ available: boolean }>(`/companies/${companyId}/github-device`),
    retry: false,
  });
  const managementState = taskGitHubRecoveryManagementState({
    pending: managementAccess.isPending,
    error: managementAccess.error,
    available: managementAccess.data?.available,
  });
  const resumeState = { returnTo };
  return (
    <section aria-label="GitHub repository recovery" className="flex flex-col items-start gap-2 rounded-md border border-border px-3 py-3 text-sm">
      <p className="font-medium">GitHub could not check out <span className={ANALYTICS_MASK_CLASS}>{repository}</span>.</p>
      {authenticationFailed ? (
        <p className="text-muted-foreground">Reconnect or reauthorize GitHub for this company, then retry the task. The failed checkout did not start task work.</p>
      ) : (
        <p className="text-muted-foreground">Confirm this repository exists, the GitHub App is approved for its organization, and the repository is shared with this project before retrying.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {managementState === "checking" ? (
          <p role="status" className="text-muted-foreground">Checking repository management access…</p>
        ) : managementState === "request" ? (
          <Button type="button" variant="outline" size="sm" onClick={() => {
            const request = `Please grant this Proprio project access to GitHub repository ${repository}${projectName ? ` for project ${projectName}` : ""}.`;
            void copyTextToClipboard(request).then(() => { setCopied(true); setCopyFailed(false); }, () => setCopyFailed(true));
          }}>
            {copied ? "Access request copied" : "Copy access request"}
          </Button>
        ) : managementState === "retry" ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-destructive">Couldn’t check repository management access.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void managementAccess.refetch()}>Try again</Button>
          </div>
        ) : managementState === "manage" ? (
          <Link className="text-primary underline-offset-4 hover:underline" to="/apps/connect?source=github" state={resumeState}>
            Manage repository access
          </Link>
        ) : (
          <Link className="text-primary underline-offset-4 hover:underline" to="/apps/connect?source=github" state={resumeState}>
            Set up GitHub access
          </Link>
        )}
        <span className="text-muted-foreground">Your task remains available. Retry it after access is restored.</span>
      </div>
      {copyFailed && <p role="alert" className="text-destructive">Could not copy the request. Ask a project manager to add <span className={ANALYTICS_MASK_CLASS}>{repository}</span>.</p>}
    </section>
  );
}
