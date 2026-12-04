import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { githubDeviceApi, githubDeviceRepositoriesKey, type GitHubDeviceRepository } from "@/api/github-device";
import { describeError } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { projectGitHubAvailabilityKey } from "@/components/ProjectGitHubRepositoryDialog";

export function GitHubDeviceRepositories({ companyId }: { companyId: string }) {
  const client = useQueryClient();
  const [selected, setSelected] = useState<GitHubDeviceRepository | null>(null);
  const queryKey = githubDeviceRepositoriesKey(companyId);
  const availability = useQuery({
    queryKey: projectGitHubAvailabilityKey(companyId),
    queryFn: () => githubDeviceApi.availability(companyId), retry: false,
  });
  const repositories = useQuery({
    queryKey, queryFn: () => githubDeviceApi.repositories(companyId), retry: false,
  });
  const disconnect = useMutation({
    mutationFn: (binding: GitHubDeviceRepository) => githubDeviceApi.disconnect(companyId, binding),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey });
      setSelected(null);
    },
  });

  if (!availability.data?.available && !repositories.data?.length) return null;
  return (
    <section aria-label="GitHub project access" className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <h2 className="text-lg font-semibold">GitHub project access</h2>
      {repositories.isPending && <p role="status" className="text-sm">Loading repositories…</p>}
      {repositories.isError && <p role="alert" className="text-sm text-destructive">{describeError(repositories.error).body}</p>}
      {repositories.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">Connect GitHub from a project’s repository settings.</p>
      )}
      {repositories.data?.map(binding => (
        <div key={`${binding.appId}:${binding.repository}`} className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 break-all text-sm">
            <div>{binding.repository}</div>
            {!binding.ready && <div className="text-muted-foreground">Reconnect from project settings</div>}
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => { disconnect.reset(); setSelected(binding); }}>
            Disconnect
          </Button>
        </div>
      ))}
      {selected && <Dialog open onOpenChange={(open) => { if (!open && !disconnect.isPending) setSelected(null); }}>
        <DialogContent showCloseButton={false}>
          <DialogTitle>Disconnect {selected.repository}?</DialogTitle>
          <DialogDescription>
            Agents in this company will stop receiving new GitHub credentials for this repository.
          </DialogDescription>
          {disconnect.isError && <p role="alert" className="text-sm text-destructive">{describeError(disconnect.error).body}</p>}
          <DialogFooter className="sm:justify-between">
            <Button type="button" variant="ghost" disabled={disconnect.isPending} onClick={() => setSelected(null)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={disconnect.isPending} onClick={() => disconnect.mutate(selected)}>
              {disconnect.isPending ? "Disconnecting…" : "Disconnect repository"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </section>
  );
}
