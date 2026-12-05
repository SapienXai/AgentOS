import { z } from "zod";

import { modelSetupWizardResultSchema, type ModelSetupWizardStep } from "@/lib/openclaw/domains/model-setup-wizard";

export const channelWizardResultSchema = modelSetupWizardResultSchema.extend({
  accounts: z.array(z.object({ channel: z.string().min(1), accountId: z.string().min(1) })).optional()
});
export const channelWizardSessionSchema = z.object({ sessionId: z.string().min(1) });

export type ChannelWizardResult = {
  done: boolean;
  status?: "running" | "done" | "cancelled" | "error";
  error?: string;
  step?: ModelSetupWizardStep;
  accounts?: Array<{ channel: string; accountId: string }>;
};
