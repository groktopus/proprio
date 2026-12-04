import { LegacyProjectRepository } from "./LegacyProjectRepository";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Project, ProjectRepository } from "@groktopus/shared";
import { projectsApi } from "@/api/projects";
import { describeError } from "@/api/errors";
import { queryKeys } from "@/lib/queryKeys";
import { ConnectionSetupFlow } from "@/features/connections/ConnectionSetupFlow";
import { ProjectRepositoryInput, repositoryOptionsKey } from "./ProjectRepositoryInput";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Button } from "./ui/button";
import { githubDeviceApi, githubDeviceRepositoriesKey } from "@/api/github-device";
import { ProjectGitHubRepositoryDialog, projectGitHubAvailabilityKey } from "./ProjectGitHubRepositoryDialog";

export function ProjectRepositories({ project }: { project: Project }) {
  const client = useQueryClient();
  const saved: ProjectRepository[] = project.workspaces.flatMap((workspace) => {
    const id = workspace.metadata?.githubRepositoryId;
    return typeof id === "string" && workspace.repoUrl ? [{ id, fullName: workspace.name, url: workspace.repoUrl, connections: [] }] : [];
  });
  const [draft, setDraft] = useState<ProjectRepository[] | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [pickerRequest, setPickerRequest] = useState(0);
  const resumeAfterConnection = useRef(false);
  const [addingGitHubRepository, setAddingGitHubRepository] = useState(false);
  const addGitHubButton = useRef<HTMLButtonElement>(null);
  const deviceSetup = useQuery({
    queryKey: projectGitHubAvailabilityKey(project.companyId),
    queryFn: () => githubDeviceApi.availability(project.companyId),
    retry: false,
  });
  const save = useMutation({
    mutationFn: () => projectsApi.setRepositories(project.id, (draft ?? saved).map((repo) => repo.id)),
    onSuccess: (updated) => {
      for (const ref of new Set([project.id, project.urlKey])) {
        client.setQueriesData({ queryKey: queryKeys.projects.detail(ref) }, updated);
        void client.invalidateQueries({ queryKey: queryKeys.projects.detail(ref) });
      }
      void client.invalidateQueries({ queryKey: queryKeys.projects.all(project.companyId) });
      void client.invalidateQueries({ queryKey: queryKeys.projects.detail(project.id) });
      setDraft(null);
    },
  });
  return <section aria-label="Repositories" className="flex min-w-0 flex-col gap-4 py-4">
    <ProjectRepositoryInput companyId={project.companyId} selected={draft ?? saved} onChange={(repos) => { setDraft(repos); save.reset(); }}
      onConnect={() => { resumeAfterConnection.current = false; setConnecting(true); }} openRequest={pickerRequest} disabled={save.isPending} />
    {deviceSetup.data?.available && <details className="text-sm">
      <summary className="cursor-pointer">Other repository setup options</summary>
      <Button ref={addGitHubButton} type="button" variant="outline" onClick={() => setAddingGitHubRepository(true)}>Connect a repository by URL</Button>
    </details>}
    {addingGitHubRepository && <ProjectGitHubRepositoryDialog companyId={project.companyId} onClose={() => setAddingGitHubRepository(false)}
      onReturnFocus={() => addGitHubButton.current?.focus()} onSave={async (repository) => {
      const repoUrl = `https://github.com/${repository}`;
      const exists = project.workspaces.some(workspace =>
        workspace.repoUrl?.toLowerCase().replace(/\/$/, "").replace(/\.git$/, "") === repoUrl);
      if (!exists) {
        await projectsApi.createWorkspace(project.id, { name: repository, sourceType: "git_repo", repoUrl }, project.companyId);
      }
      await Promise.all([
        ...[...new Set([project.id, project.urlKey])].map(ref =>
          client.invalidateQueries({ queryKey: queryKeys.projects.detail(ref) })),
        client.invalidateQueries({ queryKey: queryKeys.projects.all(project.companyId) }),
        client.invalidateQueries({ queryKey: githubDeviceRepositoriesKey(project.companyId) }),
      ]);
      setAddingGitHubRepository(false);
    }} />}
    {project.workspaces.filter((workspace) => workspace.repoUrl && !workspace.metadata?.githubRepositoryId).map((workspace) => <LegacyProjectRepository key={workspace.id} workspace={workspace} projectRef={project.urlKey} />)}
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
      {save.status === "error" && <p role="alert" className="mr-auto text-sm text-destructive">{describeError(save.error).body}</p>}
      {save.isSuccess && <span role="status" className="mr-auto text-sm text-muted-foreground">Changes saved</span>}
      {draft && <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => { setDraft(null); save.reset(); }}>Discard changes</Button>}
      <Button type="button" disabled={!draft || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save changes"}</Button>
    </div>
    <Dialog open={connecting} onOpenChange={setConnecting}><DialogContent showCloseButton={false} aria-describedby={undefined}
      onCloseAutoFocus={(event) => { if (resumeAfterConnection.current) event.preventDefault(); }}
      className="max-h-(--sz-calc-18) overflow-y-auto sm:max-w-2xl">
      <DialogTitle className="sr-only">Connect GitHub</DialogTitle>
      <ConnectionSetupFlow host="dialog" serviceSlug="github" forceNewConnection onCancel={() => setConnecting(false)} onComplete={() => {
        resumeAfterConnection.current = true;
        void client.invalidateQueries({ queryKey: repositoryOptionsKey(project.companyId) });
        setPickerRequest((request) => request + 1);
        setConnecting(false);
      }} />
    </DialogContent></Dialog>
  </section>;
}
