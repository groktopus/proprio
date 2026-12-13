import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Project } from "@groktopus/shared";
import { projectsApi } from "@/api/projects";
import { toolsApi } from "@/api/tools";
import { queryKeys } from "@/lib/queryKeys";
import { repositoryOptionsKey } from "./ProjectRepositoryInput";
import { ConnectionSetupFlow } from "@/features/connections/ConnectionSetupFlow";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { cn } from "@/lib/utils";

export function ProjectGitAuthorization({ project }: { project: Project }) {
  const client = useQueryClient();
  const key = ["project-git-authorization", project.companyId, project.id];
  const authorization = useQuery({
    queryKey: key,
    queryFn: () => projectsApi.gitAuthorization(project.id),
  });
  const [selected, setSelected] = useState<string>("");
  const [connecting, setConnecting] = useState(false);
  const [setupCompleted, setSetupCompleted] = useState(false);
  const save = useMutation({
    mutationFn: (grantId: string | null) => projectsApi.setGitAuthorization(project.id, grantId),
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setSelected("");
    },
  });
  const data = authorization.data;
  const gallery = useQuery({
    queryKey: queryKeys.apps.gallery(project.companyId),
    queryFn: () => toolsApi.listGallery(project.companyId),
    enabled: data?.options.length === 0,
  });
  const accountSignInMethod = gallery.data?.apps.find(app => app.slug === "github")?.methods
    .find(method => method.auth === "oauth" && method.connectorProfile === "github.code");
  const selectedGrant = data?.options.find(option => option.grantId === selected)?.grantId
    ?? (data?.options.length === 1 ? data.options[0]?.grantId : undefined);
  return (
    <section aria-label="Background GitHub authorization" className="flex flex-col gap-3 py-4">
      <h3 className="text-sm font-medium">Background GitHub authorization</h3>
      <p className="text-sm text-muted-foreground">
        Allow this project’s workspace provider to use your GitHub Connector for repository provisioning and maintenance
        until revoked. This shares the Connector credential with the provider using its existing GitHub permissions.
        Project repository editors can add repositories covered by this connection. Manage repository access in the GitHub connection.
        Task runs continue to use their own identity.
      </p>
      {data?.grantId && (
        <p role="status" className={cn("text-sm", ANALYTICS_MASK_CLASS)}>
          Authorized:{" "}
          {data.options.find((option) => option.grantId === data.grantId)?.login ??
            "selected grant (unavailable or owned by another member)"}
        </p>
      )}
      {data && (
        <div className="flex flex-wrap gap-2">
          {data.options.length > 0 && <>
            <Select value={selectedGrant ?? ""} onValueChange={setSelected} disabled={save.isPending}>
              <SelectTrigger aria-label="Your GitHub authorization" className={ANALYTICS_MASK_CLASS}>
                <SelectValue placeholder="Select your GitHub account" />
              </SelectTrigger>
              <SelectContent>
                {data.options.map((option) => (
                  <SelectItem key={option.grantId} value={option.grantId} className={ANALYTICS_MASK_CLASS}>
                    {option.login} · {option.connectionName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button type="button" disabled={!selectedGrant || selectedGrant === data.grantId || save.isPending}
              onClick={() => { if (selectedGrant) save.mutate(selectedGrant); }}>
              Authorize project
            </Button>
          </>}
          {data.grantId && (
            <Button variant="outline" disabled={save.isPending} onClick={() => save.mutate(null)}>
              Revoke authorization
            </Button>
          )}
        </div>
      )}
      {data && !data.options.length && (
        <div className="flex flex-col items-start gap-2">
          {!accountSignInMethod && (gallery.isPending
            ? <p role="status" className="text-sm text-muted-foreground">Checking GitHub sign-in availability…</p>
            : gallery.isError
              ? <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="text-sm text-destructive">Couldn’t check GitHub sign-in availability.</p>
                <Button type="button" variant="outline" onClick={() => void gallery.refetch()}>Try again</Button>
              </div>
              : <p role="status" className="text-sm text-muted-foreground">
                GitHub account sign-in is unavailable on this instance. Background access requires a GitHub App authorization.
              </p>)}
          {accountSignInMethod && <>
          <p className="text-sm text-muted-foreground">Connect your GitHub account to authorize this project.</p>
          {setupCompleted && !authorization.isFetching && <p role="status" className="text-sm text-muted-foreground">
            No eligible GitHub account was added. Background access requires a personal GitHub App authorization installed for this company.
          </p>}
          <Dialog open={connecting} onOpenChange={setConnecting}>
            <DialogTrigger asChild><Button type="button">Connect GitHub account</Button></DialogTrigger>
            <DialogContent showCloseButton={false} aria-describedby={undefined} className="max-h-(--sz-calc-18) overflow-y-auto sm:max-w-2xl">
              <DialogTitle className="sr-only">Connect GitHub account</DialogTitle>
              <ConnectionSetupFlow host="dialog" serviceSlug="github" requiredMethodKey={accountSignInMethod.key}
                forceNewConnection onCancel={() => setConnecting(false)}
                onComplete={() => {
                  setConnecting(false);
                  setSetupCompleted(true);
                  void client.invalidateQueries({ queryKey: key });
                  void client.invalidateQueries({ queryKey: repositoryOptionsKey(project.companyId) });
                }} />
            </DialogContent>
          </Dialog>
          </>}
        </div>
      )}
      {(authorization.error || save.error) && (
        <p role="alert" className="text-sm text-destructive">
          {(authorization.error || save.error)?.message}
        </p>
      )}
    </section>
  );
}
