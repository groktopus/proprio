import { api } from "./client";

export type GitHubDeviceAttempt = {
  id: string;
  status: "pending" | "awaiting_installation" | "completed" | "denied" | "expired" | "cancelled";
  expiresAt: string;
  nextPollAt: string;
  userCode?: string;
  installationUrl?: string | null;
};

const path = (companyId: string) => `/companies/${companyId}/github-device`;
const attemptPath = (companyId: string, id: string) => `${path(companyId)}/attempts/${id}`;

export const githubDeviceApi = {
  availability: (companyId: string) => api.get<{ available: boolean }>(path(companyId)),
  repositories: (companyId: string) => api.get<{ repository: string; appId: string; authorizedAt: string }[]>(`${path(companyId)}/repositories`),
  start: (companyId: string, repository: string) =>
    api.post<GitHubDeviceAttempt>(`${path(companyId)}/attempts`, { repository }),
  poll: (companyId: string, id: string) => api.post<GitHubDeviceAttempt>(`${attemptPath(companyId, id)}/poll`, {}),
  cancel: (companyId: string, id: string) => api.delete<GitHubDeviceAttempt>(attemptPath(companyId, id)),
};
