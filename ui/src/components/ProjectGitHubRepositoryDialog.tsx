import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { githubNativeRepositorySchema } from "@groktopus/shared";
import { describeError } from "@/api/errors";
import { githubDeviceApi, githubDeviceRepositoriesKey, type GitHubDeviceAttempt } from "@/api/github-device";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export function parseProjectGitHubRepository(input: string) {
  const candidate = input.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "").replace(/\.git$/i, "");
  return githubNativeRepositorySchema.safeParse(candidate).data;
}

export const projectGitHubAvailabilityKey = (companyId: string) => ["github-device", companyId, "availability"];

export function ProjectGitHubRepositoryDialog({ companyId, initialRepository, onClose, onSave, onReturnFocus }: {
  companyId: string;
  initialRepository?: string;
  onClose: () => void;
  onSave: (repository: string) => Promise<void>;
  onReturnFocus?: () => void;
}) {
  const [draft, setDraft] = useState(initialRepository ?? "");
  const [attempt, setAttempt] = useState<GitHubDeviceAttempt | null>(null);
  const [pollError, setPollError] = useState(false);
  const repository = parseProjectGitHubRepository(draft);
  const connected = useQuery({
    queryKey: githubDeviceRepositoriesKey(companyId),
    queryFn: () => githubDeviceApi.repositories(companyId),
    retry: false,
  });
  const alreadyConnected = connected.data?.some(binding => binding.ready && binding.repository === repository) === true;
  const authorizing = attempt?.status === "pending" || attempt?.status === "awaiting_installation";
  const installUrl = attempt?.installationUrl;
  const save = useMutation({ mutationFn: (name: string) => onSave(name) });
  const start = useMutation({
    mutationFn: (name: string) => githubDeviceApi.start(companyId, name),
    onSuccess: (result) => { setAttempt(result); setPollError(false); },
  });
  const cancel = useMutation({
    mutationFn: (id: string) => githubDeviceApi.cancel(companyId, id),
    onSuccess: onClose,
  });
  const busy = start.isPending || cancel.isPending || save.isPending;

  useEffect(() => {
    if (!authorizing || !attempt || pollError || cancel.isPending) return;
    let active = true;
    const delay = Math.max(1000, Math.min(Date.parse(attempt.nextPollAt), Date.parse(attempt.expiresAt)) - Date.now());
    const timer = window.setTimeout(() => {
      void githubDeviceApi.poll(companyId, attempt.id).then(
        (result) => { if (active) setAttempt(result); },
        () => { if (active) setPollError(true); },
      );
    }, delay);
    return () => { active = false; window.clearTimeout(timer); };
  }, [attempt, authorizing, cancel.isPending, companyId, pollError]);

  function close() {
    if (busy) return;
    if (authorizing && attempt) cancel.mutate(attempt.id);
    else onClose();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!repository || busy || authorizing) return;
    if (alreadyConnected || attempt?.status === "completed") save.mutate(repository);
    else start.mutate(repository);
  }

  const error = start.error ?? cancel.error ?? save.error ?? connected.error;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent showCloseButton={false} onCloseAutoFocus={(event) => {
        if (onReturnFocus) { event.preventDefault(); onReturnFocus(); }
      }}>
        <DialogTitle>{initialRepository ? "Connect GitHub repository" : "Add GitHub repository"}</DialogTitle>
        <DialogDescription>Connect a repository for agents in this project.</DialogDescription>
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <div className="flex flex-col gap-2">
            <Label htmlFor="project-github-repo">GitHub repository</Label>
            <Input id="project-github-repo" value={draft} placeholder="https://github.com/owner/repository"
              disabled={Boolean(initialRepository) || busy || authorizing || attempt?.status === "completed"}
              onChange={(event) => { setDraft(event.target.value); setAttempt(null); start.reset(); save.reset(); }} />
          </div>
          {attempt?.status === "pending" && <div className="flex flex-col items-start gap-2">
            <p className="text-sm">Enter this code on GitHub and approve access. Keep this window open.</p>
            <code className="font-mono">{attempt.userCode}</code>
            <Button asChild><a href="https://github.com/login/device" target="_blank" rel="noreferrer">Open GitHub</a></Button>
          </div>}
          {attempt?.status === "awaiting_installation" && <div className="flex flex-col items-start gap-2">
            <p role="status" className="text-sm">
              GitHub hasn’t granted access to {repository} yet. Install the app or give it access to this repository. An organization administrator may need to approve the request.
            </p>
            {installUrl && /^https:\/\/github\.com\/apps\/[a-z0-9][a-z0-9-]*\/installations\/new$/.test(installUrl) &&
              <Button asChild><a href={installUrl} target="_blank" rel="noreferrer">Manage access on GitHub</a></Button>}
          </div>}
          {(alreadyConnected || attempt?.status === "completed") && <p role="status" className="text-sm">GitHub connected</p>}
          {attempt?.status === "denied" && <p role="alert" className="text-sm text-destructive">GitHub access was denied. Try again with a repository administrator account.</p>}
          {attempt?.status === "expired" && <p role="alert" className="text-sm text-destructive">The GitHub code expired. Start again to get a new code.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{describeError(error).body}</p>}
          {pollError && <p role="alert" className="text-sm text-destructive">Proprio couldn’t check GitHub authorization.</p>}
          <DialogFooter className="sm:justify-between">
            <Button type="button" variant="ghost" onClick={close} disabled={busy}>Cancel</Button>
            {pollError && authorizing
              ? <Button type="button" disabled={busy} onClick={() => setPollError(false)}>Check again</Button>
              : !authorizing && <Button type="submit" disabled={!repository || busy || connected.isPending}>
                {alreadyConnected || attempt?.status === "completed" ? initialRepository ? "Done" : "Add repository" : "Connect GitHub"}
              </Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
