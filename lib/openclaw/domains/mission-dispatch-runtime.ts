import { createHash } from "node:crypto";

import { matchesMissionRuntime } from "@/lib/openclaw/runtime-matching";
import { compactMissionText, stripMissionRouting } from "@/lib/openclaw/presenters";
import {
  extractMissionDispatchModelId,
  extractMissionDispatchSessionId,
  extractMissionDispatchTokenUsage,
  pendingMissionAdmission,
  projectedMissionAdmission,
  resolveMissionDispatchBootstrapStage,
  resolveMissionDispatchCompletionDetail,
  resolveMissionDispatchIntegrityWarning,
  missionDispatchReceipt,
  resolveMissionDispatchOutputFile,
  resolveMissionDispatchRuntimeStatus,
  resolveMissionDispatchSubtitle,
  resolveMissionDispatchCurrentExecution
} from "@/lib/openclaw/domains/mission-dispatch-model";
import type { SessionsPayload } from "@/lib/openclaw/domains/session-catalog";
import type { MissionDispatchRecordLike } from "@/lib/openclaw/domains/mission-dispatch-model";
import type { RuntimeRecord } from "@/lib/openclaw/types";

export type MissionDispatchRuntimeLifecycleHelpers = {
  buildObservedRuntime: (record: MissionDispatchRecordLike) => Promise<RuntimeRecord | null>;
  persistObservation: (record: MissionDispatchRecordLike, runtime: RuntimeRecord) => Promise<void>;
  reconcileRuntimeState: (
    record: MissionDispatchRecordLike,
    runtime: RuntimeRecord
  ) => Promise<MissionDispatchRecordLike | null | void>;
};

export function annotateMissionDispatchSessions(
  sessions: SessionsPayload["sessions"],
  records: MissionDispatchRecordLike[]
): SessionsPayload["sessions"] {
  if (sessions.length === 0 || records.length === 0) {
    return sessions;
  }

  const recordByAgentSession = new Map<string, MissionDispatchRecordLike>();

  for (const record of records) {
    const sessionId = extractMissionDispatchSessionId(record);

    if (!record.agentId || !sessionId) {
      continue;
    }

    recordByAgentSession.set(createAgentSessionKey(record.agentId, sessionId), record);
  }

  if (recordByAgentSession.size === 0) {
    return sessions;
  }

  return sessions.map((session) => {
    const record =
      session.agentId && session.sessionId
        ? recordByAgentSession.get(createAgentSessionKey(session.agentId, session.sessionId))
        : null;

    if (!record) {
      return session;
    }

    return {
      ...session,
      kind: "task",
      origin: "mission-dispatch",
      dispatchId: record.id,
      mission: record.mission,
      routedMission: record.routedMission,
      dispatchSubmittedAt: record.submittedAt
    };
  });
}

export function annotateMissionDispatchMetadata(
  runtimes: RuntimeRecord[],
  records: MissionDispatchRecordLike[]
) {
  if (runtimes.length === 0 || records.length === 0) {
    return runtimes;
  }

  const annotated = [...runtimes];
  const runtimeIndexById = new Map(annotated.map((runtime, index) => [runtime.id, index]));

  for (const record of records) {
    const observedRuntimeId = record.observation.runtimeId?.trim();
    const observedRuntime =
      observedRuntimeId && runtimeIndexById.has(observedRuntimeId)
        ? annotated[runtimeIndexById.get(observedRuntimeId)!]
        : null;
    const matchedRuntime = !pendingMissionAdmission(record) && observedRuntime
      ? observedRuntime : matchMissionDispatchToRuntime(record, annotated);

    const runtimesToAnnotate = resolveMissionDispatchAnnotationRuntimes(record, annotated, matchedRuntime);

    if (runtimesToAnnotate.length === 0) {
      continue;
    }

    for (const runtime of runtimesToAnnotate) {
      const runtimeIndex = runtimeIndexById.get(runtime.id);

      if (typeof runtimeIndex !== "number") {
        continue;
      }

      annotated[runtimeIndex] = annotateRuntimeWithMissionDispatch(annotated[runtimeIndex], record);
    }
  }

  return annotated;
}

