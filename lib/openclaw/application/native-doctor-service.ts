import "server-only";

import { randomUUID } from "node:crypto";
import { OPENCLAW_GATEWAY_BASELINE_REQUIRED_METHODS } from "@/lib/openclaw/client/gateway-compatibility";
import path from "node:path";
import { resolveLocalCliRuntimeIdentity } from "@/lib/openclaw/client/memory-cli-locality";
import { getOpenClawAdapter, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { getOpenClawCapabilityMatrix } from "@/lib/openclaw/application/capability-matrix-service";
import {
  classifyNativeMutationError,
  normalizeClientError
} from "@/lib/openclaw/client/native-ws-gateway-errors";
import { compareVersionStrings } from "@/lib/openclaw/domains/control-plane-normalization";
import type {
  OpenClawRuntimeIdentity,
  OpenClawCommandOptions,
  OpenClawGatewayClient,
  OpenClawGatewayRestartRequestInput,
  OpenClawGatewaySuspendPrepareInput,
  OpenClawGatewaySuspendResumeInput,
  OpenClawGatewaySuspendStatusInput,
  OpenClawUpdateRunRecord,
  OpenClawUpdateRunInput
} from "@/lib/openclaw/client/types";
import type { OpenClawCapabilityMatrix, OpenClawUpdateDecision } from "@/lib/openclaw/types";
import { openClawScopesAllow } from "@/lib/openclaw/identity/types";
import { redactSecretText } from "@/lib/security/redaction";

export type NativeReadStatus = "available" | "unavailable" | "forbidden" | "unknown";
export type NativeHealthStatus = "healthy" | "degraded" | "unavailable" | "unknown";
export type NativeConfigApplicationStatus = "applied" | "restart-required" | "unknown";
export type NativeUpdateStatus = "available" | "current" | "unavailable" | "unknown";
export type NativeRecoveryStatus = "healthy" | "needs-attention" | "restart-required" | "unavailable" | "unknown";

export type NativeUpdateRunProjection = {
  runId: string;
  createdAtMs: number;
  updatedAtMs: number;
  trigger: OpenClawUpdateRunRecord["trigger"];
  phase: OpenClawUpdateRunRecord["phase"];
  status: OpenClawUpdateRunRecord["status"];
  reason: string | null;
  targetVersion: string | null;
  beforeVersion: string | null;
  afterVersion: string | null;
  steps: Array<{ step: string; status: string; startedAtMs?: number; endedAtMs?: number; detail?: string }>;
  verification: {
    booted?: boolean;
    runningVersion?: string | null;
    serviceRunning?: boolean;
    versionMatch?: boolean;
    channelsReady?: boolean;
    inferenceProbe?: string;
    noticeDelivered?: boolean;
    doctorHint?: string | null;
  } | null;
  repair: Array<{ attempt: number; status: string; startedAtMs?: number; endedAtMs?: number; summary?: string; reason?: string }>;
  confirmedAtMs: number | null;
  finishedAtMs: number | null;
  downtimeMs: number | null;
};

export type NativeDoctorSnapshot = {
  generatedAt: string;
  source: "openclaw-native";
  runtime: {
    status: NativeHealthStatus;
    reachable: boolean | null;
    explanation: string;
  };
  status: {
    readStatus: NativeReadStatus;
    runtimeVersion: string | null;
    version: string | null;
    updateChannel: string | null;
    gatewayReachable: boolean | null;
    gatewayMode: string | null;
  };
  diagnostics: {
    status: NativeReadStatus;
    stability: Record<string, unknown> | null;
  };
  config: {
    readStatus: NativeReadStatus;
    valid: boolean | null;
    configuredRevisionHash: string | null;
    appliedRevisionHash: string | null;
    hotReloadStatus: string | null;
    application: NativeConfigApplicationStatus;
    explanation: string;
  };
  update: {
    readStatus: NativeReadStatus;
    status: NativeUpdateStatus;
    updateAvailable: boolean | null;
    currentVersion: string | null;
    latestVersion: string | null;
    /** Fresh channel availability discovered through the explicit read-only fallback. */
    gatewayLatestVersion?: string | null;
    channelTargetVerified?: boolean;
    channelDiscoveryRequired?: boolean;
    channelDiscoveryReason?: string | null;
    discoveredAvailableVersion?: string | null;
    availabilitySource?: "native-gateway" | "openclaw-cli-fallback" | null;
    effectiveChannel: string | null;
    schedule: Record<string, unknown> | null;
    activeRun?: NativeUpdateRunProjection | null;
    lastRun?: NativeUpdateRunProjection | null;
    explanation: string;
  };
  recovery: {
    status: NativeRecoveryStatus;
    issues: string[];
    actions: Array<"refresh" | "probe" | "restart" | "update">;
    explanation: string;
  };
  identity: {
    connectionId: string | null;
    deviceId: string | null;
    connectionGeneration: number | null;
    authenticated: boolean | null;
    role: string | null;
    grantedScopesKnown: boolean | null;
    updateAuthorized: boolean;
  };
  reads: Record<string, NativeReadStatus>;
};

export type NativeDoctorConfirmation = {
  challengeId: string | null;
  connectionId: string | null;
  deviceId: string | null;
  connectionGeneration: number | null;
  currentVersion: string | null;
  effectiveChannel: string | null;
  selectedVersion?: string;
  reviewFingerprint?: string;
  availableVersion: string | null;
  updateReadStatus: NativeReadStatus;
  updateStatus: NativeUpdateStatus;
  updateAvailable: boolean | null;
  availabilitySource: NativeDoctorSnapshot["update"]["availabilitySource"];
  authenticated: boolean | null;
  grantedScopesKnown: boolean | null;
  updateAuthorized: boolean;
  runtimeStatus: NativeHealthStatus;
  statusReadStatus: NativeReadStatus;
  configReadStatus: NativeReadStatus;
  configValid: boolean | null;
  configApplication: NativeConfigApplicationStatus;
  configuredRevisionHash: string | null;
  appliedRevisionHash: string | null;
  recoveryStatus: NativeRecoveryStatus;
  agentOsVersion: string | null;
  compatibilityStatus: OpenClawUpdateDecision["status"] | null;
  compatibilityAllowed: boolean | null;
  requiresAgentOsUpdate: boolean | null;
  minRequiredAgentOsVersion: string | null;
};

export type NativeDoctorMutationOutcome = {
  outcome: "succeeded" | "accepted" | "deferred" | "skipped" | "failed" | "unknown";
  method: string;
  result: Record<string, unknown> | null;
  reconciliation: "not-required" | "confirmed" | "inconclusive";
  verification: NativeDoctorVerification;
  message: string;
};

export type NativeDoctorVerification = {
  status: "not-required" | "verified" | "unknown";
  message: string;
  connectionGeneration: number | null;
};

const NATIVE_READ_TIMEOUT_MS = 12_000;
const RESTART_RECONNECT_TIMEOUT_MS = 45_000;
const NATIVE_UPDATE_CONFIRMATION_TTL_MS = 2 * 60_000;
const MAX_NATIVE_UPDATE_CONFIRMATIONS = 512;
let nativeUpdateRunInFlight = false;
const nativeUpdateConfirmations = new Map<string, {
  actorId: string;
  expiresAt: number;
  confirmation: NativeDoctorConfirmation;
}>();

/** Prevent simultaneous AgentOS requests from issuing duplicate native update.run calls. */
export function claimNativeUpdateRunAdmission(): (() => void) | null {
  if (nativeUpdateRunInFlight) return null;
  nativeUpdateRunInFlight = true;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    nativeUpdateRunInFlight = false;
  };
}

