import "server-only";

import {
  buildDiagnosticIssues,
  buildGatewayDiagnostics,
  buildSecurityWarnings,
  buildVersionDiagnostics
} from "@/lib/openclaw/adapter/diagnostics-adapter";
import { resolveAgentOsVersion } from "@/lib/agentos/version";
import { buildRuntimeDiagnosticsFromState } from "@/lib/openclaw/adapter/runtime-diagnostics-adapter";
import {
  getCachedOpenClawCapabilityMatrix,
  getOpenClawCapabilityMatrix,
  warmOpenClawCapabilityMatrix
} from "@/lib/openclaw/application/capability-matrix-service";
import {
  getCachedOpenClawCompatibilityReport,
  getOpenClawCompatibilityReport,
  warmOpenClawCompatibilityReport
} from "@/lib/openclaw/compat";
import {
  buildOpenClawBinarySelectionSnapshot,
  readOpenClawBinarySelection
} from "@/lib/openclaw/binary-selection";
import { getRecentOpenClawCommandDiagnostics, getResolvedOpenClawBin, resolveOpenClawVersion, runOpenClaw } from "@/lib/openclaw/cli";
import type {
  AgentConfigPayload,
  AgentPayload,
  GatewayStatusPayload,
  ModelsPayload,
  ModelsStatusPayload,
  OpenClawDeviceListPayload,
  OpenClawTaskListPayload,
  PresencePayload,
  StatusPayload
} from "@/lib/openclaw/client/gateway-client";
import { getOpenClawGatewayClient } from "@/lib/openclaw/client/gateway-client-factory";
import { isDeferredPayloadResult } from "@/lib/openclaw/client/payload-cache";
import { getOpenClawEventBridgeStreamStatus } from "@/lib/openclaw/application/event-bridge-service";
import { readOpenClawCompatibilityManifestOverride } from "@/lib/openclaw/compatibility-lab/store";
import { RuntimeDiagnosticsStateCache } from "@/lib/openclaw/state/runtime-diagnostics-cache";
import {
  buildModelRecords,
  buildModelsPayloadFromFallbackSources,
  filterModelsToConfiguredSelection,
  mergeConfiguredModelsIntoModelsPayload
} from "@/lib/openclaw/adapter/model-adapter";
import { resolveModelReadiness } from "@/lib/openclaw/domains/control-plane-normalization";
import { resolveEffectiveOpenClawCompatibilityManifest } from "@/lib/openclaw/update-compatibility";
import {
  getLatestOpenClawCompatibilitySmokeTest,
  getLatestRuntimeSmokeTest,
  type MissionControlSettings
} from "@/lib/openclaw/domains/control-plane-settings";
import { getConfigUpdatePacingSnapshotForSettings } from "@/lib/openclaw/application/config-pacing-service";
import type { SessionsPayload } from "@/lib/openclaw/domains/session-catalog";
import type { UpdateStatusPayload } from "@/lib/openclaw/adapter/gateway-payloads";
import { buildTaskHealthSummary } from "@/lib/openclaw/domains/task-health";
import type {
  MissionControlSnapshot,
  OpenClawAgent
} from "@/lib/openclaw/types";
import { resolveWorkspaceRoot } from "@/lib/openclaw/application/mission-control/snapshot-utils";

type PayloadReuseState = {
  reusedCachedValue: boolean;
};

const statusWarningProbeTtlMs = 60_000;
let statusWarningProbeExpiresAt = 0;
let statusWarningProbePromise: Promise<void> | null = null;

export async function buildMissionControlRuntimeDiagnostics(
  agents: Array<{ id: string; agentDir?: string | null }>,
  settings: MissionControlSettings,
  runtimeDiagnosticsStateCache: RuntimeDiagnosticsStateCache
) {
  const agentIds = agents.map((agent) => agent.id).filter(Boolean);
  const agentDirs = Object.fromEntries(
    agents
      .filter((agent) => agent.id)
      .map((agent) => [agent.id, agent.agentDir])
  );
  const runtimeState = await runtimeDiagnosticsStateCache.read(agentIds, agentDirs);
  const smokeTest = getLatestRuntimeSmokeTest(settings);
  return buildRuntimeDiagnosticsFromState(
    runtimeState,
    smokeTest
  ) satisfies MissionControlSnapshot["diagnostics"]["runtime"];
}