// Limit remote history checks across concurrent snapshots. Never cache an outcome or credentials.
const historyProbeAt = new Map<string, number>();
let lastHistoryProbeId: string | undefined;

export async function buildMissionDispatchRuntimes(
  currentRuntimes: RuntimeRecord[],
  records: MissionDispatchRecordLike[],
  helpers: MissionDispatchRuntimeLifecycleHelpers
) {
  const syntheticRuntimes: RuntimeRecord[] = [];
  const nowMs = Date.now();
  // Rotate even when the interval between snapshots exceeds the per-record cooldown.
  const cursor = records.findIndex(record => record.id === lastHistoryProbeId);
  let candidate = -1;
  for (const [id, at] of historyProbeAt) {
    if (nowMs - at >= 30_000) historyProbeAt.delete(id);
  }

  for (const record of records) {
    const matchedRuntime = matchMissionDispatchToRuntime(record, currentRuntimes);

    if (matchedRuntime) {
      const hydratedRuntime = hydrateMissionDispatchRuntimeFromRelatedSession(matchedRuntime, currentRuntimes);
      await helpers.persistObservation(record, hydratedRuntime);
      const reconciledRecord = (await helpers.reconcileRuntimeState(record, hydratedRuntime)) ?? record;
      syntheticRuntimes.push(annotateRuntimeWithMissionDispatch(hydratedRuntime, reconciledRecord));
      continue;
    }

    const observedRuntime = await helpers.buildObservedRuntime(record);
    const index = syntheticRuntimes.length;
    if (!observedRuntime && (candidate === -1 || (candidate <= cursor && index > cursor)) &&
        pendingMissionAdmission(record) && projectedMissionAdmission(record, nowMs) === "unknown" &&
        record.sessionId && record.sessionKey && !historyProbeAt.has(record.id)) {
      candidate = index;
    }

    if (observedRuntime) {
      const reconciledRecord = (await helpers.reconcileRuntimeState(record, observedRuntime)) ?? record;

      syntheticRuntimes.push(
        buildMissionDispatchTranscriptRuntime(
          reconciledRecord,
          observedRuntime.sessionId ?? extractMissionDispatchSessionId(reconciledRecord) ?? undefined
        )
      );
      continue;
    }

    syntheticRuntimes.push(createMissionDispatchRuntime(record, nowMs));
  }

  const selected = records[candidate];
  if (selected?.sessionId && !historyProbeAt.has(selected.id)) {
    // Reserve before awaiting I/O. Concurrent snapshots must not duplicate a slow read.
    historyProbeAt.set(selected.id, Infinity);
    lastHistoryProbeId = selected.id;
    try {
      const recovered = await helpers.reconcileRuntimeState(selected,
        buildMissionDispatchTranscriptRuntime(selected, selected.sessionId));
      syntheticRuntimes[candidate] = createMissionDispatchRuntime(recovered ?? selected, nowMs);
    } finally {
      historyProbeAt.set(selected.id, Date.now());
    }
  }
  return syntheticRuntimes.sort(sortRuntimesByUpdatedAtDesc);
}

export function matchMissionDispatchToRuntime(
  record: MissionDispatchRecordLike,
  runtimes: RuntimeRecord[]
) {
  const submittedAt = Date.parse(record.submittedAt);
  const nowMs = Date.now();
  const effectiveStatus = resolveMissionDispatchRuntimeStatus(record, nowMs);
  const sessionId = extractMissionDispatchSessionId(record);
  const observedRuntimeId = record.observation.runtimeId?.trim() || null;

  if (shouldPreferSyntheticMissionDispatchRuntime(observedRuntimeId, runtimes, record.status)) {
    if (!runtimes.some((runtime) => matchesAcceptedContinuationRuntime(runtime, record))) {
      return null;
    }
  }

  return runtimes
    .map((runtime) => ({
      runtime,
      score: scoreMissionDispatchRuntimeMatch(runtime, record, {
        submittedAt,
        sessionId,
        observedRuntimeId,
        effectiveStatus
      })
    }))
    .filter((entry): entry is { runtime: RuntimeRecord; score: number } => typeof entry.score === "number")
    .sort((left, right) => right.score - left.score || sortRuntimesByUpdatedAtDesc(left.runtime, right.runtime))[0]
    ?.runtime;
}