export async function getNativeDoctorSnapshot(
  options: { adapter?: OpenClawAdapter; commandOptions?: OpenClawCommandOptions; probe?: boolean; refreshCheckout?: boolean; discoverAvailability?: boolean } = {}
): Promise<NativeDoctorSnapshot> {
  const adapter = options.adapter ?? getOpenClawAdapter();
  const commandOptions = {
    timeoutMs: NATIVE_READ_TIMEOUT_MS,
    ...options.commandOptions
  };

  const [health, status, diagnostics, config, identity] = await Promise.all([
    readNative(() => adapter.getNativeHealth?.({
      ...commandOptions,
      ...(options.probe === undefined ? {} : { probe: options.probe })
    })),
    readNative(() => adapter.getNativeStatus?.(commandOptions)),
    readNative(() => adapter.getDiagnosticsStability?.(commandOptions)),
    readNative(() => adapter.getConfigSnapshot?.(commandOptions)),
    readNative(async () => {
      const connection = adapter.getConnectionIdentity?.();
      const nativeIdentity = await connection?.client.getOperatorIdentity?.(commandOptions);
      const diagnostics = connection?.client.getDiagnostics?.();
      return nativeIdentity ?? diagnostics?.operatorIdentity ?? null;
    })
  ]);
  const update = identity.status === "available" && identity.value?.grantedScopesKnown === true
    && !openClawScopesAllow(identity.value.grantedScopes, ["operator.admin"])
    ? { status: "forbidden" as const, value: null }
    : await readNative(() => adapter.getNativeUpdateStatus?.({
      ...commandOptions,
      ...(options.refreshCheckout === undefined ? {} : { refreshCheckout: options.refreshCheckout })
    }));

  const healthPayload = health.value;
  const healthStatus: NativeHealthStatus = health.status === "unavailable"
    ? "unavailable"
    : health.status !== "available"
      ? "unknown"
      : healthPayload?.ok === true
        ? "healthy"
        : healthPayload?.ok === false
          ? "degraded"
          : "unknown";
  const configPayload = config.value;
  const configuredRevisionHash = readNonEmptyString(configPayload?.configRevisionHash);
  const appliedRevisionHash = readNonEmptyString(configPayload?.appliedConfigHash);
  const configApplication: NativeConfigApplicationStatus = configuredRevisionHash && appliedRevisionHash
    ? configuredRevisionHash === appliedRevisionHash
      ? "applied"
      : "restart-required"
    : "unknown";
  const healthConfigReload = isRecord(healthPayload?.configReload) ? healthPayload.configReload : null;
  const statusPayload = status.value;
  const updatePayload = update.value;
  const updateAvailableRecord = isRecord(updatePayload?.updateAvailable) ? updatePayload.updateAvailable : null;
  const schedule = updatePayload?.schedule;
  const scheduleTarget = isRecord(schedule?.target) ? schedule.target : null;
  const campaign = isRecord(schedule?.campaign) ? schedule.campaign : null;
  const checkoutTarget = scheduleTarget?.kind === "git" || Boolean(readNonEmptyString(updateAvailableRecord?.upstreamSha));
  // Manual requests adopt an existing native campaign, whose package target is pinned.
  const campaignVersion = campaign && scheduleTarget?.kind === "package" ? readNonEmptyString(scheduleTarget.version) : null;
  const gatewayLatestVersion = checkoutTarget ? null : campaignVersion
    ?? readNonEmptyString(updateAvailableRecord?.latestVersion) ?? readNonEmptyString(scheduleTarget?.version);
  const updateAvailable = updatePayload ? updateAvailableRecord !== null || Boolean(campaign && scheduleTarget) || gatewayLatestVersion !== null : null;
  const nativeCurrentVersion = readNonEmptyString(updateAvailableRecord?.currentVersion)
    || readNonEmptyString(statusPayload?.runtimeVersion)
    || readNonEmptyString(statusPayload?.version);
  const fallbackDiscovery = options.discoverAvailability !== false && update.status === "available"
    ? await discoverOpenClawUpdateTarget(adapter, commandOptions)
    : null;
  const client = adapter.getConnectionIdentity?.()?.client;
  const sameLocalDiscovery = isSameLocalUpdateDiscovery(
    client?.getRuntimeIdentity?.(), resolveLocalCliRuntimeIdentity()
  );
  const channelTargetVerified = isFreshChannelUpdateTarget({
    discovery: fallbackDiscovery,
    effectiveChannel: readNonEmptyString(updatePayload?.effectiveChannel),
    localityProven: sameLocalDiscovery,
    hasCampaign: isRecord(updatePayload?.schedule?.campaign),
    hasActiveRun: isRecord(updatePayload?.activeRun) && updatePayload.activeRun.status === "running"
  });
  const channelDiscoveryRequired = sameLocalDiscovery && isRecord(updatePayload?.schedule?.install) && updatePayload.schedule.install.kind === "package" &&
    !isRecord(updatePayload?.schedule?.campaign) && !(isRecord(updatePayload?.activeRun) && updatePayload.activeRun.status === "running");
  const nativeLatestVersion = channelTargetVerified ? fallbackDiscovery!.version : gatewayLatestVersion;
  const discoveredAvailableVersion = fallbackDiscovery?.version || nativeLatestVersion || null;
  const availabilitySource = channelTargetVerified ? fallbackDiscovery!.source : nativeLatestVersion
    ? "native-gateway" as const
    : fallbackDiscovery?.version
      ? fallbackDiscovery.source
      : null;
  const recoveryStatus: NativeRecoveryStatus = configApplication === "restart-required"
    ? "restart-required"
    : healthStatus === "unavailable"
      ? "unavailable"
      : healthStatus === "unknown" || status.status === "unknown"
        ? "unknown"
        : healthStatus === "degraded"
          ? "needs-attention"
          : "healthy";
  const recoveryIssues = [
    ...(configApplication === "restart-required" ? ["Saved configuration is newer than the active Gateway."] : []),
    ...(healthStatus === "degraded" ? ["OpenClaw reported a degraded runtime."] : []),
    ...(healthStatus === "unavailable" ? ["OpenClaw health is unavailable."] : []),
    ...(healthStatus === "unknown" ? ["OpenClaw health could not be verified."] : []),
  ];
  const recoveryActions: NativeDoctorSnapshot["recovery"]["actions"] = ["refresh", "probe"];
  if (configApplication === "restart-required") recoveryActions.push("restart");
  if (updateAvailable) recoveryActions.push("update");

  return {
    generatedAt: new Date().toISOString(),
    source: "openclaw-native",
    runtime: {
      status: healthStatus,
      reachable: health.status === "available" ? true : health.status === "unavailable" ? false : null,
      explanation: healthStatus === "healthy"
        ? "OpenClaw reported a healthy Gateway."
        : healthStatus === "degraded"
          ? "OpenClaw is reachable but reported a degraded runtime."
          : healthStatus === "unavailable"
            ? "The native OpenClaw health method is unavailable."
        : "AgentOS could not verify the current OpenClaw runtime health.",
    },
    status: {
      readStatus: status.status,
      runtimeVersion: readNonEmptyString(statusPayload?.runtimeVersion),
      version: readNonEmptyString(statusPayload?.version),
      updateChannel: readNonEmptyString(statusPayload?.updateChannel),
      gatewayReachable: typeof statusPayload?.gateway?.reachable === "boolean" ? statusPayload.gateway.reachable : null,
      gatewayMode: readNonEmptyString(statusPayload?.gateway?.mode)
    },
    diagnostics: {
      status: diagnostics.status,
      stability: diagnostics.value ? projectStability(diagnostics.value) : null
    },
    config: {
      readStatus: config.status,
      valid: typeof configPayload?.valid === "boolean" ? configPayload.valid : null,
      configuredRevisionHash,
      appliedRevisionHash,
      hotReloadStatus: readNonEmptyString(healthConfigReload?.hotReloadStatus),
      application: configApplication,
      explanation: configApplication === "applied"
        ? "The configured revision is applied by the active Gateway."
        : configApplication === "restart-required"
          ? "The configured revision differs from the revision applied by the active Gateway."
          : "AgentOS could not determine whether the configured revision is applied.",
    },
    update: {
      readStatus: update.status,
      status: update.status === "unavailable" || update.status === "forbidden"
        ? "unavailable"
        : update.status !== "available"
          ? "unknown"
          : channelTargetVerified ? (nativeCurrentVersion && compareVersionStrings(nativeLatestVersion!, nativeCurrentVersion) > 0 ? "available" : "current") : updateAvailable
            ? "available"
            : "current",
      updateAvailable: channelTargetVerified ? Boolean(nativeCurrentVersion && compareVersionStrings(nativeLatestVersion!, nativeCurrentVersion) > 0) : updateAvailable,
      gatewayLatestVersion,
      channelTargetVerified,
      channelDiscoveryRequired,
      channelDiscoveryReason: !sameLocalDiscovery ? "Local CLI discovery does not match the connected Gateway configuration." : (fallbackDiscovery && fallbackDiscovery.channel !== updatePayload?.effectiveChannel ? "Discovery channel differs from the Gateway channel." : null),
      currentVersion: nativeCurrentVersion,
      latestVersion: nativeLatestVersion,
      discoveredAvailableVersion,
      availabilitySource,
      effectiveChannel: readNonEmptyString(updatePayload?.effectiveChannel),
      schedule: projectUpdateSchedule(updatePayload?.schedule),
      activeRun: projectUpdateRun(updatePayload?.activeRun),
      lastRun: projectUpdateRun(updatePayload?.lastRun),
      explanation: channelTargetVerified
        ? "Latest channel release checked through OpenClaw CLI; installation uses the native Gateway updater."
        : update.status === "available"
        ? updateAvailable
          ? checkoutTarget
            ? "OpenClaw reports a checkout revision update. Open OpenClaw to review the Git revision and apply it."
            : gatewayLatestVersion && updatePayload?.effectiveChannel
            ? "OpenClaw reports an update is available."
            : "OpenClaw has not supplied a version and channel for this update. Check again or review the update in OpenClaw."
          : fallbackDiscovery?.version
            ? `OpenClaw's Gateway did not expose an update target; its read-only CLI status fallback found v${fallbackDiscovery.version}.`
            : "OpenClaw reports no update is currently available."
        : update.status === "unavailable"
          ? "The native OpenClaw update status method is unavailable."
          : update.status === "forbidden"
            ? "OpenClaw update status requires operator admin access."
          : "AgentOS could not verify the current OpenClaw update state.",
    },
    recovery: {
      status: recoveryStatus,
      issues: recoveryIssues,
      actions: recoveryActions,
      explanation: recoveryStatus === "restart-required"
        ? "OpenClaw reports that a restart is required to apply the saved configuration."
        : recoveryStatus === "needs-attention"
          ? "OpenClaw reported an operational issue that needs investigation."
          : recoveryStatus === "unavailable"
            ? "OpenClaw recovery state is unavailable."
            : recoveryStatus === "unknown"
              ? "AgentOS could not verify the current recovery state."
              : "No native recovery issue is currently reported."
    },
    identity: {
      connectionId: readNonEmptyString(identity.value?.connectionId),
      deviceId: readNonEmptyString(identity.value?.deviceId),
      connectionGeneration: readConnectionGeneration(adapter),
      authenticated: typeof identity.value?.authenticated === "boolean" ? identity.value.authenticated : null,
      role: readNonEmptyString(identity.value?.role),
      grantedScopesKnown: typeof identity.value?.grantedScopesKnown === "boolean"
        ? identity.value.grantedScopesKnown
        : null,
      updateAuthorized: identity.status === "available" &&
        identity.value?.source === "native-handshake" &&
        identity.value.authenticated === true &&
        identity.value.grantedScopesKnown === true &&
        Array.isArray(identity.value.grantedScopes) &&
        openClawScopesAllow(identity.value.grantedScopes, ["operator.admin"])
    },
    reads: {
      health: health.status,
      status: status.status,
      "diagnostics.stability": diagnostics.status,
      "config.get": config.status,
      "update.status": update.status,
      identity: identity.status
    }
  };
}