export async function buildLiveMissionControlDiagnostics(input: {
  profile: "interactive" | "refresh" | "system";
  settings: MissionControlSettings;
  configuredWorkspaceRoot: string | null;
  configuredGatewayUrl?: string | null;
  gatewayStatus?: GatewayStatusPayload;
  status?: StatusPayload;
  taskList?: OpenClawTaskListPayload;
  updateStatus?: UpdateStatusPayload;
  hasOpenClawSignal: boolean;
  runtimeDiagnostics: MissionControlSnapshot["diagnostics"]["runtime"];
  workspaceContextIssues?: string[];
  workspaceContextHasActiveIssues?: boolean;
  models: ModelsPayload["models"];
  agents: OpenClawAgent[];
  modelStatus?: ModelsStatusPayload;
  configuredModelIds?: Iterable<string>;
  deviceAccess?: OpenClawDeviceListPayload;
  payloadResults: {
    gatewayStatus: PromiseSettledResult<GatewayStatusPayload>;
    status: PromiseSettledResult<StatusPayload>;
    updateStatus: PromiseSettledResult<UpdateStatusPayload>;
    deviceAccess: PromiseSettledResult<OpenClawDeviceListPayload>;
    taskList: PromiseSettledResult<OpenClawTaskListPayload>;
    agents: PromiseSettledResult<AgentPayload>;
    agentConfig: PromiseSettledResult<AgentConfigPayload>;
    models: PromiseSettledResult<ModelsPayload>;
    modelStatus: PromiseSettledResult<ModelsStatusPayload>;
    sessions: PromiseSettledResult<SessionsPayload>;
    presence: PromiseSettledResult<PresencePayload>;
  };
  gatewayStatusRejectedWithCachedValue: boolean;
  payloadReuse: {
    status: PayloadReuseState;
    taskList: PayloadReuseState;
    updateStatus: PayloadReuseState;
    agents: PayloadReuseState;
    agentConfig: PayloadReuseState;
    models: PayloadReuseState;
    modelStatus: PayloadReuseState;
    sessions: PayloadReuseState;
    presence: PayloadReuseState;
  };
}) {
  const modelReadiness = resolveModelReadiness(
    input.models,
    input.modelStatus,
    input.configuredModelIds
  );
  const securityWarnings = buildSecurityWarnings(input.status);
  const transport = getOpenClawGatewayClient()?.getDiagnostics?.();
  const versionDiagnostics = buildVersionDiagnostics({
    status: input.status,
    runningVersion: transport?.runningVersion,
    updateStatus: input.updateStatus,
    updateStatusError: describePayloadError(input.payloadResults.updateStatus),
    fallbackVersion: (await resolveOpenClawVersion()) ?? undefined
  });
  const openClawBinarySelection = buildOpenClawBinarySelectionSnapshot(
    await readOpenClawBinarySelection(),
    getResolvedOpenClawBin()
  );
  const capabilityMatrix =
    input.profile === "interactive"
      ? getCachedOpenClawCapabilityMatrix() ?? undefined
      : await getOpenClawCapabilityMatrix().catch(() => undefined);
  if (input.profile === "interactive" && !capabilityMatrix) {
    warmOpenClawCapabilityMatrix();
  }
  const statusTransport = transport?.fallbackCounts.status ? "cli-fallback" : "gateway-native";
  const taskListTransport = transport?.fallbackCounts["tasks.list"] ? "cli-fallback" : "gateway-native";
  const compatibilityReport =
    input.profile === "interactive"
      ? getCachedOpenClawCompatibilityReport() ?? undefined
      : await getOpenClawCompatibilityReport({
        status: input.status ?? null,
        gatewayStatus: input.gatewayStatus ?? null,
        transport,
        includeLiveShapeChecks: false
      }).catch(() => undefined);
  if (input.profile === "interactive" && !compatibilityReport) {
    warmOpenClawCompatibilityReport();
  }
  const updateCompatibilityManifest = await readOpenClawCompatibilityManifestOverride();
  const commandHistory = await getCommandHistoryWithStatusWarningProbe(input.hasOpenClawSignal);

  return buildGatewayDiagnostics({
    gatewayStatus: input.gatewayStatus,
    status: input.status,
    deviceAccess: input.deviceAccess,
    taskHealth: buildTaskHealthSummary({
      status: input.status,
      taskList: input.taskList,
      agents: input.agents,
      statusAvailable: input.payloadResults.status.status === "fulfilled",
      taskListAvailable: input.payloadResults.taskList.status === "fulfilled",
      statusTransport: input.payloadResults.status.status === "fulfilled" ? statusTransport : "unknown",
      taskListTransport: input.payloadResults.taskList.status === "fulfilled" ? taskListTransport : "unknown",
      auditTransport: input.status?.taskAudit ? statusTransport : "unknown",
      fallbackReason: describePayloadError(input.payloadResults.taskList)
    }),
    configuredWorkspaceRoot: input.configuredWorkspaceRoot,
    workspaceRoot: resolveWorkspaceRoot(input.configuredWorkspaceRoot),
    configuredGatewayUrl: input.configuredGatewayUrl,
    hasOpenClawSignal: input.hasOpenClawSignal,
    securityWarnings,
    runtimeDiagnostics: input.runtimeDiagnostics,
    openClawBinarySelection,
    modelReadiness,
    capabilityMatrix,
    compatibilityReport,
    configUpdatePacing: getConfigUpdatePacingSnapshotForSettings(input.settings),
    compatibilitySmokeTest: getLatestOpenClawCompatibilitySmokeTest(input.settings),
    updateCompatibilityManifest: resolveEffectiveOpenClawCompatibilityManifest({
      overrideManifest: updateCompatibilityManifest
    }),
    commandHistory,
    transport,
    eventBridge: getOpenClawEventBridgeStreamStatus(),
    runtimeIssueStates: input.settings.runtimeIssues,
    versionDiagnostics,
    agentOsVersion: await resolveAgentOsVersion(),
    workspaceContextHasActiveIssues: input.workspaceContextHasActiveIssues ?? false,
    issues: buildDiagnosticIssues({
      payloadResults: input.payloadResults,
      gatewayStatusRejectedWithCachedValue: input.gatewayStatusRejectedWithCachedValue,
      payloadReuse: input.payloadReuse,
      runtimeIssues: [
        ...input.runtimeDiagnostics.issues,
        ...(input.workspaceContextIssues ?? [])
      ]
    })
  });
}