export function shouldPreferSyntheticMissionDispatchRuntime(
  observedRuntimeId: string | null,
  runtimes: RuntimeRecord[],
  status: string
) {
  if (!isMissionDispatchTerminalStatus(status) || !observedRuntimeId) {
    return false;
  }

  return !runtimes.some((runtime) => runtime.id === observedRuntimeId);
}

// Session membership, a similar prompt or an AgentOS observation alone cannot prove admission.
export function confirmsPendingMissionRun(record: MissionDispatchRecordLike, runtime: RuntimeRecord) {
  const runId = runtime.runId?.trim();
  const dispatchId = readRuntimeMetadataString(runtime, "dispatchId");
  const submittedAt = Date.parse(record.submittedAt);
  return Boolean(runId && runtime.agentId === record.agentId && !isSyntheticDispatchRuntime(runtime) &&
    !runtime.metadata.recoveredFromObservation && (!dispatchId || dispatchId === record.id) &&
    (runId === record.id || runId === record.result?.runId || dispatchId === record.id) &&
    (!record.sessionId || !runtime.sessionId || runtime.sessionId === record.sessionId || runtime.sessionId === record.sessionKey) &&
    (runtime.updatedAt ?? 0) >= submittedAt - 1500);
}

export function scoreMissionDispatchRuntimeMatch(
  runtime: RuntimeRecord,
  record: MissionDispatchRecordLike,
  options: {
    submittedAt: number;
    sessionId: string | null;
    observedRuntimeId: string | null;
    effectiveStatus: RuntimeRecord["status"];
  }
) {
  if (isSyntheticDispatchRuntime(runtime) || runtime.agentId !== record.agentId) {
    return null;
  }

  const runtimeDispatchId =
    typeof runtime.metadata.dispatchId === "string" ? runtime.metadata.dispatchId.trim() : "";
  const runtimeRunId = typeof runtime.runId === "string" ? runtime.runId.trim() : "";
  const currentExecution = resolveMissionDispatchCurrentExecution(record);

  if (pendingMissionAdmission(record)) {
    return confirmsPendingMissionRun(record, runtime) ? (isTerminalRuntimeStatus(runtime.status) ? 11000 : 9000) : null;
  }

  if (runtimeDispatchId && runtimeDispatchId !== record.id) {
    return null;
  }

  if (runtimeRunId && currentExecution.runId && runtimeRunId !== currentExecution.runId) {
    return null;
  }

  if (runtimeRunId && currentExecution.kind === "continuation" && !currentExecution.runId) {
    return null;
  }

  if ((runtime.updatedAt ?? 0) < (Number.isNaN(options.submittedAt) ? 0 : options.submittedAt - 1500)) {
    return null;
  }

  if (matchesAcceptedContinuationRuntime(runtime, record)) {
    return 12_000;
  }

  if (runtimeRunId && currentExecution.runId && runtimeRunId === currentExecution.runId) {
    const sessionKeyPenalty = isGatewayRequestedSessionKey(runtime.sessionId, record.agentId) ? 120 : 0;
    return (isTerminalRuntimeStatus(runtime.status) ? 11_000 : 9_000) - sessionKeyPenalty;
  }

  if (runtimeRunId === record.id && !currentExecution.runId && currentExecution.kind === "initial") {
    const sessionKeyPenalty = isGatewayRequestedSessionKey(runtime.sessionId, record.agentId) ? 120 : 0;
    return (isTerminalRuntimeStatus(runtime.status) ? 11_000 : 9_000) - sessionKeyPenalty;
  }

  if (options.observedRuntimeId && runtime.id === options.observedRuntimeId) {
    return 10_000;
  }

  const sessionMatches = Boolean(options.sessionId && runtime.sessionId === options.sessionId);

  if (
    options.effectiveStatus === "completed" ||
    options.effectiveStatus === "stalled" ||
    options.effectiveStatus === "cancelled"
  ) {
    if (runtimeDispatchId === record.id) {
      return 500;
    }

    return sessionMatches ? 420 : null;
  }

  if (options.sessionId && !sessionMatches) {
    return null;
  }

  const missionMatches = matchesMissionRuntime(runtime, record.mission, {
    agentId: record.agentId,
    submittedAt: options.submittedAt
  });

  if (runtime.source === "turn" && !missionMatches && !sessionMatches) {
    return null;
  }

  let score = 0;
  score += runtime.source === "turn" ? 400 : runtime.source === "session" ? 40 : 20;
  score += missionMatches ? 240 : 0;
  score += sessionMatches ? 120 : 0;
  score += runtimeDispatchId === record.id ? 80 : 0;

  return score;
}