export async function executeNativeDoctorMutation(
  input:
    | { action: "update.run"; input?: OpenClawUpdateRunInput }
    | { action: "update.hold" }
    | { action: "gateway.restart.request"; input?: OpenClawGatewayRestartRequestInput }
    | { action: "gateway.suspend.prepare"; input: OpenClawGatewaySuspendPrepareInput }
    | { action: "gateway.suspend.status"; input: OpenClawGatewaySuspendStatusInput }
    | { action: "gateway.suspend.resume"; input: OpenClawGatewaySuspendResumeInput },
  options: { adapter?: OpenClawAdapter; commandOptions?: OpenClawCommandOptions } = {}
): Promise<NativeDoctorMutationOutcome> {
  const adapter = options.adapter ?? getOpenClawAdapter();
  const commandOptions = options.commandOptions;

  try {
    let result: Record<string, unknown>;
    switch (input.action) {
      case "update.run":
        result = await requireNativeMethod(adapter.runNativeUpdate, "update.run")?.call(adapter, input.input, commandOptions) as Record<string, unknown>;
        return normalizeNativeUpdateRunOutcome(result);
      case "update.hold":
        result = await requireNativeMethod(adapter.holdNativeUpdate, "update.hold")?.call(adapter, commandOptions) as Record<string, unknown>;
        return buildMutationOutcome("update.hold", result, "succeeded", "OpenClaw processed the update hold request.");
      case "gateway.restart.request":
        result = await requireNativeMethod(adapter.requestNativeGatewayRestart, "gateway.restart.request")?.call(adapter, input.input, commandOptions) as Record<string, unknown>;
        return buildMutationOutcome("gateway.restart.request", result, readRestartOutcome(result), "OpenClaw accepted the native Gateway restart request.");
      case "gateway.suspend.prepare":
        result = await requireNativeMethod(adapter.prepareNativeGatewaySuspend, "gateway.suspend.prepare")?.call(adapter, input.input, commandOptions) as Record<string, unknown>;
        return buildMutationOutcome("gateway.suspend.prepare", result, readSuspendOutcome(result), "OpenClaw returned the native Gateway suspension state.");
      case "gateway.suspend.status":
        result = await requireNativeMethod(adapter.getNativeGatewaySuspendStatus, "gateway.suspend.status")?.call(adapter, input.input, commandOptions) as Record<string, unknown>;
        return buildMutationOutcome("gateway.suspend.status", result, "succeeded", "OpenClaw returned the native suspension state.");
      case "gateway.suspend.resume":
        result = await requireNativeMethod(adapter.resumeNativeGatewaySuspend, "gateway.suspend.resume")?.call(adapter, input.input, commandOptions) as Record<string, unknown>;
        return buildMutationOutcome("gateway.suspend.resume", result, "succeeded", "OpenClaw accepted the native Gateway resume request.");
    }
  } catch (error) {
    const classification = classifyNativeMutationError(error);
    const method = input.action;
    return {
      outcome: classification.disposition === "definite-rejection" ? "failed" : "unknown",
      method,
      result: null,
      reconciliation: "inconclusive",
      verification: {
        status: "unknown",
        message: "The native request outcome could not be verified.",
        connectionGeneration: null
      },
      message: classification.disposition === "definite-rejection"
        ? redactSecretText(classification.message)
        : "The native request outcome is uncertain. AgentOS did not retry it; re-read OpenClaw state before acting again."
    };
  }
}

export function buildNativeDoctorConfirmation(
  snapshot: NativeDoctorSnapshot,
  compatibility?: { agentOsVersion: string; decision: OpenClawUpdateDecision | null; selectedVersion?: string; reviewFingerprint?: string }
): NativeDoctorConfirmation {
  return {
    challengeId: null,
    connectionId: snapshot.identity.connectionId,
    deviceId: snapshot.identity.deviceId,
    connectionGeneration: snapshot.identity.connectionGeneration,
    currentVersion: normalizeVersion(snapshot.status.runtimeVersion || snapshot.status.version || snapshot.update.currentVersion),
    effectiveChannel: snapshot.update.effectiveChannel,
    availableVersion: compatibility?.selectedVersion ?? snapshot.update.latestVersion,
    selectedVersion: compatibility?.selectedVersion,
    reviewFingerprint: compatibility?.reviewFingerprint,
    updateReadStatus: snapshot.update.readStatus,
    updateStatus: snapshot.update.status,
    updateAvailable: snapshot.update.updateAvailable,
    availabilitySource: snapshot.update.availabilitySource ?? null,
    authenticated: snapshot.identity.authenticated,
    grantedScopesKnown: snapshot.identity.grantedScopesKnown,
    updateAuthorized: snapshot.identity.updateAuthorized,
    runtimeStatus: snapshot.runtime.status,
    statusReadStatus: snapshot.status.readStatus,
    configReadStatus: snapshot.config.readStatus,
    configValid: snapshot.config.valid,
    configApplication: snapshot.config.application,
    configuredRevisionHash: snapshot.config.configuredRevisionHash,
    appliedRevisionHash: snapshot.config.appliedRevisionHash,
    recoveryStatus: snapshot.recovery.status,
    agentOsVersion: compatibility?.agentOsVersion ?? null,
    compatibilityStatus: compatibility?.decision?.status ?? null,
    compatibilityAllowed: compatibility?.decision?.allowed ?? null,
    requiresAgentOsUpdate: compatibility?.decision?.requiresAgentOsUpdate ?? null,
    minRequiredAgentOsVersion: compatibility?.decision?.minRequiredAgentOsVersion ?? null
  };
}

