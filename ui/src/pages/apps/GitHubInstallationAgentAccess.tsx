import { useEffect, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { GitHubDeviceRepository } from "@/api/github-device";
import { githubNativeGitApi, type GitHubNativeManagedGrantSummary } from "@/api/github-native-git";
import type { Agent } from "@groktopus/shared";
import { describeError } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";

type Installation = { appId: string; installationId: string; ownerLogin: string };

export function GitHubInstallationAgentAccess({ companyId, account, repositories, agents, eligibleAgentIds, grants }: {
  companyId: string;
  account: Installation;
  repositories: GitHubDeviceRepository[];
  agents: Agent[];
  eligibleAgentIds: string[];
  grants: GitHubNativeManagedGrantSummary[];
}) {
  const client = useQueryClient();
  const [agentId, setAgentId] = useState("");
  const [allowPush, setAllowPush] = useState(false);
  const [allowPullRequests, setAllowPullRequests] = useState(false);
  const [granting, setGranting] = useState<string>();
  const [error, setError] = useState<string>();
  const repos = repositories.filter(repository => repository.installationId === account.installationId);
  const matchingGrants = grants.filter(grant => grant.installationId === account.installationId && grant.appId === account.appId);
  const canRead = repos.some(repository => ["read", "write", "admin"].includes(repository.capabilities?.contents ?? ""));
  const canPush = repos.some(repository => ["write", "admin"].includes(repository.capabilities?.contents ?? ""));
  const canCreatePullRequests = repos.some(repository => ["write", "admin"].includes(repository.capabilities?.pullRequests ?? ""));
  const formAvailable = canRead && eligibleAgentIds.length > 0;

  useEffect(() => { if (!canPush) setAllowPush(false); }, [canPush]);
  useEffect(() => { if (!canCreatePullRequests) setAllowPullRequests(false); }, [canCreatePullRequests]);

  async function revoke(grant: GitHubNativeManagedGrantSummary) {
    setGranting(grant.id);
    setError(undefined);
    try {
      await githubNativeGitApi.revokeManaged(companyId, grant.id);
      await client.invalidateQueries({ queryKey: ["github-native-git", companyId, "managed"] });
    } catch (failure) { setError(describeError(failure).body); }
    finally { setGranting(undefined); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!agentId || !canRead || (allowPush && !canPush) || (allowPullRequests && !canCreatePullRequests)) return;
    setGranting(account.installationId);
    setError(undefined);
    try {
      await githubNativeGitApi.configureManaged(companyId, { agentId, appId: account.appId, installationId: account.installationId,
        push: allowPush, pullRequests: allowPullRequests });
      await client.invalidateQueries({ queryKey: ["github-native-git", companyId, "managed"] });
      setAgentId(""); setAllowPush(false); setAllowPullRequests(false);
    } catch (failure) { setError(describeError(failure).body); }
    finally { setGranting(undefined); }
  }

  return <div className="flex w-full flex-col gap-2">
    <h3 className="text-sm font-medium">Agents allowed to use this GitHub account</h3>
    <p className="text-sm text-muted-foreground">Read access is included. Branch pushes and pull request creation are granted separately. These grants issue scoped run credentials; they do not copy credentials into agent settings.</p>
    <ul className="flex flex-col gap-2">
      {matchingGrants.map(grant => {
        const name = agents.find(agent => agent.id === grant.agentId)?.name ?? "Agent";
        const access = ["Read", grant.push && "Push branches", grant.pullRequests && "Open pull requests"].filter(Boolean).join(" · ");
        return <li key={grant.id} className="flex flex-wrap items-center gap-2">
          <span className={ANALYTICS_MASK_CLASS}>{name}</span>
          <span className="text-sm text-muted-foreground">{access} · {grant.status === "active" ? "Active" : "Needs review"}</span>
          {grant.status === "active" && <Button type="button" variant="ghost" disabled={granting === grant.id}
            onClick={() => void revoke(grant)}>Revoke</Button>}
        </li>;
      })}
      {!matchingGrants.some(grant => grant.status === "active") &&
        <li className="text-sm text-muted-foreground">No agent currently has an active grant for this account.</li>}
    </ul>
    {formAvailable ? <form className="flex flex-wrap items-end gap-2" onSubmit={event => void submit(event)}>
      <label className="flex flex-col gap-1 text-sm">Agent
        <select value={agentId} required onChange={event => setAgentId(event.target.value)} className="rounded-md border border-input bg-background p-2">
          <option value="">Select an agent</option>
          {agents.filter(agent => eligibleAgentIds.includes(agent.id)).map(agent =>
            <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allowPush} disabled={!canPush}
        onChange={event => setAllowPush(event.target.checked)} />Push branches</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allowPullRequests} disabled={!canCreatePullRequests}
        onChange={event => setAllowPullRequests(event.target.checked)} />Open pull requests</label>
      <Button type="submit" variant="outline" disabled={!agentId || !formAvailable || granting === account.installationId}>Grant agent access</Button>
    </form> : <p className="text-sm text-muted-foreground">
      {eligibleAgentIds.length ? "No repository with read access is available. Refresh repository access before granting an agent." : "No supported shell agents are available for a GitHub grant yet."}
    </p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