export function isSyntheticDispatchRuntime(runtime: RuntimeRecord) {
  return runtime.id.startsWith("runtime:dispatch:");
}

function createAgentSessionKey(agentId: string, sessionId: string) {
  return `${agentId}:${sessionId}`;
}

export function annotateRuntimeWithMissionDispatch(runtime: RuntimeRecord, record: MissionDispatchRecordLike): RuntimeRecord {
  const currentDispatchId =
    typeof runtime.metadata.dispatchId === "string" ? runtime.metadata.dispatchId.trim() : "";
  const runtimeMission = resolveRuntimeMissionText(runtime);
  const nextWorkspaceId = record.workspaceId ?? runtime.workspaceId;
  const outputFile = resolveMissionDispatchOutputFile(record);
  const tokenUsage = runtime.tokenUsage ?? extractMissionDispatchTokenUsage(record);
  const modelId = runtime.modelId ?? extractMissionDispatchModelId(record) ?? undefined;
  const sessionKey = readMissionDispatchSessionKey(record);
  const currentExecution = isCurrentAcceptedContinuationRuntime(runtime, record);
  const recordedOutcomeMatchesRun = Boolean(runtime.runId && runtime.runId === record.result?.runId &&
    ["ok", "completed", "failed", "error", "cancelled"].includes(record.result?.status ?? ""));
  const nextStatus =
    (!currentExecution || recordedOutcomeMatchesRun) && isMissionDispatchTerminalStatus(record.status)
      ? record.status
      : runtime.status;

  if (
    currentDispatchId === record.id &&
    runtimeMission &&
    typeof runtime.metadata.dispatchStatus === "string" &&
    runtime.metadata.dispatchStatus === record.status &&
    runtime.metadata.admissionState === projectedMissionAdmission(record) &&
    runtime.workspaceId === nextWorkspaceId &&
    runtime.metadata.outputDir === record.outputDir &&
    runtime.metadata.outputDirRelative === record.outputDirRelative &&
    (!outputFile || runtimeMetadataHasCreatedFile(runtime, outputFile.path)) &&
    runtime.tokenUsage === tokenUsage &&
    runtime.modelId === modelId &&
    runtime.status === nextStatus
  ) {
    return runtime;
  }

  return {
    ...runtime,
    subtitle: currentExecution
      ? runtime.subtitle
      : isMissionDispatchTerminalStatus(record.status)
      ? summarizeText(resolveMissionDispatchCompletionDetail(record), 90)
      : runtime.subtitle,
    status: nextStatus,
    workspaceId: nextWorkspaceId ?? undefined,
    modelId,
    tokenUsage,
    metadata: {
      ...runtime.metadata,
      dispatchId: record.id,
      clientRequestId: record.clientRequestId ?? null,
      dispatchStatus: currentExecution ? nextStatus : resolveMissionDispatchRuntimeStatus(record, Date.now()),
      admissionState: projectedMissionAdmission(record),
      initialAdmissionError: record.initialAdmissionError ?? null,
      dispatchSubmittedAt: record.submittedAt,
      requestedModelId: record.requestedModelId ?? null,
      dispatchRunnerStartedAt: record.runner.startedAt,
      dispatchRunnerFinishedAt: record.runner.finishedAt,
      dispatchHeartbeatAt: record.runner.lastHeartbeatAt,
      dispatchObservedAt: record.observation.observedAt,
      dispatchError: record.error,
      ...missionDispatchReceipt(record),
      dispatchCancellation: record.cancellation ?? null,
      operatorHistory: record.operatorHistory ?? [],
      currentExecution,
      sessionKey: sessionKey ?? runtime.metadata.sessionKey ?? null,
      browserAccountId: record.browserBinding?.accountId ?? null,
      browserProfileName: record.browserBinding?.profileName ?? null,
      browserBindingStatus: record.browserBinding?.status ?? null,
      mission: record.mission,
      routedMission: record.routedMission,
      outputDir: record.outputDir,
      outputDirRelative: record.outputDirRelative,
      notesDirRelative: record.notesDirRelative,
      ...(outputFile ? { createdFiles: [outputFile] } : {})
    }
  };
}