/** Issue a short-lived, actor-bound challenge for one native update confirmation. */
export function issueNativeUpdateConfirmation(
  confirmation: NativeDoctorConfirmation,
  actorId: string,
  now = Date.now()
): NativeDoctorConfirmation {
  pruneNativeUpdateConfirmations(now);
  while (nativeUpdateConfirmations.size >= MAX_NATIVE_UPDATE_CONFIRMATIONS) {
    const oldestChallenge = nativeUpdateConfirmations.keys().next().value;
    if (!oldestChallenge) break;
    nativeUpdateConfirmations.delete(oldestChallenge);
  }

  const challengeId = randomUUID();
  nativeUpdateConfirmations.set(challengeId, {
    actorId,
    expiresAt: now + NATIVE_UPDATE_CONFIRMATION_TTL_MS,
    confirmation: { ...confirmation, challengeId: null }
  });
  return { ...confirmation, challengeId };
}

/** Consume the challenge exactly once after the server has recomputed current facts. */
export function consumeNativeUpdateConfirmation(
  confirmation: NativeDoctorConfirmation,
  actorId: string,
  current: NativeDoctorConfirmation,
  now = Date.now()
) {
  pruneNativeUpdateConfirmations(now);
  const challengeId = confirmation.challengeId;
  if (!challengeId) return false;
  const issued = nativeUpdateConfirmations.get(challengeId);
  if (!issued || issued.actorId !== actorId) return false;

  nativeUpdateConfirmations.delete(challengeId);
  return updateConfirmationMatches(issued.confirmation, confirmation) &&
    updateConfirmationMatches(issued.confirmation, current);
}

function pruneNativeUpdateConfirmations(now: number) {
  for (const [challengeId, issued] of nativeUpdateConfirmations) {
    if (issued.expiresAt <= now) nativeUpdateConfirmations.delete(challengeId);
  }
}

export function auditResultForNativeDoctorMutation(
  outcome: NativeDoctorMutationOutcome["outcome"],
  verificationStatus?: NativeDoctorVerification["status"]
): "succeeded" | "failed" | "unknown" {
  if (outcome === "failed") return "failed";
  if (outcome === "unknown") return "unknown";
  if (verificationStatus !== undefined && verificationStatus !== "verified") return "unknown";
  return "succeeded";
}

export async function reconcileNativeDoctorMutation(
  mutation: NativeDoctorMutationOutcome,
  options: {
    before: NativeDoctorSnapshot;
    adapter?: OpenClawAdapter;
    commandOptions?: OpenClawCommandOptions;
    getCapabilityMatrix?: () => Promise<OpenClawCapabilityMatrix>;
  }
): Promise<NativeDoctorMutationOutcome> {
  if (mutation.method === "gateway.restart.request") {
    return reconcileRestartMutation(mutation, options);
  }

  if (mutation.method !== "update.run" || mutation.outcome === "failed" || mutation.outcome === "skipped") {
    return mutation;
  }

  const generation = await waitForNativeReconnect(options.adapter ?? getOpenClawAdapter(), options.before.identity.connectionGeneration);
  if (generation === null) {
    const adapter = options.adapter ?? getOpenClawAdapter();
    const terminalRun = await readNativeUpdateRunAfterAttempt(adapter, options.before, options.commandOptions);
    if (terminalRun?.status === "failed" || terminalRun?.status === "rolled-back") {
      const state = terminalRun.status === "rolled-back" ? "was rolled back" : "failed";
      return {
        ...mutation,
        outcome: "failed",
        reconciliation: "inconclusive",
        verification: unknownVerification("OpenClaw reported a terminal update failure, but AgentOS did not observe a fresh Gateway reconnect."),
        message: describeNativeUpdateRunFailure(terminalRun, state)
      };
    }
    if (terminalRun?.status === "skipped") {
      return {
        ...mutation,
        outcome: "skipped",
        reconciliation: "inconclusive",
        verification: unknownVerification("OpenClaw skipped the native update and AgentOS did not observe a fresh Gateway reconnect."),
        message: terminalRun.reason
          ? `OpenClaw skipped the native update: ${terminalRun.reason}`
          : "OpenClaw skipped the native update."
      };
    }
    if (terminalRun?.status === "succeeded") {
      return applyVerification(
        mutation,
        unknownVerification("OpenClaw reports that its update run completed, but AgentOS did not observe a fresh Gateway reconnect and cannot verify the installed runtime yet.")
      );
    }
    return applyVerification(mutation, unknownVerification("OpenClaw accepted the update, but AgentOS did not observe a fresh reconnect generation."));
  }
  const fresh = await getNativeDoctorSnapshot({ adapter: options.adapter, commandOptions: options.commandOptions, probe: true });
  const capabilityMatrix = await (options.getCapabilityMatrix ?? (() => getOpenClawCapabilityMatrix({ force: true })))().catch(() => null);
  return applyVerification(mutation, verifyFreshUpdateState(options.before, fresh, generation, capabilityMatrix));
}

async function readNativeUpdateRunAfterAttempt(
  adapter: OpenClawAdapter,
  before: NativeDoctorSnapshot,
  commandOptions?: OpenClawCommandOptions
): Promise<NativeUpdateRunProjection | null> {
  if (!adapter.getNativeUpdateStatus || !before.update.updateAvailable || !normalizeVersion(before.update.latestVersion)) {
    return null;
  }

  try {
    const payload = await adapter.getNativeUpdateStatus({ timeoutMs: NATIVE_READ_TIMEOUT_MS, ...commandOptions });
    const run = projectUpdateRun(payload.lastRun);
    if (!run) return null;

    const previousRunIds = new Set(
      [before.update.activeRun?.runId, before.update.lastRun?.runId].filter((runId): runId is string => Boolean(runId))
    );
    if (previousRunIds.has(run.runId)) return null;

    const expectedTarget = normalizeVersion(before.update.latestVersion);
    const reportedTarget = normalizeVersion(run.targetVersion);
    if (reportedTarget && reportedTarget !== expectedTarget) return null;

    return run;
  } catch {
    return null;
  }
}

function describeNativeUpdateRunFailure(run: NativeUpdateRunProjection, state: "failed" | "was rolled back") {
  const failedStep = run.steps.find((step) => step.status === "failed");
  const stage = failedStep ? ` during ${formatNativeUpdateStepName(failedStep.step)}` : "";
  const reason = run.reason ? ` OpenClaw reported ${run.reason}.` : "";
  const detail = failedStep?.detail ? ` ${failedStep.detail}` : "";
  const target = run.targetVersion ? ` for v${normalizeVersion(run.targetVersion)}` : "";
  return `OpenClaw's native update ${state}${target}${stage}.${reason}${detail} AgentOS did not observe a fresh Gateway reconnect, so runtime verification remains incomplete.`;
}

function formatNativeUpdateStepName(step: string) {
  const normalized = step.replace(/[-_.]+/g, " ").trim().toLowerCase();
  const knownSteps: Record<string, string> = {
    requested: "update request",
    staging: "package staging",
    validating: "package validation",
    repairing: "package repair",
    activating: "package activation",
    restarting: "Gateway restart",
    verifying: "runtime verification",
    finished: "update completion"
  };
  return knownSteps[normalized] ?? normalized.replace(/\b\w/g, (character) => character.toUpperCase());
}

