import "server-only";

import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { isOpenAiBackedModel } from "@/lib/openclaw/domains/model-provider-connection";
import {
  buildOpenAiAuthLoginCommand,
  resolveOpenAiAuthRecoveryMessage
} from "@/lib/openclaw/model-auth-errors";
import type { ModelsStatusPayload } from "@/lib/openclaw/client/gateway-client";

export async function checkOpenAiRuntimeAuth({ agentId, modelId }: {
  agentId: string;
  modelId?: string | null;
}) {
  if (!agentId.trim() || !modelId || !isOpenAiBackedModel(modelId)) return;

  // Status is advisory. A failed status read leaves the actual turn to OpenClaw.
  const status = await getOpenClawAdapter().getAgentModelStatus({ agentId }, { timeoutMs: 8_000 })
    .catch(() => null);
  const block = status && resolveOpenAiRuntimeAuthBlock(status);
  if (block) throw new Error(block);
}

export function resolveOpenAiRuntimeAuthBlock(modelStatus: ModelsStatusPayload) {
  const unusableProfiles = Array.isArray(modelStatus.auth?.unusableProfiles)
    ? modelStatus.auth.unusableProfiles
    : [];
  const blockedIds = new Set<string>();
  for (const entry of unusableProfiles) {
    if (!isRecord(entry)) {
      continue;
    }

    const provider = readString(entry.provider)?.toLowerCase();
    const profileId = readString(entry.profileId)?.toLowerCase();
    const kind = readString(entry.kind)?.toLowerCase();
    const status = readString(entry.status)?.toLowerCase();
    const issue = readString(entry.issue)?.toLowerCase();

    if (
      provider === "openai" &&
      profileId?.startsWith("openai:") &&
      ["cooldown", "expired", "missing", "invalid", "error", "disabled", "revoked"].some((value) =>
        kind === value || status === value || issue?.includes(value)
      )
    ) blockedIds.add(profileId);
  }

  if (!blockedIds.size) return null;
  const provider = modelStatus.auth?.oauth?.providers?.find(entry => entry.provider === "openai");
  if (provider?.status === "ok" && Array.isArray(provider.effectiveProfiles) &&
      provider.effectiveProfiles.some(entry => {
        if (!isRecord(entry) || entry.status !== "ok") return false;
        const id = readString(entry.profileId)?.toLowerCase();
        return id?.startsWith("openai:") && !blockedIds.has(id);
      })) return null;

  return resolveOpenAiAuthRecoveryMessage(
    buildOpenAiAuthLoginCommand("openclaw", { force: true })
  );
}

function readString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