export function buildMissionDispatchTranscriptRuntime(
  record: MissionDispatchRecordLike,
  sessionId?: string
): RuntimeRecord {
  const updatedAt = Date.parse(record.observation.observedAt ?? record.updatedAt ?? record.submittedAt);
  const nowMs = Date.now();
  const runtimeStatus = resolveMissionDispatchRuntimeStatus(record, nowMs);
  const resolvedSessionId = sessionId ?? extractMissionDispatchSessionId(record) ?? hashValue(record.id);
  const receipt = missionDispatchReceipt(record);
  const sessionKey = readMissionDispatchSessionKey(record);
  const integrityWarning = resolveMissionDispatchIntegrityWarning(record);

  return {
    id: record.observation.runtimeId || `runtime:${resolvedSessionId}:${hashValue(record.id)}`,
    source: "turn",
    key: `dispatch:${record.id}`,
    title: compactMissionText(record.mission, 38) || "Recovered mission runtime",
    subtitle: integrityWarning
      ? summarizeText(integrityWarning, 90)
      : record.status === "completed" || record.status === "cancelled"
        ? summarizeText(resolveMissionDispatchCompletionDetail(record), 90)
        : record.status === "stalled"
          ? "Recovered the stalled runtime from the saved transcript."
          : "Recovering runtime state from the saved transcript.",
    status: runtimeStatus,
    updatedAt: Number.isNaN(updatedAt) ? null : updatedAt,
    ageMs: Number.isNaN(updatedAt) ? null : Math.max(nowMs - updatedAt, 0),
    agentId: record.agentId,
    workspaceId: record.workspaceId ?? undefined,
    modelId: extractMissionDispatchModelId(record) ?? undefined,
    sessionId: resolvedSessionId,
    runId: runtimeStatus === "completed" && receipt.dispatchResultSessionId === resolvedSessionId
      ? receipt.dispatchResultRunId ?? undefined : undefined,
    tokenUsage: extractMissionDispatchTokenUsage(record),
    metadata: {
      mission: record.mission,
      dispatchId: record.id,
      clientRequestId: record.clientRequestId ?? null,
      routedMission: record.routedMission,
      outputDir: record.outputDir,
      outputDirRelative: record.outputDirRelative,
      notesDirRelative: record.notesDirRelative,
      error: record.error,
      sessionId: resolvedSessionId,
      sessionKey,
      pendingCreation: runtimeStatus === "queued" || runtimeStatus === "running",
      bootstrapStage: resolveMissionDispatchBootstrapStage(record, runtimeStatus),
      dispatchStatus: runtimeStatus,
      admissionState: projectedMissionAdmission(record, nowMs),
      initialAdmissionError: record.initialAdmissionError ?? null,
      dispatchSubmittedAt: record.submittedAt,
      requestedModelId: record.requestedModelId ?? null,
      dispatchRunnerStartedAt: record.runner.startedAt,
      dispatchRunnerFinishedAt: record.runner.finishedAt,
      dispatchHeartbeatAt: record.runner.lastHeartbeatAt,
      dispatchObservedAt: record.observation.observedAt,
      dispatchError: record.error,
      ...receipt,
      dispatchCancellation: record.cancellation ?? null,
      operatorHistory: record.operatorHistory ?? [],
      currentExecution: false,
      browserAccountId: record.browserBinding?.accountId ?? null,
      browserProfileName: record.browserBinding?.profileName ?? null,
      browserBindingStatus: record.browserBinding?.status ?? null,
      recoveredFromObservation: true,
      ...(integrityWarning ? { warnings: [integrityWarning], warningSummary: integrityWarning } : {})
    }
  };
}

