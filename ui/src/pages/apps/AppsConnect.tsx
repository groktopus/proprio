import { lazy, Suspense } from "react";
import { githubDeviceApi } from "@/api/github-device";
import { ProjectGitHubDeviceSignIn } from "@/components/ProjectGitHubDeviceSignIn";
import { describeError } from "@/api/errors";
import { useQuery } from "@tanstack/react-query";
import { aiConnectionsApi } from "@/api/ai-connections";
import { AiConnectionCredentialStep } from "@/components/ai-connections/AiConnectionCredentialStep";
import { AiProviderSetup } from "@/components/ai-connections/AiProviderSetup";
import { AiConnectionPoolConnector } from "@/components/ai-connections/AiConnectionPoolConnector";
import { useEffect } from "react";
import { isPluginAppSlug, isRetiredComposioConnection } from "@groktopus/shared";
import { findComposioCatalogApp } from "@groktopus/shared/aggregator-app-catalog";
import { toolsApi } from "@/api/tools";
import { queryKeys } from "@/lib/queryKeys";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { Button } from "@/components/ui/button";
import { ConnectionSetupFlow } from "@/features/connections/ConnectionSetupFlow";
import { aiProviderSetupPreset, type ToolConnectionCredentialSource } from "@groktopus/shared";
import { useCompany } from "@/context/CompanyContext";
import { Link, useNavigate, useParams, useSearchParams } from "@/lib/router";
import { consumeSkillSourceReturn, skillSourceReturnPath } from "@/lib/skill-source-connect-return";

export { AccessStep, OAuthConnectStateScreen, type OAuthConnectPhase } from "@/features/connections/ConnectionSetupFlow";

const GitHubConnectedAccounts = lazy(() => import("./GitHubConnectedAccounts").then(module => ({ default: module.GitHubConnectedAccounts })));
const GitHubNativeGitSetup = lazy(() => import("./GitHubNativeGitSetup").then(module => ({ default: module.GitHubNativeGitSetup })));

