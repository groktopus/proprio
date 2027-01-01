import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import type { DecisionUsage } from "@groktopus/shared";
import { DecisionModelSettingsView } from "@/components/decision-models/DecisionModelSettings";
import { choices, configured, result, unconfigured } from "../../../support/decision-models/fixtures";

const meta = {
  parameters: { proprio: {
      "capabilities": [
        "companies/identity",
        "budgets-costs/cost-reporting",
        "companies/decision-models"
      ],
      "implementation": "production",
      "boundary": "fixtures",
      "notes": "Related decision-service examples show connection/model configuration, bounded test receipts or invocation history using shipped subjects and simulated data. No paid provider or authorization proof."
    } }, id: "decision-models-01-settings",
  title: "Getting started and access/Companies and portability/Decision models/01 Settings", component: DecisionModelSettingsView,
  decorators: [Story => <main className="p-6"><Story /></main>],
  args: { settings: configured, choices, onSave: fn(), onTest: fn(), onAdd: fn() },
} satisfies Meta<typeof DecisionModelSettingsView>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Empty: Story = { args: { settings: unconfigured, choices: [] } };
export const SelectExisting: Story = { args: { settings: unconfigured } };
export const Configured: Story = {};
export const SponsorshipOff: Story = { args: { settings: { ...configured, allowBackground: false } } };
export const Disabled: Story = { args: { settings: { ...configured, enabled: false } } };
export const Reconnect: Story = { args: { choices: [{ ...choices[0]!, status: "needs_attention" }] } };
export const Revoked: Story = { args: { choices: [] } };
export const Testing: Story = { args: { testing: true } };
export const Results: Story = { args: { result } };
export const Failure: Story = { args: { result: { status: "failed", invocationId: "decision-failure", reportedModel: null, errorCode: "provider_auth_failed", usage: { inputTokens: 0, outputTokens: 0, costCents: "0", costStatus: "estimated" } } } };
const openRouter = choices[1]!;
const openRouterSettings = { ...configured, connectionId: openRouter.id, grantId: openRouter.grantId, provider: "openrouter" as const, model: openRouter.decisionModel };
const estimatedUsage: DecisionUsage = { inputTokens: 0, outputTokens: 0, costCents: "0", costStatus: "estimated" };
const openRouterFailure = (errorCode: string, usage: DecisionUsage = estimatedUsage): Story => ({ args: {
  settings: openRouterSettings,
  result: { status: "failed", invocationId: "decision-rejection", reportedModel: null, errorCode,
    usage },
} });
export const OpenRouterInsufficientCredits: Story = { ...openRouterFailure("provider_insufficient_credits") };
export const OpenRouterInFlightBudgetWait: Story = { args: {
  settings: openRouterSettings,
  result: { status: "failed", invocationId: "decision-rejection", reportedModel: null, errorCode: "provider_in_flight_budget", retryAfterSeconds: 60, usage: estimatedUsage },
} };
export const OpenRouterPayloadTooLarge: Story = { ...openRouterFailure("provider_payload_too_large") };
const unpricedUsage: DecisionUsage = { inputTokens: null, outputTokens: null, costCents: null, costStatus: "unpriced" };
const rateLimitedUnpricedUsage: DecisionUsage = { inputTokens: 123, outputTokens: 4, costCents: null, costStatus: "unpriced" };
const reportedCharge: DecisionUsage = { inputTokens: 123, outputTokens: 4, costCents: "0.0005166", costStatus: "reported" };
const reportedZero: DecisionUsage = { ...reportedCharge, costCents: "0.0000000" };
export const OpenRouterBillingUnresolved: Story = { ...openRouterFailure("provider_billing_unresolved", unpricedUsage) };
export const OpenRouterRateLimitedUnpriced: Story = { ...openRouterFailure("provider_rate_limited", rateLimitedUnpricedUsage) };
export const OpenRouterChargeReported: Story = { ...openRouterFailure("provider_failed", reportedCharge) };
export const OpenRouterZeroReported: Story = { ...openRouterFailure("provider_failed", reportedZero) };
export const OpenRouterTimeoutUnpriced: Story = { ...openRouterFailure("timeout", unpricedUsage) };
export const OpenRouterTimeoutChargeReported: Story = { ...openRouterFailure("timeout", reportedCharge) };
export const OpenRouterTimeoutZeroReported: Story = { ...openRouterFailure("timeout", reportedZero) };
export const Mobile: Story = { args: { result }, globals: { viewport: { value: "mobile1", isRotated: false } } };
