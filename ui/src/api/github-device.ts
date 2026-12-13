import { api } from "./client";

export interface GitHubDeviceRepository {
  appId: string;
  installationId: string;
  repository: string;
  repositoryId: string;
  fullName: string;
  private: boolean;
  url: string;
  capabilities?: {
    contents: "read" | "write" | "admin" | "none" | null;
    pullRequests: "read" | "write" | "admin" | "none" | null;
  };
}

export type GitHubDeviceAttempt = {
  id: string;
  status: "pending" | "awaiting_installation" | "awaiting_org_approval" | "awaiting_installation_selection"
    | "completed" | "denied" | "expired" | "cancelled";
  expiresAt: string;
  nextPollAt: string;
  userCode?: string;
  installationUrl?: string | null;
  pendingOrganizations?: { accountLogin: string; ownerType: "Organization" }[];
};

const attemptsPath = (companyId: string) => `/companies/${companyId}/github-device/attempts`;
const attemptPath = (companyId: string, attemptId: string) => `${attemptsPath(companyId)}/${attemptId}`;

export const githubDeviceApi = {
  connectedAccounts: (companyId: string) =>
    api.get<{ appId: string; installationId: string; ownerLogin: string; ownerType?: "User" | "Organization"; authorizedAt?: string }[]>(`/companies/${companyId}/github-device/installations`),
  disconnect: (companyId: string, installationId: string) =>
    api.delete(`/companies/${companyId}/github-device/installations/${encodeURIComponent(installationId)}`),
  repositories: (companyId: string) =>
    api.get<GitHubDeviceRepository[]>(`/companies/${companyId}/github-device/repositories`),
  availability: (companyId: string) => api.get<{ available: boolean }>(`/companies/${companyId}/github-device`),
  start: (companyId: string) => api.post<GitHubDeviceAttempt>(attemptsPath(companyId), {}),
  poll: (companyId: string, attemptId: string) =>
    api.post<GitHubDeviceAttempt>(`${attemptPath(companyId, attemptId)}/poll`, {}),
  installations: (companyId: string, attemptId: string) =>
    api.get<{ installationId: string; accountLogin: string }[]>(`${attemptPath(companyId, attemptId)}/installations`),
  selectInstallation: (companyId: string, attemptId: string, installationId: string) =>
    api.post<GitHubDeviceAttempt>(`${attemptPath(companyId, attemptId)}/installations`, { installationId }),
  cancel: (companyId: string, attemptId: string) =>
    api.delete<GitHubDeviceAttempt>(attemptPath(companyId, attemptId)),
};
