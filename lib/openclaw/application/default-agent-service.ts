import "server-only";

import { setTimeout as delay } from "node:timers/promises";

import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { clearMissionControlCaches } from "@/lib/openclaw/application/mission-control-service";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";

export function buildDefaultAgentPatch(config: Record<string, unknown>, agentId: string) {
  const agents = asRecord(config.agents);
  const entries = asRecord(agents?.entries);
  const list = Array.isArray(agents?.list) ? agents.list.map(asRecord) : [];
  if (!Object.hasOwn(entries ?? {}, agentId) && !list.some((entry) => entry?.id === agentId)) {
    throw new Error("OpenClaw has no configured entry for this agent.");
  }

  if (agents?.ownership === "explicit") {
    // In explicit ownership mode this is the native default for unscoped operations.
    return { agents: { defaults: { systemAgent: { agentId } } } };
  }

  if (entries) {
    return {
      agents: {
        entries: Object.fromEntries(Object.entries(entries)
          .filter(([id, entry]) => id === agentId || asRecord(entry)?.default === true)
          .map(([id]) => [id, { default: id === agentId ? true : null }]))
      }
    };
  }

  return { agents: { list: list.map((entry) => {
    if (!entry) throw new Error("OpenClaw returned an invalid legacy agent entry.");
    if (entry.id === agentId) return { ...entry, default: true };
    if (entry.default !== true) return entry;
    const next = { ...entry };
    delete next.default;
    return next;
  }) } };
}

export async function setOpenClawDefaultAgent(agentId: string, gatewayOptions: OpenClawCommandOptions) {
  const adapter = getOpenClawAdapter();
  if (!adapter.getConfigSnapshot) throw new Error("OpenClaw configuration snapshots are unavailable.");
  const options = { ...gatewayOptions, allowCliFallback: false, timeoutMs: 15_000 };
  const [configuration, roster] = await Promise.all([
    adapter.getConfigSnapshot(options),
    adapter.listAgents(options)
  ]);
  const selected = roster.agents.find((entry) => entry.id === agentId && entry.kind !== "system");
  const baseHash = configuration.hash ?? configuration.configRevisionHash;
  if (!selected || configuration.valid === false || !configuration.config || !baseHash) {
    throw new Error("OpenClaw could not verify the agent and current configuration revision.");
  }

  const patch = buildDefaultAgentPatch(configuration.config, agentId);
  await adapter.call("config.patch", { raw: JSON.stringify(patch), baseHash }, options);

  // Native configuration can be saved before the running Gateway reloads it.
  for (const wait of [0, 300, 750, 1_500]) {
    if (wait) await delay(wait);
    const current = await adapter.listAgents({ ...options, timeoutMs: 3_000 }).catch(() => null);
    if (current?.defaultId === agentId && current.selectionRequired !== true) {
      clearMissionControlCaches();
      return { defaultAgentId: agentId, confirmed: true };
    }
  }
  clearMissionControlCaches();
  return { defaultAgentId: agentId, confirmed: false };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
