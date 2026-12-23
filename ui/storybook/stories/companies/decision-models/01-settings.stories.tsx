import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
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
export const Failure: Story = { args: { result: { status: "failed", invocationId: "decision-failure", errorCode: "provider_auth_failed", usage: { inputTokens: 0, outputTokens: 0, costCents: "0", costStatus: "estimated" } } } };
const openRouter = choices[1]!;
const openRouterRejection = (errorCode: string, unresolved = false): Story => ({ args: {
  settings: { ...configured, connectionId: openRouter.id, grantId: openRouter.grantId, provider: "openrouter", model: openRouter.decisionModel },
  result: { status: "failed", invocationId: "decision-rejection", errorCode,
    usage: unresolved ? { inputTokens: null, outputTokens: null, costCents: null, costStatus: "unpriced" }
      : { inputTokens: 0, outputTokens: 0, costCents: "0", costStatus: "estimated" } },
} });
export const OpenRouterInsufficientCredits: Story = { ...openRouterRejection("provider_insufficient_credits") };
export const OpenRouterPayloadTooLarge: Story = { ...openRouterRejection("provider_payload_too_large") };
export const OpenRouterBillingUnresolved: Story = { ...openRouterRejection("provider_billing_unresolved", true) };
export const Mobile: Story = { args: { result }, globals: { viewport: { value: "mobile1", isRotated: false } } };