function readMissionDispatchSessionKey(record: MissionDispatchRecordLike) {
  const value = record.result && typeof record.result === "object"
    ? (record.result as Record<string, unknown>).sessionKey
    : null;
  return typeof value === "string" && value.trim()
    ? value.trim()
    : typeof record.sessionKey === "string" && record.sessionKey.trim()
      ? record.sessionKey.trim()
      : null;
}

function matchesAcceptedContinuationRuntime(runtime: RuntimeRecord, record: MissionDispatchRecordLike) {
  if (runtime.agentId !== record.agentId) {
    return false;
  }

  const currentExecution = resolveMissionDispatchCurrentExecution(record);
  if (currentExecution.kind !== "continuation") {
    return false;
  }

  const runtimeRunId = runtime.runId?.trim() || "";
  if (currentExecution.runId) {
    return runtimeRunId === currentExecution.runId;
  }

  const runtimeSessionKey =
    readRuntimeMetadataString(runtime, "sessionKey") ||
    readRuntimeMetadataString(runtime, "openClawSessionKey") ||
    readRuntimeMetadataString(runtime, "gatewaySessionKey") ||
    (runtime.key.trim().startsWith("agent:") ? runtime.key.trim() : "") ||
    (runtime.sessionId?.trim().startsWith("agent:") ? runtime.sessionId.trim() : "");

  const expectedSessionKey =
    [...(record.operatorHistory ?? [])]
      .filter((entry) => entry.kind === "continue")
      .sort((left, right) => Date.parse(right.acceptedAt) - Date.parse(left.acceptedAt))[0]
      ?.sessionKey?.trim() || record.sessionKey?.trim() || "";
  if (!expectedSessionKey || runtimeSessionKey !== expectedSessionKey) {
    return false;
  }

  const acceptedAt = Date.parse(currentExecution.startedAt);
  return !Number.isNaN(acceptedAt) && (runtime.updatedAt ?? 0) >= acceptedAt - 1500;
}

function isCurrentAcceptedContinuationRuntime(runtime: RuntimeRecord, record: MissionDispatchRecordLike) {
  if (runtime.agentId !== record.agentId) {
    return false;
  }

  const currentExecution = resolveMissionDispatchCurrentExecution(record);
  if (currentExecution.kind !== "continuation") {
    return false;
  }

  const runtimeRunId = runtime.runId?.trim() || "";
  if (currentExecution.runId) {
    return runtimeRunId === currentExecution.runId;
  }

  const latestInstruction = [...(record.operatorHistory ?? [])]
    .filter((entry) => entry.kind === "continue")
    .sort((left, right) => Date.parse(right.acceptedAt) - Date.parse(left.acceptedAt))[0];
  const expectedSessionKey = latestInstruction?.sessionKey?.trim() || record.sessionKey?.trim() || "";
  const runtimeSessionKey =
    readRuntimeMetadataString(runtime, "sessionKey") ||
    readRuntimeMetadataString(runtime, "openClawSessionKey") ||
    readRuntimeMetadataString(runtime, "gatewaySessionKey") ||
    (runtime.key.trim().startsWith("agent:") ? runtime.key.trim() : "") ||
    (runtime.sessionId?.trim().startsWith("agent:") ? runtime.sessionId.trim() : "");
  if (!expectedSessionKey || runtimeSessionKey !== expectedSessionKey) {
    return false;
  }

  const acceptedAt = Date.parse(currentExecution.startedAt);
  return !Number.isNaN(acceptedAt) && (runtime.updatedAt ?? 0) >= acceptedAt - 1500;
}

