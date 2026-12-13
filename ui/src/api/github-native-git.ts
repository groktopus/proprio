import type { GitHubNativeGrantSummary, GitHubNativeManagedGrantSummary, GitHubNativeManagedSetupInput, GitHubNativeSetupInput } from "@groktopus/shared";
import { api } from "./client";

const grantPath = (companyId: string) => `/companies/${companyId}/github-native-git`;

export const githubNativeGitApi = {
  list: (companyId: string) => api.get<GitHubNativeGrantSummary[]>(grantPath(companyId)),
  eligibleAgents: (companyId: string) => api.get<string[]>(`${grantPath(companyId)}/eligible-agents`),
  managedEligibleAgents: (companyId: string) => api.get<string[]>(`${grantPath(companyId)}/managed/eligible-agents`),
  configure: (companyId: string, input: GitHubNativeSetupInput) =>
    api.post<GitHubNativeGrantSummary>(grantPath(companyId), input),
  listManaged: (companyId: string) => api.get<GitHubNativeManagedGrantSummary[]>(`${grantPath(companyId)}/managed`),
  configureManaged: (companyId: string, input: GitHubNativeManagedSetupInput) =>
    api.post<GitHubNativeManagedGrantSummary>(`${grantPath(companyId)}/managed`, input),
  revokeManaged: (companyId: string, grantId: string) =>
    api.delete<GitHubNativeManagedGrantSummary>(`${grantPath(companyId)}/managed/${grantId}`),
  revoke: (companyId: string, grantId: string) =>
    api.delete<GitHubNativeGrantSummary>(`${grantPath(companyId)}/${grantId}`),
  managedEligibleAgents: (companyId: string) => api.get<string[]>(`${grantPath(companyId)}/managed/eligible-agents`),
  listManaged: (companyId: string) => api.get<GitHubNativeManagedGrantSummary[]>(`${grantPath(companyId)}/managed`),
  configureManaged: (companyId: string, input: GitHubNativeManagedSetupInput) =>
    api.post<GitHubNativeManagedGrantSummary>(`${grantPath(companyId)}/managed`, input),
  revokeManaged: (companyId: string, grantId: string) =>
    api.delete<GitHubNativeManagedGrantSummary>(`${grantPath(companyId)}/managed/${grantId}`),
};

export type { GitHubNativeManagedGrantSummary, GitHubNativeManagedSetupInput } from "@groktopus/shared";