/** Full-page host for the same setup used by inline connection requests. */
export function AppsConnect({ byoOnly = false, credentialSource = "proprio_vault" }: {
  byoOnly?: boolean;
  credentialSource?: ToolConnectionCredentialSource;
} = {}) {
  const { selectedCompanyId } = useCompany();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { appKey } = useParams<{ appKey?: string }>();
  const source = searchParams.get("source") ?? appKey ?? searchParams.get("appKey");
  const device = useQuery({ queryKey: ["github-device-availability", selectedCompanyId],
    queryFn: () => githubDeviceApi.availability(selectedCompanyId!), enabled: source === "github" && !!selectedCompanyId,
    retry: false,
  });
  const reconnectId = searchParams.get("reconnect");
  const aiLoginId = searchParams.get("aiLogin");
  const login = useQuery({ queryKey: ["ai-login-setup", selectedCompanyId, aiLoginId],
    queryFn: () => aiConnectionsApi.loginSetup(selectedCompanyId!, aiLoginId!), enabled: Boolean(selectedCompanyId && aiLoginId) });
  const loginView = useQueryView(login);
  const preset = aiProviderSetupPreset(source);
  const aiReconnectRequested = Boolean(reconnectId && (preset || ["openai", "anthropic", "xai"].includes(source ?? "")));
  const aiAccounts = useQuery({ queryKey: ["ai-connections", selectedCompanyId], queryFn: () => aiConnectionsApi.list(selectedCompanyId!), enabled: Boolean(selectedCompanyId && aiReconnectRequested) });
  const aiAccountsView = useQueryView(aiAccounts);
  const aiReconnect = aiAccounts.data?.connections.find(c => c.id === reconnectId);
  const pluginApp = isPluginAppSlug(source);
  const gallery = useQuery({ queryKey: queryKeys.apps.gallery(selectedCompanyId ?? "__none__"), queryFn: () => toolsApi.listGallery(selectedCompanyId!), enabled: !!selectedCompanyId && (!!source?.startsWith("ai-router-") || pluginApp || (source === "github" && device.data?.available === false)) });
  const galleryView = useQueryView(gallery);
  const router = gallery.data?.apps.find(app => app.slug === source)?.aiConnectionRouter;
  const toolkit = searchParams.get("targetToolkit");
  const reuseComposio = source === "composio" && Boolean(toolkit && findComposioCatalogApp(toolkit))
    && searchParams.get("new") !== "1" && !searchParams.get("resume") && !searchParams.get("reconnect")
    && !byoOnly && credentialSource === "proprio_vault";
  const saved = useQuery({ queryKey: queryKeys.tools.connections(selectedCompanyId ?? "__none__"),
    queryFn: () => toolsApi.listConnections(selectedCompanyId!), enabled: reuseComposio && Boolean(selectedCompanyId) });
  const savedView = useQueryView(saved);
  const hasSavedComposio = reuseComposio && saved.data?.connections.some(connection =>
    connection.config?.sourceTemplateKey === "composio" && connection.transport === "mcp_remote"
    && connection.status === "active" && connection.enabled && !isRetiredComposioConnection(connection));
  useEffect(() => {
    if (hasSavedComposio) navigate(`/apps?source=composio&targetToolkit=${encodeURIComponent(toolkit!)}`, { replace: true });
  }, [hasSavedComposio, toolkit, navigate]);
  const legacyCopilotLink = source === "github" && searchParams.get("method") === "copilot-token";
  useEffect(() => {
    if (!legacyCopilotLink) return;
    const params = new URLSearchParams(searchParams);
    params.delete("appKey");
    params.set("source", "github-copilot");
    navigate(`/apps/connect?${params.toString()}`, { replace: true });
  }, [legacyCopilotLink, searchParams, navigate]);
  if (legacyCopilotLink) return null;
  if (reuseComposio && selectedCompanyId && (saved.isPending || savedView.kind === "reconnecting" || hasSavedComposio)) return <p role="status" className="text-sm text-muted-foreground">Checking saved Composio accounts…</p>;
  if (reuseComposio && savedView.kind === "error") return <div className="space-y-3">
    <QueryErrorState error={saved.error} action="load your Composio accounts" onRetry={savedView.retry} retrying={savedView.isFetching} />
    <Button variant="ghost" onClick={() => navigate("/apps")}>Cancel</Button>
  </div>;
  const returningToSkills = source === "github" && selectedCompanyId && skillSourceReturnPath(selectedCompanyId);
  function returnToSkills() {
    const path = selectedCompanyId && consumeSkillSourceReturn(selectedCompanyId);
    if (path) navigate(path);
  }
  if (aiLoginId && selectedCompanyId) {
    if (loginView.kind === "loading" || loginView.kind === "reconnecting") return <p role="status">Loading saved sign-in…</p>;
    if (!login.data) return <p role="alert">{login.error ? describeError(login.error).body : "This sign-in is unavailable."}</p>;
    const { intent, environmentId, connectionId, grantId } = login.data;
    if (connectionId && grantId) return <div className="space-y-4"><p role="status">This account is connected.</p><Button onClick={() => navigate(`/apps/${connectionId}/permissions`)}>View connection</Button></div>;
    return <AiConnectionCredentialStep key={aiLoginId} companyId={selectedCompanyId} {...intent}
      agentIds={intent.agentIds ?? []} allAgents={intent.allAgents ?? false} initialMethod={intent.method} fixedMethod
      environmentId={environmentId} hideName onCancel={() => navigate("/apps")}
      onComplete={binding => navigate(`/apps/${binding.connectionId}/permissions`)} />;
  }
  if (aiReconnectRequested && (aiAccountsView.kind === "loading" || aiAccountsView.kind === "reconnecting")) return <p role="status">Loading connection…</p>;
  if (aiReconnectRequested && aiAccountsView.kind === "error") return <p role="alert">Could not load this connection. Refresh to try again.</p>;
  if (aiReconnectRequested && !aiReconnect) return <p role="alert">This connection is unavailable. Return to Connectors to choose an account.</p>;
  if (selectedCompanyId && (preset || aiReconnect?.routing)) return (
    <AiProviderSetup
      key={reconnectId ?? source}
      companyId={selectedCompanyId}
      reconnect={aiReconnect}
      initialProvider={preset?.provider}
      initialProtocol={preset?.protocol}
      providerLabel={preset?.label}
      onCancel={() => navigate("/apps")}
      onComplete={binding => navigate(`/apps/${binding.connectionId}/permissions`)}
    />
  );
  if (source?.startsWith("ai-router-")) {
    if (gallery.isPending || galleryView.kind === "reconnecting") return <p role="status">Loading connector…</p>;
    if (galleryView.kind === "error") return <QueryErrorState error={gallery.error} action="load the connector" onRetry={galleryView.retry} retrying={galleryView.isFetching} />;
    if (!router) return <p role="alert">This connection pool plugin is unavailable. Enable it in Plugins.</p>;
    return <AiConnectionPoolConnector pluginKey={router.pluginKey} />;
  }
  // A plugin-provided connector is known only from the host gallery, which
  // also registers it for the setup flow's catalog lookups.
  if (pluginApp) {
    if (gallery.isPending || galleryView.kind === "reconnecting") return <p role="status">Loading connector…</p>;
    if (galleryView.kind === "error") return <QueryErrorState error={gallery.error} action="load the connector" onRetry={galleryView.retry} retrying={galleryView.isFetching} />;
    if (!gallery.data?.apps.some(app => app.slug === source)) return <div className="space-y-3">
      <p role="alert">This connector is unavailable. Ask an instance admin to enable its plugin.</p>
      <Button variant="ghost" onClick={() => navigate("/apps")}>Back to Connectors</Button>
    </div>;
  }
  const showGitHubNativeGit = source === "github" && !byoOnly && selectedCompanyId && !returningToSkills
    && !reconnectId && !searchParams.has("resume");
  if (showGitHubNativeGit && searchParams.get("nativeGit") === "1") {
    return <Suspense fallback={<p role="status">Loading GitHub access management…</p>}>
      <GitHubNativeGitSetup key={selectedCompanyId} companyId={selectedCompanyId} />
    </Suspense>;
  }
  if (showGitHubNativeGit && searchParams.get("manual") === "1") {
    return <ConnectionSetupFlow host="page" serviceSlug="github" requiredMethodKey="mcp-key"
      credentialSource={credentialSource} forceNewConnection />;
  }
  const useGuidedSetup = showGitHubNativeGit && !searchParams.has("method") && !searchParams.has("manual");
  if (useGuidedSetup && device.isPending) return <p role="status">Checking GitHub sign-in…</p>;
  if (useGuidedSetup && device.isError) return <QueryErrorState error={device.error}
    action="check GitHub sign-in" onRetry={() => void device.refetch()} retrying={device.isFetching} />;
  const browserMethod = gallery.data?.apps.find(app => app?.slug === "github")?.methods
    .find(method => method.auth === "oauth" && method.connectorProfile === "github.code");
  if (useGuidedSetup && !device.data?.available && gallery.isPending) return <p role="status">Checking GitHub sign-in…</p>;
  if (useGuidedSetup && !device.data?.available && gallery.isError) return <QueryErrorState error={gallery.error}
    action="check GitHub sign-in" onRetry={() => void gallery.refetch()} retrying={gallery.isFetching} />;
  if (useGuidedSetup && !device.data?.available && browserMethod) return <ConnectionSetupFlow
    host="page" serviceSlug="github" requiredMethodKey={browserMethod.key} forceNewConnection />;
  if (useGuidedSetup) {
    if (device.data?.available && searchParams.get("signin") === "1") return <ProjectGitHubDeviceSignIn key={selectedCompanyId}
      companyId={selectedCompanyId} backLabel="Back to Connectors" onCancel={() => navigate("/apps")}
      onComplete={() => navigate("/apps/connect?source=github", { replace: true })} />;
    return <section className="mx-auto flex w-full max-w-xl flex-col items-start gap-4">
      <h1 className="text-lg font-semibold">Connect GitHub</h1>
      <p>Let authorized coding agents clone repositories, push branches, and open pull requests in the repositories you allow.</p>
      {device.data?.available ? <>
        <Button asChild><Link to="/apps/connect?source=github&signin=1">Connect GitHub</Link></Button>
        <Suspense fallback={<p role="status">Loading connected GitHub accounts…</p>}>
          <GitHubConnectedAccounts companyId={selectedCompanyId} />
        </Suspense>
      </> : <p role="status">GitHub sign-in is unavailable. Ask your Proprio administrator to enable it for this deployment.</p>}
      <details className="w-full text-sm">
        <summary className="cursor-pointer font-medium">Other GitHub setup options</summary>
        <div className="flex flex-col items-start gap-2 py-2">
          <Button asChild variant="outline"><Link to="/apps/connect?source=github&manual=1">Use a personal access token</Link></Button>
          <Button asChild variant="outline"><Link to="/apps/connect?source=github&nativeGit=1">Use your own GitHub App</Link></Button>
        </div>
      </details>
    </section>;
  }
  return <>
    <ConnectionSetupFlow byoOnly={byoOnly} credentialSource={credentialSource} host="page"
      onComplete={returningToSkills ? returnToSkills : undefined}
      onCancel={returningToSkills ? returnToSkills : undefined} />
    {showGitHubNativeGit && <details className="mx-auto w-full max-w-xl text-sm">
      <summary className="cursor-pointer font-medium">Other GitHub setup options</summary>
      <p className="text-muted-foreground">Set up a repository-specific GitHub App grant for an eligible Codex or Proprio Runner agent.</p>
      <Button asChild variant="outline">
        <Link to="/apps/connect?source=github&nativeGit=1">Use your own GitHub App</Link>
      </Button>
    </details>}
  </>;
}