function readRuntimeMetadataString(runtime: RuntimeRecord, key: string) {
  const value = runtime.metadata[key];
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

export function createMissionDispatchRuntime(
  record: MissionDispatchRecordLike,
  nowMs: number
): RuntimeRecord {
  const updatedAt = Date.parse(record.updatedAt);
  const runtimeStatus = resolveMissionDispatchRuntimeStatus(record, nowMs);
  const bootstrapStage = resolveMissionDispatchBootstrapStage(record, runtimeStatus);
  const subtitle = resolveMissionDispatchSubtitle(record, runtimeStatus);
  const sessionId = extractMissionDispatchSessionId(record);
  const sessionKey = readMissionDispatchSessionKey(record);
  const modelId = extractMissionDispatchModelId(record);
  const tokenUsage = extractMissionDispatchTokenUsage(record);
  const integrityWarning = resolveMissionDispatchIntegrityWarning(record);

  return {
    id: `runtime:dispatch:${record.id}`,
    source: "turn",
    key: `dispatch:${record.id}`,
    title: compactMissionText(record.mission, 38) || "Queued mission",
    subtitle: integrityWarning ? summarizeText(integrityWarning, 90) : subtitle,
    status: runtimeStatus,
    updatedAt: Number.isNaN(updatedAt) ? Date.parse(record.submittedAt) || null : updatedAt,
    ageMs: Number.isNaN(updatedAt) ? null : Math.max(nowMs - updatedAt, 0),
    agentId: record.agentId,
    workspaceId: record.workspaceId ?? undefined,
    modelId: modelId ?? undefined,
    sessionId: sessionId ?? undefined,
    runId: record.result?.runId,
    tokenUsage,
    metadata: {
      dispatchId: record.id,
      clientRequestId: record.clientRequestId ?? null,
      mission: record.mission,
      routedMission: record.routedMission,
      outputDir: record.outputDir,
      outputDirRelative: record.outputDirRelative,
      notesDirRelative: record.notesDirRelative,
      error: record.error,
      sessionId,
      sessionKey,
      pendingCreation: runtimeStatus === "queued" || runtimeStatus === "running",
      bootstrapStage,
      dispatchStatus: runtimeStatus,
      admissionState: projectedMissionAdmission(record, nowMs),
      initialAdmissionError: record.initialAdmissionError ?? null,
      dispatchSubmittedAt: record.submittedAt,
      requestedModelId: record.requestedModelId ?? null,
      dispatchRunnerStartedAt: record.runner.startedAt,
      dispatchRunnerFinishedAt: record.runner.finishedAt,
      dispatchHeartbeatAt: record.runner.lastHeartbeatAt,
      dispatchObservedAt: record.observation.observedAt,
      dispatchError: record.error,
      ...missionDispatchReceipt(record),
      dispatchCancellation: record.cancellation ?? null,
      operatorHistory: record.operatorHistory ?? [],
      currentExecution: false,
      ...(integrityWarning ? { warnings: [integrityWarning], warningSummary: integrityWarning } : {})
    }
  };
}

function resolveRuntimeMissionText(runtime: RuntimeRecord) {
  const mission =
    typeof runtime.metadata.mission === "string"
      ? runtime.metadata.mission
      : typeof runtime.metadata.turnPrompt === "string"
        ? runtime.metadata.turnPrompt
        : null;

  if (!mission) {
    return null;
  }

  const normalized = stripMissionRouting(mission);
  return normalized.length > 0 ? normalized : null;
}

function resolveMissionDispatchAnnotationRuntimes(
  record: MissionDispatchRecordLike,
  runtimes: RuntimeRecord[],
  matchedRuntime: RuntimeRecord | null | undefined
) {
  const selected = new Map<string, RuntimeRecord>();

  if (matchedRuntime) {
    selected.set(matchedRuntime.id, matchedRuntime);
  }

  // Do not manufacture dispatch evidence on unrelated turns in the same session.
  if (pendingMissionAdmission(record)) return Array.from(selected.values());

  const sessionId = extractMissionDispatchSessionId(record);
  const sessionKey = readMissionDispatchSessionKey(record);

  const submittedAt = Date.parse(record.submittedAt);
  const earliestRuntimeAt = Number.isNaN(submittedAt) ? 0 : submittedAt - 1500;

  for (const runtime of runtimes) {
    if (isSyntheticDispatchRuntime(runtime)) {
      continue;
    }

    if (runtime.agentId !== record.agentId) {
      continue;
    }

    if ((runtime.updatedAt ?? 0) < earliestRuntimeAt) {
      continue;
    }

    const runtimeDispatchId =
      typeof runtime.metadata.dispatchId === "string" ? runtime.metadata.dispatchId.trim() : "";
    const runtimeRunId = typeof runtime.runId === "string" ? runtime.runId.trim() : "";

    if (
      runtimeDispatchId === record.id ||
      runtimeRunId === record.id ||
      Boolean(sessionId && runtime.sessionId === sessionId) ||
      Boolean(sessionKey && runtime.key === sessionKey) ||
      matchesAcceptedContinuationRuntime(runtime, record)
    ) {
      selected.set(runtime.id, runtime);
    }
  }

  return Array.from(selected.values());
}

function isMissionDispatchTerminalStatus(status: string) {
  return status === "completed" || status === "stalled" || status === "cancelled";
}

function isGatewayRequestedSessionKey(sessionId: string | null | undefined, agentId: string) {
  return typeof sessionId === "string" && sessionId.startsWith(`agent:${agentId}:`);
}

function runtimeMetadataHasCreatedFile(runtime: RuntimeRecord, filePath: string) {
  const createdFiles = runtime.metadata.createdFiles;

  if (!Array.isArray(createdFiles)) {
    return false;
  }

  return createdFiles.some(
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      "path" in entry &&
      typeof entry.path === "string" &&
      entry.path === filePath
  );
}

function isTerminalRuntimeStatus(status: RuntimeRecord["status"]) {
  return status === "completed" || status === "stalled" || status === "cancelled";
}

function hydrateMissionDispatchRuntimeFromRelatedSession(
  runtime: RuntimeRecord,
  runtimes: RuntimeRecord[]
): RuntimeRecord {
  if (runtime.tokenUsage && runtime.modelId) {
    return runtime;
  }

  const sessionId = runtime.sessionId?.trim();

  if (!runtime.agentId || !sessionId) {
    return runtime;
  }

  const relatedSessionRuntime = runtimes
    .filter((candidate) =>
      candidate.id !== runtime.id &&
      candidate.agentId === runtime.agentId &&
      candidate.sessionId === sessionId &&
      Boolean(candidate.tokenUsage || candidate.modelId)
    )
    .sort(sortRuntimesByUpdatedAtDesc)[0];

  if (!relatedSessionRuntime) {
    return runtime;
  }

  return {
    ...runtime,
    modelId: runtime.modelId ?? relatedSessionRuntime.modelId,
    tokenUsage: runtime.tokenUsage ?? relatedSessionRuntime.tokenUsage,
    metadata: {
      ...runtime.metadata,
      ...(relatedSessionRuntime.tokenUsage ? { usageSessionRuntimeId: relatedSessionRuntime.id } : {})
    }
  };
}

function sortRuntimesByUpdatedAtDesc(left: RuntimeRecord, right: RuntimeRecord) {
  return (right.updatedAt ?? 0) - (left.updatedAt ?? 0);
}

function summarizeText(value: string, maxLength: number) {
  const normalized = value.replace(/\s+/g, " ").trim();

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(maxLength - 1, 1)).trimEnd()}…`;
}

function hashValue(value: string) {
  return createHash("sha1").update(value).digest("hex").slice(0, 12);
}
