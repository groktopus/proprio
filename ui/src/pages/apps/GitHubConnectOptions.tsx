import { lazy, Suspense } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ToolConnectionCredentialSource } from "@groktopus/shared";
import { githubDeviceApi } from "@/api/github-device";
import { githubNativeGitApi } from "@/api/github-native-git";
import { toolsApi } from "@/api/tools";
import { ProjectGitHubDeviceSignIn } from "@/components/ProjectGitHubDeviceSignIn";
import { QueryErrorState } from "@/components/QueryView";
import { Button } from "@/components/ui/button";
import { ConnectionSetupFlow } from "@/features/connections/ConnectionSetupFlow";
import { queryKeys } from "@/lib/queryKeys";
import { Link, useNavigate } from "@/lib/router";

const GitHubConnectedAccounts = lazy(() => import("./GitHubConnectedAccounts").then(module => ({ default: module.GitHubConnectedAccounts })));
const GitHubNativeGitSetup = lazy(() => import("./GitHubNativeGitSetup").then(module => ({ default: module.GitHubNativeGitSetup })));

const setupHref = "/apps/connect?source=github";
const toolsHref = `${setupHref}&tools=1`;
const nativeHref = `${setupHref}&nativeGit=1`;
const backLabel = "Back to GitHub setup";

function focusPageLabel(element: HTMLElement | null) {
  element?.focus();
}

function useGitHubSignInAvailability(companyId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["github-device-availability", companyId],
    queryFn: () => githubDeviceApi.availability(companyId),
    enabled,
    retry: false,
  });
}

export function GitHubConnectOptions({ companyId, step, credentialSource }: {
  companyId: string;
  step: "choose" | "signin" | "native" | "tools" | "manual" | "legacy-tools";
  credentialSource: ToolConnectionCredentialSource;
}) {
  const navigate = useNavigate();
  const device = useGitHubSignInAvailability(companyId, step === "choose" || step === "signin");
  const gallery = useQuery({
    queryKey: queryKeys.apps.gallery(companyId),
    queryFn: () => toolsApi.listGallery(companyId),
    enabled: step === "tools" || step === "legacy-tools",
  });
  const back = <Button asChild variant="ghost"><Link to={setupHref}>{backLabel}</Link></Button>;

  if (step === "native") {
    return <Suspense fallback={<>{back}<p role="status">Loading GitHub access management…</p></>}>
      <GitHubNativeGitSetup companyId={companyId} />
    </Suspense>;
  }

  if (step === "tools" || step === "manual" || step === "legacy-tools") {
    const browserMethod = gallery.data?.apps.find(app => app?.slug === "github")?.methods
      .find(method => method.auth === "oauth" && method.connectorProfile === "github.code");
    const method = step === "manual" ? "mcp-key" : browserMethod?.key ?? (step === "tools" ? "mcp-key" : undefined);
    return <div className="space-y-3">
      <div className="mx-auto flex max-w-xl flex-wrap items-center justify-between gap-2">
        <p ref={focusPageLabel} tabIndex={-1} className="text-sm font-medium">GitHub tools (MCP)</p>
        {back}
      </div>
      {step !== "manual" && gallery.isPending ? <p role="status">Loading GitHub tools setup…</p>
        : step !== "manual" && gallery.isError ? <QueryErrorState error={gallery.error} size="inline"
          action="load GitHub tools setup" onRetry={() => void gallery.refetch()} retrying={gallery.isFetching} />
        : <ConnectionSetupFlow host="page" serviceSlug="github" credentialSource={credentialSource}
          forceNewConnection={Boolean(method)} requiredMethodKey={method}
          onCancel={step === "tools" ? () => navigate(setupHref) : undefined} />}
    </div>;
  }

  return <section className="mx-auto flex w-full max-w-xl flex-col items-start gap-4">
    <h1 ref={focusPageLabel} tabIndex={-1} className="text-lg font-semibold">
      {step === "choose" ? "Connect GitHub" : "Terminal Git and GitHub CLI"}
    </h1>
    {step === "choose" ? <>
      <section className="flex w-full flex-col items-start gap-2">
        <h2 className="text-sm font-medium">Terminal Git and GitHub CLI</h2>
        <p className="text-sm text-muted-foreground">Let authorized coding agents clone repositories, push branches, and open pull requests in the repositories you allow.</p>
        <GitHubTerminalSetup companyId={companyId} device={device} />
      </section>
      <section className="flex flex-col items-start gap-2">
        <Button asChild variant="outline"><Link to={toolsHref}>GitHub tools (MCP)</Link></Button>
        <p className="text-sm text-muted-foreground">Let agents work with issues, pull requests, and repository contents through connector tools. Terminal Git and GitHub CLI require separate access.</p>
      </section>
      <details className="w-full text-sm">
        <summary className="cursor-pointer font-medium">Other GitHub setup options</summary>
        <div className="flex flex-col items-start gap-2 py-2">
          <Button asChild variant="outline"><Link to={`${setupHref}&manual=1`}>Use a personal access token for GitHub tools</Link></Button>
          <Button asChild variant="outline"><Link to={nativeHref}>Use your own GitHub App</Link></Button>
          <p className="text-muted-foreground">Your own GitHub App grants stay separate from any company GitHub connection.</p>
        </div>
      </details>
      {device.data?.available && <Suspense fallback={<p role="status">Loading connected GitHub accounts…</p>}>
        <GitHubConnectedAccounts companyId={companyId} />
      </Suspense>}
    </> : <GitHubTerminalSetup companyId={companyId} device={device} signIn />}
  </section>;
}

