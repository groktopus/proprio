import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { githubDeviceApi } from "@/api/github-device";
import { describeError } from "@/api/errors";
import { repositoryOptionsKey } from "@/components/ProjectRepositoryInput";
import { Button } from "@/components/ui/button";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { Link } from "@/lib/router";

export function GitHubConnectedAccounts({ companyId }: { companyId: string }) {
  const client = useQueryClient();
  const key = ["github-device-accounts", companyId];
  const accounts = useQuery({ queryKey: key, queryFn: () => githubDeviceApi.connectedAccounts(companyId), retry: false });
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
      ].map(queryKey => client.invalidateQueries({ queryKey })));
    },
  });
  if (accounts.isPending) return <p role="status">Checking connected accounts…</p>;
  if (accounts.isError) return <div role="alert">{describeError(accounts.error).body}
    <Button type="button" variant="ghost" onClick={() => void accounts.refetch()}>Try again</Button>
  </div>;
  if (!accounts.data.length) return null;
  return <section aria-label="Connected GitHub accounts" className="flex flex-col items-start gap-2">
    <h2 className="text-sm font-medium">Connected accounts</h2>
    {accounts.data.map(account => <div key={account.installationId} className="flex flex-wrap items-center gap-2">
      <span className={ANALYTICS_MASK_CLASS}>{account.ownerLogin}</span>
      {confirming === account.installationId ? <>
        <p>Disconnect this account from all projects in this company? Previously issued GitHub tokens can remain valid for up to one hour.</p>
        <Button type="button" variant="outline" disabled={disconnect.isPending}
          onClick={() => disconnect.mutate(account.installationId)}>Confirm disconnect</Button>
        <Button type="button" variant="ghost" disabled={disconnect.isPending} onClick={() => setConfirming(undefined)}>Cancel</Button>
      </> : <Button type="button" variant="ghost" onClick={() => setConfirming(account.installationId)}>Disconnect</Button>}
    </div>)}
    {disconnect.isError && <p role="alert">{describeError(disconnect.error).body}</p>}
    <Button asChild variant="outline"><Link to="/apps/connect?source=github&nativeGit=1">Manage agent repository access</Link></Button>
  </section>;
}
