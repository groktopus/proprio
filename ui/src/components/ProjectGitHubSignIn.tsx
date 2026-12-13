import { useQuery } from "@tanstack/react-query";
import { githubDeviceApi } from "@/api/github-device";
import { toolsApi } from "@/api/tools";
import { ConnectionSetupFlow } from "@/features/connections/ConnectionSetupFlow";
import { queryKeys } from "@/lib/queryKeys";
import { ProjectGitHubDeviceSignIn } from "./ProjectGitHubDeviceSignIn";
import { QueryErrorState } from "./QueryView";
import { Button } from "./ui/button";

export function ProjectGitHubSignIn(props: {
  companyId: string;
  onComplete: () => void;
  onCancel: () => void;
}) {
  const { companyId, onCancel, onComplete } = props;
  const availability = useQuery({
    queryKey: ["github-device-availability", companyId],
    queryFn: () => githubDeviceApi.availability(companyId),
    retry: false,
  });
  const gallery = useQuery({
    queryKey: queryKeys.apps.gallery(companyId),
    queryFn: () => toolsApi.listGallery(companyId),
    enabled: availability.data?.available === false,
  });
  if (availability.data?.available) return <ProjectGitHubDeviceSignIn {...props} />;
  const method = gallery.data?.apps.find(app => app.slug === "github")?.methods
    .find(candidate => candidate.auth === "oauth" && candidate.connectorProfile === "github.code");
  if (availability.data?.available === false && method) return <ConnectionSetupFlow
    host="dialog" serviceSlug="github" requiredMethodKey={method.key} forceNewConnection
    onComplete={onComplete} onCancel={onCancel} />;
  const query = availability.isError ? availability : gallery;
  return <div className="flex flex-col items-start gap-4">
    {query.isError ? <QueryErrorState error={query.error} action="check GitHub sign-in"
      onRetry={() => void query.refetch()} retrying={query.isFetching} />
      : <p role="status">{availability.isPending || gallery.isPending ? "Checking GitHub sign-in…"
        : "GitHub sign-in is unavailable. Ask your Proprio administrator to enable it for this deployment."}</p>}
    <Button type="button" variant="ghost" onClick={onCancel}>Back to project</Button>
  </div>;
}
