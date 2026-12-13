import type { HealthStatus } from "@/api/health";

/** Older servers report only the general local login capability. */
export function healthSupportsLocalSubscriptionLogin(health: HealthStatus | undefined, provider: string | undefined | null) {
  return (provider === "openai" ? health?.localCodexLoginSupported : undefined)
    ?? health?.localAiLoginSupported ?? health?.deploymentMode === "local_trusted";
}
