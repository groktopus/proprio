import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { githubDeviceApi, githubDeviceRepositoriesKey } from "@/api/github-device";
import { Button } from "./ui/button";
import { parseProjectGitHubRepository, ProjectGitHubRepositoryDialog, projectGitHubAvailabilityKey } from "./ProjectGitHubRepositoryDialog";

export function taskGitHubRecoveryRepository(result: Record<string, unknown> | null | undefined, workspaceUrl?: string | null) {
  const failure = result?.connectionFailure;
  if (!failure || typeof failure !== "object" || !("provider" in failure) || failure.provider !== "git"
    || !("operation" in failure) || failure.operation !== "clone" || !("reason" in failure)
    || (failure.reason !== "authentication_failed" && failure.reason !== "repository_unavailable")) return undefined;
  const validation = result?.workspaceValidation;
  const sources = validation && typeof validation === "object" && "materializationFailures" in validation
    ? validation.materializationFailures : null;
  if (!Array.isArray(sources) || sources.length === 0) {
    return workspaceUrl ? parseProjectGitHubRepository(workspaceUrl) : undefined;
  }
  const repositories = new Set(sources.map((source: unknown) => {
    if (!source || typeof source !== "object" || !("repoUrl" in source) || typeof source.repoUrl !== "string") return undefined;
    return parseProjectGitHubRepository(source.repoUrl);
  }));
  if (repositories.size !== 1) return undefined;
  return repositories.values().next().value;
}

export function TaskGitHubRepositoryRecovery({ companyId, repository }: { companyId: string; repository: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const client = useQueryClient();
  const availability = useQuery({
    queryKey: projectGitHubAvailabilityKey(companyId),
    queryFn: () => githubDeviceApi.availability(companyId),
    retry: false,
  });
  const repositoriesKey = githubDeviceRepositoriesKey(companyId);
  const repositories = useQuery({
    queryKey: repositoriesKey,
    queryFn: () => githubDeviceApi.repositories(companyId),
    enabled: availability.data?.available === true,
    retry: false,
  });
  const connected = repositories.data?.some(binding => binding.ready && binding.repository === repository) === true;
  if (!availability.data?.available || !repositories.isSuccess) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {connected ? (
        <p ref={status} tabIndex={-1} role="status" className="text-muted-foreground">
          GitHub is connected for {repository}. You can retry the task when ready.
        </p>
      ) : (
        <Button ref={trigger} type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          Connect GitHub
        </Button>
      )}
      {open && <ProjectGitHubRepositoryDialog companyId={companyId} initialRepository={repository}
        onClose={() => setOpen(false)}
        onReturnFocus={() => (trigger.current ?? status.current)?.focus()}
        onSave={async () => {
          await client.invalidateQueries({ queryKey: repositoriesKey });
          setOpen(false);
        }} />}
    </div>
  );
}
