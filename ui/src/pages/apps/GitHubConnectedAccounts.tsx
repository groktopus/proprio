import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { githubDeviceApi } from "@/api/github-device";
import { githubNativeGitApi } from "@/api/github-native-git";
import { agentsApi } from "@/api/agents";
import { describeError } from "@/api/errors";
import { repositoryOptionsKey } from "@/components/ProjectRepositoryInput";
import { Button } from "@/components/ui/button";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { Link } from "@/lib/router";
import { GitHubInstallationAgentAccess } from "./GitHubInstallationAgentAccess";

export function GitHubConnectedAccounts({ companyId }: { companyId: string }) {
  const client = useQueryClient();
  const key = ["github-device-accounts", companyId];
  const accounts = useQuery({ queryKey: key, queryFn: () => githubDeviceApi.connectedAccounts(companyId), retry: false });
  const repositories = useQuery({ queryKey: ["github-device-repositories", companyId],
    queryFn: () => githubDeviceApi.repositories(companyId), retry: false, enabled: Boolean(accounts.data?.length) });
  const grants = useQuery({ queryKey: ["github-native-git", companyId, "managed"],
    queryFn: () => githubNativeGitApi.listManaged(companyId), retry: false, enabled: Boolean(accounts.data?.length) });
  const eligibleAgents = useQuery({ queryKey: ["github-native-git", companyId, "managed-eligible-agents"],
    queryFn: () => githubNativeGitApi.managedEligibleAgents(companyId), retry: false, enabled: Boolean(accounts.data?.length) });
  const agents = useQuery({ queryKey: ["agents", companyId], queryFn: () => agentsApi.list(companyId), retry: false,
    enabled: Boolean(accounts.data?.length) });
  const [confirming, setConfirming] = useState<string>();
  const disconnect = useMutation({
    mutationFn: (id: string) => githubDeviceApi.disconnect(companyId, id),
    onSuccess: async () => {
      setConfirming(undefined);
      await Promise.all([
        key,
        repositoryOptionsKey(companyId),
        ["github-device-repositories", companyId],
        ["github-native-git", companyId],
        ["github-native-git", companyId, "managed"],
        ["github-native-git", companyId, "managed-eligible-agents"],
      ].map(queryKey => client.invalidateQueries({ queryKey })));
    },
  });
  if (accounts.isPending) return <p role="status">Checking connected accounts…</p>;
  if (accounts.isError) return <div role="alert">{describeError(accounts.error).body}
    <Button type="button" variant="ghost" onClick={() => void accounts.refetch()}>Try again</Button>
  </div>;
  return <section aria-label="Connected GitHub accounts" className="flex w-full flex-col items-start gap-3">
    <h2 className="text-sm font-medium">GitHub access</h2>
    {!accounts.data.length ? <p role="status">No GitHub account is connected to this company yet.</p> : accounts.data.map(account => {
      const repos = repositories.data?.filter(repository => repository.installationId === account.installationId) ?? [];
      const canPush = repos.some(repository => ["write", "admin"].includes(repository.capabilities?.contents ?? ""));
      const canCreatePullRequests = repos.some(repository => ["write", "admin"].includes(repository.capabilities?.pullRequests ?? ""));
      return <article key={account.installationId} className="flex w-full flex-col items-start gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={ANALYTICS_MASK_CLASS}>{account.ownerLogin}</span>
          <span className="text-sm text-muted-foreground">Installation saved for this company · GitHub access is checked again before runs</span>
          <Button asChild type="button" variant="outline"><Link to="/apps/connect?source=github&signin=1">Reconnect</Link></Button>
          {confirming === account.installationId ? <>
            <p>Disconnect this account from all projects in this company? Previously issued GitHub tokens can remain valid for up to one hour.</p>
            <Button type="button" variant="outline" disabled={disconnect.isPending}
              onClick={() => disconnect.mutate(account.installationId)}>Confirm disconnect</Button>
            <Button type="button" variant="ghost" disabled={disconnect.isPending} onClick={() => setConfirming(undefined)}>Cancel</Button>
          </> : <Button type="button" variant="ghost" onClick={() => setConfirming(account.installationId)}>Disconnect</Button>}
        </div>
        {repositories.isPending && <p role="status">Loading available repositories…</p>}
        {repositories.isError && <div role="alert" className="flex flex-wrap items-center gap-2">
          <span>{describeError(repositories.error).body}</span>
          <Button type="button" variant="ghost" disabled={repositories.isFetching}
            onClick={() => void repositories.refetch()}>Try again</Button>
        </div>}
        {repositories.data && <div className="flex w-full flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Repositories available to projects ({repos.length})</h3>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" disabled={repositories.isFetching}
                onClick={() => void repositories.refetch()}>Refresh repositories</Button>
              <Button asChild variant="outline"><a href="https://github.com/settings/installations" target="_blank" rel="noreferrer">Manage repository access</a></Button>
            </div>
          </div>
          {!repos.length ? <p role="status">No repositories are currently shared with this company. Select repositories in GitHub, then refresh.</p> :
            <ul className="flex w-full flex-col gap-2">
              {repos.map(repository => <li key={repository.repositoryId} className="flex flex-wrap items-start justify-between gap-2">
                <a href={repository.url} target="_blank" rel="noreferrer"
                  className={`underline underline-offset-4 ${repository.private ? ANALYTICS_MASK_CLASS : ""}`}>{repository.fullName}</a>
                <span className="text-sm text-muted-foreground">
                  {repository.capabilities
                    ? [
                      repository.capabilities.contents === "read" && "Clone and read",
                      repository.capabilities.contents === "write" && "Clone and read",
                      repository.capabilities.contents === "admin" && "Repository administration",
                      ["write", "admin"].includes(repository.capabilities.contents ?? "") && "Push branches",
                      repository.capabilities.pullRequests === "read" && "Read pull requests",
                      repository.capabilities.pullRequests === "write" && "Open pull requests",
                      repository.capabilities.pullRequests === "admin" && "Pull request administration",
                    ].filter(Boolean).join(" · ") || (repository.capabilities.contents === null || repository.capabilities.pullRequests === null ? "GitHub did not report permissions" : "No Git access reported")
                    : "Access details unavailable"}
                </span>
              </li>)}
            </ul>}
          <p className="text-sm text-muted-foreground">Repositories appear in project setup. An agent also needs access to the project and an active GitHub grant.</p>
        </div>}
        {grants.isPending || eligibleAgents.isPending || agents.isPending ? <p role="status">Loading agent access…</p> : null}
        {(grants.isError || eligibleAgents.isError || agents.isError) && <div role="alert" className="flex flex-wrap items-center gap-2">
          <span>Agent access management is unavailable. Projects can still use connected repositories where supported.</span>
          <Button type="button" variant="ghost" onClick={() => {
            void grants.refetch(); void eligibleAgents.refetch(); void agents.refetch();
          }}>Try again</Button>
        </div>}
        {grants.data && eligibleAgents.data && agents.data && <GitHubInstallationAgentAccess key={`${companyId}:${account.appId}:${account.installationId}`}
          companyId={companyId} account={account} repositories={repositories.data ?? []} agents={agents.data}
          eligibleAgentIds={eligibleAgents.data} grants={grants.data} />}
      </article>;
    })}
    {disconnect.isError && <p role="alert">{describeError(disconnect.error).body}</p>}
    <details className="w-full text-sm">
      <summary className="cursor-pointer font-medium">Advanced self-hosted GitHub App setup</summary>
      <div className="flex flex-col items-start gap-2 py-2">
        <p>Existing self-hosted App grants stay separate from this company connection. Switching does not migrate or expand those grants.</p>
        <Button asChild variant="outline"><Link to="/apps/connect?source=github&nativeGit=1">Open advanced App setup</Link></Button>
      </div>
    </details>
  </section>;
}