async function getCommandHistoryWithStatusWarningProbe(hasOpenClawSignal: boolean) {
  if (!hasOpenClawSignal) {
    return getRecentOpenClawCommandDiagnostics();
  }

  const now = Date.now();
  if (now >= statusWarningProbeExpiresAt && !statusWarningProbePromise) {
    statusWarningProbeExpiresAt = now + statusWarningProbeTtlMs;
    statusWarningProbePromise = runOpenClaw(["status", "--json"], { timeoutMs: 20_000 })
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        statusWarningProbePromise = null;
      });
  }

  if (statusWarningProbePromise) {
    await statusWarningProbePromise;
  }

  return getRecentOpenClawCommandDiagnostics();
}

function describePayloadError(result: PromiseSettledResult<unknown>) {
  if (result.status !== "rejected" || isDeferredPayloadResult(result)) {
    return undefined;
  }

  return result.reason instanceof Error ? result.reason.message : String(result.reason);
}

export function buildMissionControlModelRecords(input: {
  checkedAt?: string;
  models: ModelsPayload["models"];
  agents: OpenClawAgent[];
  modelStatus?: ModelsStatusPayload;
  configuredModelIds?: Iterable<string>;
}) {
  const configuredModelIds = Array.from(input.configuredModelIds ?? []);
  const mergedModels = mergeConfiguredModelsIntoModelsPayload(input.models, configuredModelIds);

  return buildModelRecords(
    filterModelsToConfiguredSelection(mergedModels, configuredModelIds, input.agents),
    input.agents,
    input.modelStatus
  ).map(model => input.checkedAt ? { ...model, availabilityCheckedAt: input.checkedAt } : model);
}

export function buildFallbackModels(input: {
  agentConfig: AgentConfigPayload;
  modelStatus?: ModelsStatusPayload;
  configuredModelIds?: Iterable<string>;
}) {
  return buildModelsPayloadFromFallbackSources(
    input.agentConfig,
    input.modelStatus,
    input.configuredModelIds ?? []
  );
}