async function reconcileRestartMutation(
  mutation: NativeDoctorMutationOutcome,
  options: { before: NativeDoctorSnapshot; adapter?: OpenClawAdapter; commandOptions?: OpenClawCommandOptions }
) {
  if (mutation.outcome === "failed" || mutation.outcome === "unknown") {
    return mutation;
  }
  const adapter = options.adapter ?? getOpenClawAdapter();
  const generation = await waitForNativeReconnect(adapter, options.before.identity.connectionGeneration, RESTART_RECONNECT_TIMEOUT_MS);
  if (generation === null) {
    return applyVerification(mutation, unknownVerification("OpenClaw accepted the restart request, but AgentOS did not observe a fresh reconnect generation."));
  }
  const fresh = await getNativeDoctorSnapshot({ adapter, commandOptions: options.commandOptions, probe: true, discoverAvailability: false });
  return applyVerification(mutation, verifyFreshRestartState(options.before, fresh, generation));
}

export function verifyFreshRestartState(
  before: NativeDoctorSnapshot,
  after: NativeDoctorSnapshot,
  generation: number | null
): NativeDoctorVerification {
  if (!hasFreshAuthenticatedGeneration(before, after, generation)) {
    return unknownVerification("The Gateway reconnected, but AgentOS could not verify the intended native Gateway identity.", generation);
  }
  if (after.runtime.status !== "healthy" || after.status.readStatus !== "available") {
    return unknownVerification("The Gateway reconnected, but fresh native health or status evidence is incomplete.", generation);
  }
  if (before.config.application === "restart-required" && (
    after.config.application !== "applied" ||
    after.config.configuredRevisionHash === null ||
    after.config.configuredRevisionHash !== after.config.appliedRevisionHash
  )) {
    return unknownVerification("The Gateway reconnected, but the saved configuration is not applied.", generation);
  }
  return verifiedVerification("OpenClaw reconnected with the intended identity and fresh healthy status.", generation);
}

export function verifyFreshUpdateState(
  before: NativeDoctorSnapshot,
  after: NativeDoctorSnapshot,
  generation: number | null = null,
  capabilityMatrix: OpenClawCapabilityMatrix | null = null
): NativeDoctorVerification {
  if (!hasFreshAuthenticatedGeneration(before, after, generation)) {
    return unknownVerification("OpenClaw returned after the update, but AgentOS could not verify the intended native Gateway identity.", generation);
  }
  return verifyUpdateStateEvidence(before.update.latestVersion, after, generation, capabilityMatrix);
}

/** Reconcile a durable native run after a page reload or a lost POST response. */
export function verifyCompletedUpdateState(after: NativeDoctorSnapshot): NativeDoctorVerification {
  const run = after.update.lastRun;
  const target = normalizeVersion(run?.targetVersion);
  const generation = after.identity.connectionGeneration;
  if (!after.identity.connectionId || generation === null || after.identity.authenticated !== true ||
      after.identity.updateAuthorized !== true || after.status.readStatus !== "available") {
    return unknownVerification("Waiting for the authenticated OpenClaw Gateway to reconnect.", generation);
  }
  if (!target || run?.status !== "succeeded" || !run.finishedAtMs || after.update.activeRun?.status === "running" ||
      run.verification?.booted !== true || run.verification.serviceRunning !== true ||
      run.verification.versionMatch !== true || normalizeVersion(run.verification.runningVersion) !== target) {
    return unknownVerification("Waiting for OpenClaw’s completed run and restart verification.", generation);
  }
  const running = normalizeVersion(after.status.runtimeVersion || after.status.version);
  if (running !== target) {
    return unknownVerification(
      running ? `OpenClaw reconnected on v${running}. The update run reported v${target}.` : "Waiting for the Gateway to report its running version.",
      generation
    );
  }
  return verifiedVerification("The authenticated OpenClaw Gateway is running the version recorded in the completed update.", generation);
}

function verifyUpdateStateEvidence(
  target: string | null,
  after: NativeDoctorSnapshot,
  generation: number | null,
  capabilityMatrix: OpenClawCapabilityMatrix | null
): NativeDoctorVerification {
  if (after.runtime.status !== "healthy" || after.status.readStatus !== "available" || after.update.readStatus !== "available") {
    return unknownVerification("OpenClaw may have applied the update, but fresh native health, status, or update evidence is incomplete.", generation);
  }
  if (after.runtime.status !== "healthy" || after.config.readStatus !== "available" || after.config.valid !== true || after.config.application !== "applied") {
    return unknownVerification("OpenClaw is reachable, but AgentOS could not verify healthy runtime and applied valid configuration after the update.", generation);
  }
  if (after.recovery.status !== "healthy" || after.update.activeRun?.status === "running") {
    return unknownVerification("OpenClaw reports an active recovery or update lifecycle after the update.", generation);
  }
  if (after.identity.authenticated !== true || after.identity.grantedScopesKnown !== true || after.identity.updateAuthorized !== true) {
    return unknownVerification("OpenClaw reconnected, but native authorization evidence is unavailable or no longer includes operator admin access.", generation);
  }
  const expectedVersion = normalizeVersion(target);
  if (!expectedVersion) {
    return unknownVerification("AgentOS could not verify the exact native target that was confirmed before the update.", generation);
  }
  const installedVersion = normalizeVersion(
    after.status.runtimeVersion || after.status.version || after.update.currentVersion
  );
  if (installedVersion !== expectedVersion) {
    return unknownVerification(
      installedVersion
        ? `OpenClaw returned a current runtime at v${installedVersion}, but the confirmed native target was v${expectedVersion}.`
        : `OpenClaw returned current status, but AgentOS could not verify that the native target v${expectedVersion} is installed.`,
      generation
    );
  }
  const lastRun = after.update.lastRun;
  if (lastRun && (
    lastRun.status !== "succeeded" ||
    (lastRun.targetVersion !== null && normalizeVersion(lastRun.targetVersion) !== expectedVersion) ||
    lastRun.repair.some((attempt) => attempt.status === "running" || attempt.status === "in_progress")
  )) {
    return unknownVerification("OpenClaw's native update ledger does not show a successful terminal run for the confirmed target.", generation);
  }
  if (after.update.status !== "current" && !(after.update.status === "available" && lastRun?.status === "succeeded" && normalizeVersion(lastRun.targetVersion) === expectedVersion)) {
    return unknownVerification("OpenClaw returned fresh state, but the confirmed update has not reached a native terminal/current state.", generation);
  }
  if (!capabilityMatrix || !hasPostUpdateCapabilities(capabilityMatrix)) {
    return unknownVerification("OpenClaw returned healthy runtime state, but required Gateway capabilities, protocol, or authorization could not be verified.", generation);
  }
  return verifiedVerification("OpenClaw returned fresh healthy status and confirmed the update state.", generation);
}

function hasPostUpdateCapabilities(matrix: OpenClawCapabilityMatrix) {
  const methodContract = matrix.compatibility?.methodContract;
  const methods = new Set(matrix.supportedMethods);
  return matrix.compatibility?.protocol.status === "compatible" &&
    matrix.updates === "supported" &&
    methodContract !== undefined &&
    (methodContract.status === "advertised" || methodContract.status === "verified") &&
    (methodContract.missingRequiredMethods?.length ?? 0) === 0 &&
    OPENCLAW_GATEWAY_BASELINE_REQUIRED_METHODS.every((method) => methods.has(method)) &&
    Array.isArray(matrix.authScopes) &&
    openClawScopesAllow(matrix.authScopes, ["operator.admin"]);
}

function applyVerification(mutation: NativeDoctorMutationOutcome, verification: NativeDoctorVerification): NativeDoctorMutationOutcome {
  return {
    ...mutation,
    outcome: verification.status === "verified" && mutation.outcome === "unknown" ? "succeeded" : mutation.outcome,
    reconciliation: verification.status === "verified" ? "confirmed" : "inconclusive",
    verification,
    message: verification.status === "verified" ? verification.message : verification.message
  };
}

function verifiedVerification(message: string, connectionGeneration: number | null): NativeDoctorVerification {
  return { status: "verified", message, connectionGeneration };
}

function unknownVerification(message: string, connectionGeneration: number | null = null): NativeDoctorVerification {
  return { status: "unknown", message, connectionGeneration };
}

