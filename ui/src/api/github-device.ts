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

export const githubDeviceRepositoriesKey = (companyId: string) => ["github-device", companyId, "repositories"] as const;
export type GitHubDeviceRepository = { repository: string; appId: string; authorizedAt: string; ready: boolean };

export const githubDeviceApi = {
  availability: (companyId: string) => api.get<{ available: boolean }>(path(companyId)),
  repositories: (companyId: string) => api.get<GitHubDeviceRepository[]>(`${path(companyId)}/repositories`),
  disconnect: (companyId: string, { appId, repository }: GitHubDeviceRepository) =>
    api.delete<{ disconnected: true }>(`${path(companyId)}/repositories/${repository.split("/").map(encodeURIComponent).join("/")}?appId=${encodeURIComponent(appId)}`),
  start: (companyId: string, repository: string) =>
    api.post<GitHubDeviceAttempt>(`${path(companyId)}/attempts`, { repository }),
  poll: (companyId: string, id: string) => api.post<GitHubDeviceAttempt>(`${attemptPath(companyId, id)}/poll`, {}),
  cancel: (companyId: string, id: string) => api.delete<GitHubDeviceAttempt>(attemptPath(companyId, id)),
};
