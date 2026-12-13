import type { GitHubNativeGrantSummary, GitHubNativeSetupInput } from "@groktopus/shared";
import { api } from "./client";

const grantPath = (companyId: string) => `/companies/${companyId}/github-native-git`;

export const githubNativeGitApi = {
  list: (companyId: string) => api.get<GitHubNativeGrantSummary[]>(grantPath(companyId)),
  eligibleAgents: (companyId: string) => api.get<string[]>(`${grantPath(companyId)}/eligible-agents`),
  configure: (companyId: string, input: GitHubNativeSetupInput) =>
    api.post<GitHubNativeGrantSummary>(grantPath(companyId), input),
  revoke: (companyId: string, grantId: string) =>
    api.delete<GitHubNativeGrantSummary>(`${grantPath(companyId)}/${grantId}`),
  managedEligibleAgents: (companyId: string) => api.get<string[]>(`${grantPath(companyId)}/managed/eligible-agents`),
  listManaged: (companyId: string) => api.get<GitHubNativeManagedGrantSummary[]>(`${grantPath(companyId)}/managed`),
  configureManaged: (companyId: string, input: GitHubNativeManagedSetupInput) =>
    api.post<GitHubNativeManagedGrantSummary>(`${grantPath(companyId)}/managed`, input),
  revokeManaged: (companyId: string, grantId: string) =>
    api.delete<GitHubNativeManagedGrantSummary>(`${grantPath(companyId)}/managed/${grantId}`),
};

export interface GitHubNativeManagedGrantSummary {
  id: string;
  agentId: string;
  appId: string;
  installationId: string;
  ownerLogin: string;
  ownerType: "User" | "Organization";
  push: boolean;
  pullRequests: boolean;
  status: "active" | "revoked" | "installation_revoked" | "installation_changed";
  authorizedAt: string;
  revokedAt: string | null;
}

export interface GitHubNativeManagedSetupInput {
  agentId: string;
  appId: string;
  installationId: string;
  push: boolean;
  pullRequests: boolean;
}