function hasFreshAuthenticatedGeneration(before: NativeDoctorSnapshot, after: NativeDoctorSnapshot, generation: number | null) {
  return generation !== null && before.identity.connectionGeneration !== null && generation > before.identity.connectionGeneration
    && before.identity.deviceId !== null
    && after.identity.deviceId !== null
    && before.identity.deviceId === after.identity.deviceId
    && after.identity.authenticated === true;
}

async function waitForNativeReconnect(adapter: OpenClawAdapter, beforeGeneration: number | null, timeoutMs = 15_000): Promise<number | null> {
  if (beforeGeneration === null || !adapter.subscribeNativeRuntimeEvents || adapter.getNativeConnectionGeneration === undefined) {
    return null;
  }
  const alreadyReconnected = readConnectionGeneration(adapter);
  if (alreadyReconnected !== null && alreadyReconnected > beforeGeneration) {
    return alreadyReconnected;
  }

  let subscription: { close: () => void; reconnectManagedByClient?: boolean } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;
  const subscribeNativeRuntimeEvents = adapter.subscribeNativeRuntimeEvents.bind(adapter);
  return await new Promise<number | null>((resolve) => {
    const finish = (generation: number | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      subscription?.close();
      resolve(generation);
    };
    timer = setTimeout(() => finish(null), timeoutMs);
    void subscribeNativeRuntimeEvents(
      { includeSessions: false, includeTasks: false, includeArtifacts: false, includeApprovals: false },
      {
        onEvent: () => {},
        onReconnected: ({ generation }) => {
          if (generation > beforeGeneration) finish(generation);
        }
      },
      { timeoutMs }
    ).then((nextSubscription) => {
      if (settled) {
        nextSubscription.close();
        return;
      }
      subscription = nextSubscription;
      if (nextSubscription.reconnectManagedByClient !== true) {
        finish(null);
      }
    }).catch(() => finish(null));
  });
}

/** Consent is specific to the authenticated connection and its advertised update. */
export function updateConfirmationMatches(expected: NativeDoctorConfirmation, actual: NativeDoctorConfirmation) {
  return expected.connectionId !== null &&
    expected.connectionId === actual.connectionId &&
    expected.connectionGeneration !== null &&
    expected.connectionGeneration === actual.connectionGeneration &&
    expected.deviceId === actual.deviceId &&
    expected.authenticated === true && actual.authenticated === true &&
    expected.updateAuthorized && actual.updateAuthorized &&
    expected.currentVersion === actual.currentVersion &&
    expected.effectiveChannel === actual.effectiveChannel &&
    expected.availableVersion === actual.availableVersion &&
    expected.updateReadStatus === actual.updateReadStatus &&
    expected.updateStatus === actual.updateStatus &&
    expected.updateAvailable === actual.updateAvailable &&
    expected.availabilitySource === actual.availabilitySource &&
    expected.selectedVersion === actual.selectedVersion &&
    expected.reviewFingerprint === actual.reviewFingerprint;
}

export function confirmationMatches(
  expected: NativeDoctorConfirmation,
  actual: NativeDoctorConfirmation
) {
  return expected.connectionId !== null && actual.connectionId !== null &&
    expected.connectionId === actual.connectionId &&
    expected.deviceId === actual.deviceId &&
    expected.connectionGeneration === actual.connectionGeneration &&
    expected.currentVersion === actual.currentVersion &&
    expected.effectiveChannel === actual.effectiveChannel &&
    expected.availableVersion === actual.availableVersion &&
    expected.selectedVersion === actual.selectedVersion &&
    expected.reviewFingerprint === actual.reviewFingerprint &&
    expected.updateReadStatus === actual.updateReadStatus &&
    expected.updateStatus === actual.updateStatus &&
    expected.updateAvailable === actual.updateAvailable &&
    expected.availabilitySource === actual.availabilitySource &&
    expected.authenticated === actual.authenticated &&
    expected.grantedScopesKnown === actual.grantedScopesKnown &&
    expected.updateAuthorized === actual.updateAuthorized &&
    expected.runtimeStatus === actual.runtimeStatus &&
    expected.statusReadStatus === actual.statusReadStatus &&
    expected.configReadStatus === actual.configReadStatus &&
    expected.configValid === actual.configValid &&
    expected.configApplication === actual.configApplication &&
    expected.configuredRevisionHash === actual.configuredRevisionHash &&
    expected.appliedRevisionHash === actual.appliedRevisionHash &&
    expected.recoveryStatus === actual.recoveryStatus &&
    expected.agentOsVersion === actual.agentOsVersion &&
    expected.compatibilityStatus === actual.compatibilityStatus &&
    expected.compatibilityAllowed === actual.compatibilityAllowed &&
    expected.requiresAgentOsUpdate === actual.requiresAgentOsUpdate &&
    expected.minRequiredAgentOsVersion === actual.minRequiredAgentOsVersion;
}

export function projectUpdateRun(value: unknown): NativeUpdateRunProjection | null {
  if (!isRecord(value)) return null;
  const runId = readNonEmptyString(value.runId);
  const createdAtMs = readNonNegativeInteger(value.createdAtMs);
  const updatedAtMs = readNonNegativeInteger(value.updatedAtMs);
  const trigger = readUpdateRunTrigger(value.trigger);
  const phase = readUpdateRunPhase(value.phase);
  const status = readUpdateRunStatus(value.status);
  if (!runId || createdAtMs === null || updatedAtMs === null || !trigger || !phase || !status) return null;

  const target = isRecord(value.target) ? value.target : null;
  const before = isRecord(value.before) ? value.before : null;
  const after = isRecord(value.after) ? value.after : null;
  const verification = isRecord(value.verification) ? projectUpdateRunVerification(value.verification) : null;
  const steps = Array.isArray(value.steps) ? value.steps.slice(0, 128).flatMap((step) => projectUpdateRunStep(step)) : [];
  const repair = Array.isArray(value.repair) ? value.repair.slice(0, 16).flatMap((attempt) => projectUpdateRepairAttempt(attempt)) : [];

  return {
    runId,
    createdAtMs,
    updatedAtMs,
    trigger,
    phase,
    status,
    reason: redactOptionalText(value.reason),
    targetVersion: readNonEmptyString(target?.version) || readNonEmptyString(target?.tag),
    beforeVersion: readNonEmptyString(before?.version),
    afterVersion: readNonEmptyString(after?.version),
    steps,
    verification,
    repair,
    confirmedAtMs: readNullableNonNegativeInteger(value.confirmedAtMs),
    finishedAtMs: readNullableNonNegativeInteger(value.finishedAtMs),
    downtimeMs: readNullableNonNegativeInteger(value.downtimeMs)
  };
}

type NativeReadResult<T> = {
  status: NativeReadStatus;
  value: T | null;
  reason?: string;
};

async function readNative<T>(read: () => Promise<T | null | undefined> | undefined): Promise<NativeReadResult<T>> {
  if (!read) {
    return { status: "unavailable", value: null };
  }
  try {
    const value = await read();
    return value === null || value === undefined
      ? { status: "unknown", value: null }
      : { status: "available", value };
  } catch (error) {
    const normalized = normalizeClientError(error);
    return {
      status: normalized.kind === "unsupported"
        ? "unavailable"
        : normalized.kind === "auth" || normalized.kind === "scope-limited"
          ? "forbidden"
          : "unknown",
      value: null,
      reason: redactSecretText(normalized.message)
    };
  }
}

function requireNativeMethod<T extends (...args: never[]) => unknown>(method: T | undefined, name: string) {
  if (!method) {
    throw new Error(`OpenClaw native ${name} is unavailable.`);
  }
  return method;
}

function readConnectionGeneration(adapter: OpenClawAdapter): number | null {
  const generation = adapter.getNativeConnectionGeneration?.();
  return typeof generation === "number" && Number.isSafeInteger(generation) && generation >= 0
    ? generation
    : null;
}

