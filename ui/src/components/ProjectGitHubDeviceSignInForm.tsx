import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { describeError } from "@/api/errors";
import { githubDeviceApi, type GitHubDeviceAttempt } from "@/api/github-device";
import { ANALYTICS_MASK_CLASS, ANALYTICS_NO_CAPTURE_CLASS } from "@/lib/analytics/privacy";
import { Button } from "./ui/button";

export function ProjectGitHubDeviceSignIn({ companyId, onComplete, onCancel, backLabel = "Back to project" }: {
  companyId: string;
  backLabel?: string;
  onComplete: () => void;
  onCancel: () => void;
}) {
  const [attempt, setAttempt] = useState<GitHubDeviceAttempt>();
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const retryButton = useRef<HTMLButtonElement>(null);
  const [generation, setGeneration] = useState(0);
  const initial = useRef<{ key: string; mounted: boolean; finished: boolean; request: Promise<GitHubDeviceAttempt> } | null>(null);
  const complete = useRef(onComplete);
  useEffect(() => { complete.current = onComplete; }, [onComplete]);
  useEffect(() => {
    let active = true;
    const key = companyId + "/" + generation;
    if (initial.current?.key !== key) initial.current = { key, mounted: true, finished: false, request: githubDeviceApi.start(companyId) };
    const session = initial.current;
    session.mounted = true;
    void session.request.then(result => { if (active) setAttempt(result); },
      failure => { if (active) setError(describeError(failure).body); });
    return () => {
      active = false;
      session.mounted = false;
      // A StrictMode remount reuses the same pending device request.
      void session.request.then(result => {
        if (!session.mounted && !session.finished) {
          session.finished = true;
          return githubDeviceApi.cancel(companyId, result.id);
        }
      }).catch(() => { /* An unreachable attempt also expires on the server. */ });
    };
  }, [companyId, generation]);

  const checkStatus = useCallback(async () => {
    if (!attempt || checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    setError(undefined);
    try {
      const result = await githubDeviceApi.poll(companyId, attempt.id);
      setAttempt(previous => ({ ...result, userCode: result.userCode ?? previous?.userCode }));
    } catch (failure) { setError(describeError(failure).body); }
    finally { checkingRef.current = false; setChecking(false); }
  }, [attempt, companyId]);

  useEffect(() => {
    if (attempt && ["denied", "expired", "cancelled"].includes(attempt.status) && initial.current) {
      initial.current.finished = true;
    }
    if (attempt?.status === "completed") {
      if (initial.current) initial.current.finished = true;
      complete.current();
      return;
    }
    if (!attempt || error || attempt.status !== "pending") return;
    let active = true;
    const timer = window.setTimeout(() => { if (active) void checkStatus(); }, Math.max(1000, Date.parse(attempt.nextPollAt) - Date.now()));
    return () => { active = false; window.clearTimeout(timer); };
  }, [attempt, checkStatus, error]);

  useEffect(() => {
    if (!attempt || !["awaiting_installation", "awaiting_org_approval"].includes(attempt.status)) return;
    const checkWhenVisible = () => {
      if (document.visibilityState === "visible") void checkStatus();
    };
    window.addEventListener("focus", checkWhenVisible);
    document.addEventListener("visibilitychange", checkWhenVisible);
    return () => {
      window.removeEventListener("focus", checkWhenVisible);
      document.removeEventListener("visibilitychange", checkWhenVisible);
    };
  }, [attempt, checkStatus]);

  useEffect(() => {
    if (attempt && ["denied", "expired", "cancelled"].includes(attempt.status)) retryButton.current?.focus();
  }, [attempt?.status]);

  function retry() {
    setAttempt(undefined);
    setError(undefined);
    setGeneration(value => value + 1);
  }
  const choosing = attempt?.status === "awaiting_installation_selection";
  const installations = useQuery({
    queryKey: ["github-device-installations", companyId, attempt?.id],
    queryFn: () => githubDeviceApi.installations(companyId, attempt!.id),
    enabled: choosing,
    retry: false,
    gcTime: 0,
  });
  const selectInstallation = useMutation({
    mutationFn: (installationId: string) => githubDeviceApi.selectInstallation(companyId, attempt!.id, installationId),
    onSuccess: setAttempt,
  });
  const ended = attempt && ["denied", "expired", "cancelled"].includes(attempt.status);
  return <section aria-label="GitHub sign-in" className="flex flex-col items-start gap-4">
    <h2 className="text-lg font-semibold">Connect GitHub</h2>
    {!attempt && !error && <p role="status" aria-live="polite">Getting your GitHub code…</p>}
    {attempt?.status === "pending" && <>
      <p role="status" aria-live="polite">Enter this code on GitHub. Keep this window open while you authorize access.</p>
      <code aria-label="GitHub device code" className={`font-mono ${ANALYTICS_NO_CAPTURE_CLASS}`}>{attempt.userCode}</code>
      <Button asChild><a href="https://github.com/login/device" target="_blank" rel="noreferrer">Open GitHub</a></Button>
    </>}
    {attempt?.status === "awaiting_installation" && <>
      <p role="status" aria-live="polite">GitHub is waiting for the app installation to finish. If this is an organization, its owner or an organization admin may need to approve access.</p>
      {attempt.installationUrl?.match(/^https:\/\/github\.com\/apps\/[a-z0-9-]+\/installations\/new$/) &&
        <Button asChild><a href={attempt.installationUrl} target="_blank" rel="noreferrer">Manage GitHub access</a></Button>}
      {!error && <Button type="button" variant="outline" disabled={checking} onClick={() => void checkStatus()}>{checking ? "Checking…" : "Check again"}</Button>}
    </>}
    {attempt?.status === "awaiting_org_approval" && <>
      <p role="status" aria-live="polite">Organization approval is pending for <span className={`break-all ${ANALYTICS_MASK_CLASS}`}>{attempt.pendingOrganizations?.map(org => org.accountLogin).join(", ") || "the selected organization"}</span>. An organization owner or admin must approve the GitHub App. Proprio will recheck this sign-in.</p>
      {attempt.pendingOrganizations?.map(org => <Button asChild key={org.accountLogin} variant="outline" className="max-w-full whitespace-normal text-left">
        <a className="min-w-0 break-all" href={`https://github.com/organizations/${encodeURIComponent(org.accountLogin)}/settings/installations`} target="_blank" rel="noreferrer">Open <span className={ANALYTICS_MASK_CLASS}>{org.accountLogin}</span> installation settings</a>
      </Button>)}
      {!error && <Button type="button" variant="outline" disabled={checking} onClick={() => void checkStatus()}>{checking ? "Checking…" : "Check again"}</Button>}
    </>}
    {choosing && <>
      <p>Choose the GitHub account to connect to this company.</p>
      {installations.isPending && <p role="status">Loading GitHub accounts…</p>}
      {installations.isError && <div role="alert">{describeError(installations.error).body}
        <Button type="button" variant="ghost" onClick={() => void installations.refetch()}>Try again</Button>
      </div>}
      {installations.data?.length === 0 && <>
        <p role="status">No GitHub accounts are available for this connection. Check your installation access, then refresh.</p>
        <Button asChild variant="outline"><a href="https://github.com/settings/installations" target="_blank" rel="noreferrer">Manage GitHub access</a></Button>
        <Button type="button" variant="ghost" disabled={installations.isFetching}
          onClick={() => void installations.refetch()}>Refresh accounts</Button>
      </>}
      {installations.data?.map(account => <Button type="button" key={account.installationId}
        disabled={selectInstallation.isPending} onClick={() => selectInstallation.mutate(account.installationId)}>
        <span className={ANALYTICS_MASK_CLASS}>{account.accountLogin}</span>
      </Button>)}
      {selectInstallation.isError && <p role="alert">{describeError(selectInstallation.error).body}</p>}
    </>}
    {attempt?.status === "denied" && <p role="status">GitHub authorization was denied. Try again to start a new sign-in.</p>}
    {attempt?.status === "expired" && <p role="status">Your GitHub code expired. Try again to get a new code.</p>}
    {attempt?.status === "cancelled" && <p role="status">GitHub authorization was cancelled.</p>}
    {error && <p role="alert">{error}</p>}
    {(ended || error) && <Button ref={retryButton} type="button" disabled={checking} onClick={() => {
      if (error && attempt && ["pending", "awaiting_installation", "awaiting_org_approval"].includes(attempt.status)) void checkStatus();
      else retry();
    }}>Try again</Button>}
    <Button type="button" variant="ghost" onClick={onCancel}>{backLabel}</Button>
  </section>;
}