function GitHubTerminalSetup({ companyId, device, signIn = false }: {
  companyId: string;
  device: ReturnType<typeof useGitHubSignInAvailability>;
  signIn?: boolean;
}) {
  const navigate = useNavigate();
  const eligible = useQuery({
    queryKey: ["github-native-git", companyId, "managed-eligible-agents"],
    queryFn: () => githubNativeGitApi.managedEligibleAgents(companyId),
    enabled: signIn && device.data?.available === true,
    refetchOnWindowFocus: false,
    retry: false,
  });

  if (signIn && device.data?.available && eligible.isSuccess && eligible.data.length > 0
    && (!eligible.isFetching || eligible.isFetchedAfterMount)) {
    return <ProjectGitHubDeviceSignIn companyId={companyId} backLabel={backLabel}
      onCancel={() => navigate(setupHref)} onComplete={() => navigate(setupHref, { replace: true })} />;
  }

  return <>
    {device.isPending ? <p role="status">Checking GitHub sign-in…</p>
      : device.isError ? <QueryErrorState error={device.error} size="inline"
        action="check GitHub sign-in" onRetry={() => void device.refetch()} retrying={device.isFetching} />
      : !device.data.available ? <>
        <p role="status" className="text-sm text-muted-foreground">GitHub sign-in is unavailable on this deployment. You can use a GitHub App to grant terminal access to an eligible agent.</p>
        <Button asChild variant={signIn ? "outline" : "default"}><Link to={nativeHref}>
          {signIn ? "Use your own GitHub App" : "Terminal Git and GitHub CLI"}
        </Link></Button>
      </> : !signIn ? <Button asChild><Link to={`${setupHref}&signin=1`}>Connect GitHub</Link></Button>
      : eligible.isPending || (eligible.isFetching && !eligible.isFetchedAfterMount)
        ? <p role="status">Checking terminal access for coding agents…</p>
        : eligible.isError ? <QueryErrorState error={eligible.error} size="inline"
          action="check which agents support terminal access" onRetry={() => void eligible.refetch()} retrying={eligible.isFetching} />
        : <>
          <p role="alert" className="text-sm text-muted-foreground">No eligible coding agents are available for terminal Git or GitHub CLI in this company. Terminal access requires an active agent with a supported shell, such as Codex or a supported Proprio Runner backend.</p>
          <Button asChild variant="outline"><Link to="/agents">View agents</Link></Button>
          <Button asChild variant="outline"><Link to={toolsHref}>GitHub tools (MCP)</Link></Button>
        </>}
    {signIn && <Button asChild variant="ghost"><Link to={setupHref}>{backLabel}</Link></Button>}
  </>;
}
