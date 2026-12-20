import "server-only";

import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";
import { isModelCoolingDown, isSelectableModel, providerEvidence } from "@/lib/openclaw/domains/model-management";

export async function findNativeTurnModel(agentId: string, modelRef: string, options: OpenClawCommandOptions = {}) {
  // OpenClaw publishes model keys and the selected auth profile separately.
  // Match the complete reference so another account cannot satisfy the check.
  const catalog = await getOpenClawAdapter().listModels(
    { view: "configured", agentId },
    { ...options, timeoutMs: 8_000, allowCliFallback: false }
  ).catch(() => null);

  const evidence = providerEvidence(catalog?.providerOutcomes);
  return catalog?.models.find(model => {
    const { blocked, profiles } = evidence(model.key.split("/", 1)[0]);
    // Only an existing configured route may defer a temporary cooldown to OpenClaw.
    // This does not make the model selectable for new assignments.
    if (blocked || (!isSelectableModel(model) && !isModelCoolingDown(model))) return false;
    if (model.key === modelRef) return true;
    const prefix = model.key + "@";
    return modelRef.startsWith(prefix) && profiles?.get(modelRef.slice(prefix.length)) === "ready";
  });
}