// Stable package status is cached by Gateway 10.6; refreshCheckout only refreshes
// dev/immutable installs. Fresh CLI discovery can inform the native channel update
// only for the proven same local runtime and matching channel, outside campaigns.
// This only admits a read-only registry observation. It grants no mutation
// authority: update.run still requires authenticated native admin authorization.
export function isSameLocalUpdateDiscovery(
  gateway: OpenClawRuntimeIdentity | null | undefined,
  cli: OpenClawRuntimeIdentity | null | undefined
) {
  if (!gateway || !cli || gateway.deploymentMode !== "local" || cli.deploymentMode !== "local") return false;
  try {
    const url = new URL(gateway.gatewayUrl);
    if (!["ws:", "wss:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return false;
    return url.href === new URL(cli.gatewayUrl).href && gateway.profile === cli.profile &&
      path.resolve(gateway.stateDir) === path.resolve(cli.stateDir) &&
      path.resolve(gateway.configPath) === path.resolve(cli.configPath);
  } catch {
    return false;
  }
}

export function isFreshChannelUpdateTarget(input: {
  discovery: { version: string; source: string; channel?: string | null; installKind?: string | null } | null;
  effectiveChannel: string | null;
  localityProven: boolean;
  hasCampaign: boolean;
  hasActiveRun: boolean;
}) {
  return Boolean(input.localityProven && !input.hasCampaign && !input.hasActiveRun &&
    (input.discovery?.source === "openclaw-cli-fallback" || input.discovery?.source === "native-gateway") && input.discovery.installKind === "package" &&
    input.discovery.channel === input.effectiveChannel &&
    (input.effectiveChannel === "stable" || input.effectiveChannel === "extended-stable"));
}

async function discoverOpenClawUpdateTarget(
  adapter: OpenClawAdapter,
  commandOptions: OpenClawCommandOptions
) {
  if (!adapter.getUpdateStatus) {
    return null;
  }

  const client = adapter.getConnectionIdentity?.()?.client;
  const beforeFallbackCount = readUpdateStatusFallbackCount(client?.getDiagnostics?.());

  try {
    const payload = await adapter.getUpdateStatus(commandOptions);
    const afterFallbackCount = readUpdateStatusFallbackCount(client?.getDiagnostics?.());
    const version = readUpdateStatusTargetVersion(payload);
    if (!version) {
      return null;
    }

    return {
      version,
      channel: isRecord(payload.channel) ? readNonEmptyString(payload.channel.value) : null,
      installKind: isRecord(payload.update) ? readNonEmptyString(payload.update.installKind) : null,
      source: afterFallbackCount > beforeFallbackCount || !client?.getDiagnostics
        ? "openclaw-cli-fallback" as const
        : "native-gateway" as const
    };
  } catch {
    return null;
  }
}

function readUpdateStatusFallbackCount(diagnostics: ReturnType<NonNullable<OpenClawGatewayClient["getDiagnostics"]>> | undefined) {
  const count = diagnostics?.fallbackCounts?.["update.status"];
  return typeof count === "number" && Number.isFinite(count) ? count : 0;
}

function readUpdateStatusTargetVersion(payload: Record<string, unknown>) {
  const records: Record<string, unknown>[] = [];
  const add = (value: unknown) => {
    if (isRecord(value) && !records.includes(value)) records.push(value);
  };

  add(payload);
  add(payload.result);
  add(payload.data);
  add(payload.update);
  add(payload.availability);
  add(payload.registry);
  add(isRecord(payload.update) ? payload.update.registry : null);
  add(isRecord(payload.result) ? payload.result.update : null);
  add(isRecord(payload.result) && isRecord(payload.result.update) ? payload.result.update.registry : null);

  for (const record of records) {
    for (const key of ["latestVersion", "targetVersion", "availableVersion"]) {
      const version = readNonEmptyString(record[key]);
      if (version) return normalizeVersion(version);
    }
  }

  return null;
}

function buildMutationOutcome(
  method: string,
  result: Record<string, unknown>,
  outcome: NativeDoctorMutationOutcome["outcome"],
  message: string
): NativeDoctorMutationOutcome {
  return {
    outcome,
    method,
    result: projectMutationResult(method, result),
    reconciliation: "not-required",
    verification: notRequiredVerification(),
    message
  };
}

export function normalizeNativeUpdateRunOutcome(result: Record<string, unknown>): NativeDoctorMutationOutcome {
  const run = projectUpdateRun(result);
  if (run) {
    const nativeReport = { runId: run.runId, result: { status: run.status, reason: run.reason } };
    if (run.status === "succeeded") {
      return buildMutationOutcome("update.run", nativeReport, "succeeded", "OpenClaw reported that the native update completed.");
    }
    if (run.status === "running" || run.status === "rolled-back") {
      return buildMutationOutcome("update.run", nativeReport, "accepted", "OpenClaw reported an update run. AgentOS is verifying the Gateway.");
    }
    if (run.status === "skipped") {
      return buildMutationOutcome("update.run", nativeReport, "skipped",
        run.reason ? `OpenClaw skipped the update: ${run.reason}` : "OpenClaw skipped the update.");
    }
    return buildMutationOutcome("update.run", nativeReport, "failed", describeNativeUpdateRunFailure(run, "failed"));
  }

  const nativeResult = isRecord(result.result) ? result.result : null;
  const nativeStatus = readNonEmptyString(nativeResult?.status);
  const handoffStatus = readNonEmptyString(isRecord(result.handoff) ? result.handoff.status : null);
  const nativeReason = readNonEmptyString(nativeResult?.reason);

  if (nativeStatus === "ok") {
    const restart = isRecord(result.restart) ? result.restart : null;
    return buildMutationOutcome(
      "update.run",
      result,
      restart || handoffStatus === "started" ? "accepted" : "succeeded",
      restart || handoffStatus === "started"
        ? "OpenClaw applied the update and accepted the native restart or handoff."
        : "OpenClaw reported that the native update completed."
    );
  }

  if (nativeStatus === "skipped") {
    const handoffOutcome = handoffStatus === "started" ? "deferred" : "skipped";
    return buildMutationOutcome(
      "update.run",
      result,
      handoffOutcome,
      handoffOutcome === "deferred"
        ? "OpenClaw handed the update to its managed-service supervisor; completion is not yet verified."
        : nativeReason
          ? `OpenClaw skipped the native update: ${redactSecretText(nativeReason)}`
          : "OpenClaw skipped the native update."
    );
  }

  if (nativeStatus === "error") {
    return buildMutationOutcome(
      "update.run",
      result,
      "failed",
      nativeReason
        ? `OpenClaw rejected the native update: ${redactSecretText(nativeReason)}`
        : "OpenClaw reported a native update error."
    );
  }

  return buildMutationOutcome(
    "update.run",
    result,
    "unknown",
    "OpenClaw returned an update response whose native result status could not be determined."
  );
}

function notRequiredVerification(): NativeDoctorVerification {
  return {
    status: "not-required",
    message: "No post-operation reconnect verification was required.",
    connectionGeneration: null
  };
}

function readRestartOutcome(result: Record<string, unknown>): NativeDoctorMutationOutcome["outcome"] {
  const status = readNonEmptyString(result.status);
  return status === "deferred" ? "deferred" : "accepted";
}

function readSuspendOutcome(result: Record<string, unknown>): NativeDoctorMutationOutcome["outcome"] {
  const status = readNonEmptyString(result.status);
  return status === "busy" || status === "draining" ? "deferred" : "accepted";
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readNonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readNullableNonNegativeInteger(value: unknown): number | null {
  return value === null || value === undefined ? null : readNonNegativeInteger(value);
}

function redactOptionalText(value: unknown) {
  const text = readNonEmptyString(value);
  return text ? redactSecretText(text).slice(0, 512) : null;
}

function readUpdateRunTrigger(value: unknown): OpenClawUpdateRunRecord["trigger"] | null {
  return value === "chat" || value === "control-ui" || value === "cli" || value === "campaign" || value === "mac-app" || value === "api" ? value : null;
}

function readUpdateRunPhase(value: unknown): OpenClawUpdateRunRecord["phase"] | null {
  return value === "requested" || value === "staging" || value === "validating" || value === "repairing" || value === "activating" || value === "restarting" || value === "verifying" || value === "finished" ? value : null;
}

function readUpdateRunStatus(value: unknown): OpenClawUpdateRunRecord["status"] | null {
  return value === "running" || value === "succeeded" || value === "failed" || value === "rolled-back" || value === "skipped" ? value : null;
}

function projectUpdateRunStep(value: unknown) {
  if (!isRecord(value)) return [];
  const step = readNonEmptyString(value.step);
  const status = readNonEmptyString(value.status);
  if (!step || !status) return [];
  return [{
    step: step.slice(0, 128),
    status: status.slice(0, 64),
    ...(readNonNegativeInteger(value.startedAtMs) === null ? {} : { startedAtMs: readNonNegativeInteger(value.startedAtMs)! }),
    ...(readNonNegativeInteger(value.endedAtMs) === null ? {} : { endedAtMs: readNonNegativeInteger(value.endedAtMs)! }),
    ...(redactOptionalText(value.detail) ? { detail: redactOptionalText(value.detail)! } : {})
  }];
}

function projectUpdateRunVerification(value: Record<string, unknown>) {
  return {
    ...(typeof value.booted === "boolean" ? { booted: value.booted } : {}),
    ...(value.runningVersion === null || typeof value.runningVersion === "string" ? { runningVersion: value.runningVersion as string | null } : {}),
    ...(typeof value.serviceRunning === "boolean" ? { serviceRunning: value.serviceRunning } : {}),
    ...(typeof value.versionMatch === "boolean" ? { versionMatch: value.versionMatch } : {}),
    ...(typeof value.channelsReady === "boolean" ? { channelsReady: value.channelsReady } : {}),
    ...(typeof value.inferenceProbe === "string" ? { inferenceProbe: value.inferenceProbe.slice(0, 32) } : {}),
    ...(typeof value.noticeDelivered === "boolean" ? { noticeDelivered: value.noticeDelivered } : {}),
    ...(value.doctorHint === null || typeof value.doctorHint === "string" ? { doctorHint: redactOptionalText(value.doctorHint) } : {})
  };
}

function projectUpdateRepairAttempt(value: unknown) {
  if (!isRecord(value)) return [];
  const attempt = readNonNegativeInteger(value.attempt);
  const status = readNonEmptyString(value.status);
  if (attempt === null || !status) return [];
  return [{
    attempt,
    status: status.slice(0, 32),
    ...(readNonNegativeInteger(value.startedAtMs) === null ? {} : { startedAtMs: readNonNegativeInteger(value.startedAtMs)! }),
    ...(readNonNegativeInteger(value.endedAtMs) === null ? {} : { endedAtMs: readNonNegativeInteger(value.endedAtMs)! }),
    ...(redactOptionalText(value.summary) ? { summary: redactOptionalText(value.summary)! } : {}),
    ...(redactOptionalText(value.reason) ? { reason: redactOptionalText(value.reason)! } : {})
  }];
}

function normalizeVersion(value: string | null | undefined) {
  const normalized = value?.trim().replace(/^v/i, "");
  return normalized || null;
}

function projectStability(value: Record<string, unknown>) {
  const safe: Record<string, unknown> = {};
  for (const key of ["status", "healthy", "ok", "checksRun", "checksSkipped", "warningCount", "errorCount"]) {
    const item = value[key];
    if (typeof item === "string" || typeof item === "boolean" || typeof item === "number") {
      safe[key] = item;
    }
  }
  return safe;
}

function projectMutationResult(method: string, value: Record<string, unknown>) {
  const safe: Record<string, unknown> = {};
  const keys = method === "update.run"
    ? ["runId", "ok", "status", "reason", "durationMs", "result", "restart", "handoff"]
    : method === "gateway.suspend.prepare" || method === "gateway.suspend.status"
      ? ["status", "suspensionId", "retryAfterMs", "expiresAtMs", "blockers"]
      : ["ok", "status", "resumed", "reason"];
  for (const key of keys) {
    const item = value[key];
    if (typeof item === "string" || typeof item === "boolean" || typeof item === "number") {
      safe[key] = item;
    } else if ((key === "restart" || key === "handoff") && isRecord(item)) {
      const nested: Record<string, unknown> = {};
      for (const nestedKey of ["status", "reconnected", "verified", "delayMs", "coalesced"]) {
        const nestedValue = item[nestedKey];
        if (typeof nestedValue === "string" || typeof nestedValue === "boolean" || typeof nestedValue === "number") {
          nested[nestedKey] = nestedValue;
        }
      }
      if (Object.keys(nested).length > 0) safe[key] = nested;
    } else if (key === "result" && isRecord(item)) {
      const nested: Record<string, unknown> = {};
      for (const nestedKey of ["status", "reason", "mode", "durationMs"]) {
        const nestedValue = item[nestedKey];
        if (typeof nestedValue === "string" || typeof nestedValue === "number") {
          nested[nestedKey] = nestedValue;
        }
      }
      for (const nestedKey of ["before", "after"]) {
        const versioned = item[nestedKey];
        if (!isRecord(versioned)) continue;
        const versionedSafe: Record<string, unknown> = {};
        for (const versionKey of ["sha", "version", "buildId", "upstreamRef"]) {
          const versionValue = versioned[versionKey];
          if (typeof versionValue === "string") versionedSafe[versionKey] = versionValue;
        }
        if (Object.keys(versionedSafe).length > 0) nested[nestedKey] = versionedSafe;
      }
      if (Object.keys(nested).length > 0) safe[key] = nested;
    } else if (key === "blockers" && Array.isArray(item)) {
      safe[key] = item.filter((entry): entry is string => typeof entry === "string").slice(0, 8).map(redactSecretText);
    }
  }
  return safe;
}

function projectUpdateSchedule(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const safe: Record<string, unknown> = {};
  const channel = readNonEmptyString(value.channel);
  if (channel) safe.channel = channel;
  if (typeof value.autoEnabled === "boolean") safe.autoEnabled = value.autoEnabled;
  const target = projectScheduleTarget(value.target);
  if (target) safe.target = target;
  const campaign = projectScheduleCampaign(value.campaign);
  if (campaign) safe.campaign = campaign;
  const install = isRecord(value.install) ? projectScheduleInstall(value.install) : null;
  if (install) safe.install = install;
  return Object.keys(safe).length > 0 ? safe : null;
}

function projectScheduleTarget(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const safe: Record<string, unknown> = {};
  const kind = readNonEmptyString(value.kind);
  if (kind) safe.kind = kind;
  for (const key of ["version", "upstreamRef", "upstreamSha"]) {
    const item = readNonEmptyString(value[key]);
    if (item) safe[key] = item;
  }
  if (typeof value.commitsBehind === "number" && Number.isSafeInteger(value.commitsBehind) && value.commitsBehind >= 0) {
    safe.commitsBehind = value.commitsBehind;
  }
  return Object.keys(safe).length > 0 ? safe : null;
}

function projectScheduleCampaign(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const safe: Record<string, unknown> = {};
  const id = readNonEmptyString(value.id);
  const state = readNonEmptyString(value.state);
  if (id) safe.id = id;
  if (state) safe.state = state;
  for (const key of ["announcedAtMs", "applyAtMs", "holdUntilMs", "forceAtMs", "updatedAtMs"]) {
    const item = value[key];
    if (typeof item === "number" && Number.isSafeInteger(item) && item >= 0) safe[key] = item;
  }
  return Object.keys(safe).length > 0 ? safe : null;
}

function projectScheduleInstall(value: Record<string, unknown>): Record<string, unknown> | null {
  const safe: Record<string, unknown> = {};
  const kind = readNonEmptyString(value.kind);
  if (kind) safe.kind = kind;
  const git = value.git;
  if (isRecord(git)) {
    const gitSafe: Record<string, unknown> = {};
    const status = readNonEmptyString(git.status);
    const reason = readNonEmptyString(git.reason);
    const currentSha = readNonEmptyString(git.currentSha);
    if (status) gitSafe.status = status;
    if (reason) gitSafe.reason = reason;
    if (currentSha) gitSafe.currentSha = currentSha;
    for (const key of ["commitsBehind", "commitsAhead"]) {
      const item = git[key];
      if (typeof item === "number" && Number.isSafeInteger(item) && item >= 0) gitSafe[key] = item;
    }
    if (Object.keys(gitSafe).length > 0) safe.git = gitSafe;
  }
  return Object.keys(safe).length > 0 ? safe : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
