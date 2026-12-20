import path from "node:path";

import type { MissionDispatchStatus, MissionSubmission, RuntimeCreatedFile, RuntimeOutputRecord, RuntimeRecord, TaskRecord } from "@/lib/openclaw/types";

type MissionCommandPayloadLike = {
  runId?: string;
  sessionKey?: string;
  sessionId?: string;
  status?: string;
  summary?: string;
  payloads?: Array<{
    text: string;
    mediaUrl: string | null;
  }>;
  meta?: Record<string, unknown>;
  result?: {
    payloads?: Array<{
      text: string;
      mediaUrl: string | null;
    }>;
    meta?: Record<string, unknown>;
  };
};

export type MissionDispatchRecordLike = {
  id: string;
  clientRequestId?: string | null;
  expectedOutcome?: string;
  acceptanceCriteria?: string;
  coordinateTeam?: boolean;
  status: MissionDispatchStatus | string;
  agentId: string;
  sessionId: string | null;
  /** OpenClaw session key requested or returned for this dispatch. */
  sessionKey?: string | null;
  admissionState?: "preparing" | "session-created" | "accepted" | "unknown" | "rejected";
  initialAdmissionError?: string | null;
  cancellation?: {
    status: "requested" | "unknown" | "confirmed";
    requestedAt: string;
    confirmedAt: string | null;
    reason: string;
    detail: string | null;
  } | null;
  operatorHistory?: Array<{
    id: string;
    idempotencyKey: string | null;
    kind: "steer" | "continue" | "inject" | "message";
    status?: "queued" | "accepted";
    message: string;
    requestedAt: string;
    acceptedAt: string;
    sessionKey: string | null;
    sessionId: string | null;
    runId: string | null;
  }>;
  mission: string;
  routedMission: string;
  thinking: NonNullable<MissionSubmission["thinking"]>;
  requestedModelId?: string | null;
  workspaceId: string | null;
  browserAccountId?: string | null;
  workspacePath: string | null;
  executionMode?: "standard" | "isolated-worktree";
  submittedAt: string;
  updatedAt: string;
  outputDir: string | null;
  outputDirRelative: string | null;
  notesDirRelative: string | null;
  runner: {
    pid: number | null;
    childPid: number | null;
    startedAt: string | null;
    finishedAt: string | null;
    lastHeartbeatAt: string | null;
    logPath: string | null;
  };
  observation: {
    runtimeId: string | null;
    observedAt: string | null;
  };
  result: MissionCommandPayloadLike | null;
  error: string | null;
  browserBinding?: {
    accountId: string;
    profileName: string;
    status: "active" | "released" | "recovery_required";
    expiresAt: string;
    releasedAt: string | null;
  } | null;
};

export function resolveMissionDispatchCurrentExecution(record: MissionDispatchRecordLike) {
  const latestContinuation = [...(record.operatorHistory ?? [])]
    .filter((entry) => entry.kind === "continue")
    .sort((left, right) => Date.parse(right.acceptedAt) - Date.parse(left.acceptedAt))[0];

  if (latestContinuation) {
    return {
      kind: "continuation" as const,
      runId: latestContinuation.runId?.trim() || null,
      startedAt: latestContinuation.acceptedAt
    };
  }

  return {
    kind: "initial" as const,
    runId: record.result?.runId?.trim() || null,
    startedAt: record.submittedAt
  };
}

const missionDispatchHeartbeatStallMs = 5 * 60_000;

export function pendingMissionAdmission(record: MissionDispatchRecordLike) {
  return record.status === "queued" && (record.admissionState === "unknown" ||
    record.admissionState === "preparing" || record.admissionState === "session-created");
}

// A process may exit between persisting the session and receiving the run acknowledgement.
export function projectedMissionAdmission(record: MissionDispatchRecordLike, nowMs = Date.now()) {
  if (pendingMissionAdmission(record) && nowMs - Date.parse(record.submittedAt) > missionDispatchHeartbeatStallMs) {
    return "unknown";
  }
  return record.admissionState ?? null;
}

export function extractMissionDispatchSessionId(record: MissionDispatchRecordLike) {
  return (
    extractMissionDispatchString(extractMissionDispatchAgentMeta(record), "sessionId") ??
    extractSessionIdFromRuntimeId(record.observation.runtimeId) ??
    (record.sessionId?.trim() || null)
  );
}

export function extractMissionDispatchModelId(record: MissionDispatchRecordLike) {
  return extractMissionDispatchString(extractMissionDispatchAgentMeta(record), "model");
}

export function extractMissionDispatchRequestedModelId(record: MissionDispatchRecordLike) {
  return record.requestedModelId?.trim() || null;
}

export function extractMissionDispatchTokenUsage(record: MissionDispatchRecordLike): RuntimeRecord["tokenUsage"] | undefined {
  const agentMeta = extractMissionDispatchAgentMeta(record);
  const usage = agentMeta?.usage;

  if (!usage || typeof usage !== "object") {
    return undefined;
  }

  const usageRecord = usage as Record<string, unknown>;
  const total =
    extractMissionDispatchNumber(usageRecord, "total") ??
    extractMissionDispatchNumber(usageRecord, "totalTokens") ??
    extractMissionDispatchNumber(usageRecord, "total_tokens");

  if (total === null) {
    return undefined;
  }

  return {
    input:
      extractMissionDispatchNumber(usageRecord, "input") ??
      extractMissionDispatchNumber(usageRecord, "prompt_tokens") ??
      0,
    output:
      extractMissionDispatchNumber(usageRecord, "output") ??
      extractMissionDispatchNumber(usageRecord, "completion_tokens") ??
      0,
    total,
    cacheRead: extractMissionDispatchNumber(usageRecord, "cacheRead") ?? 0
  };
}

export function resolveMissionDispatchSummary(record: MissionDispatchRecordLike) {
  const summary = record.result?.summary?.trim();

  if (!summary) {
    return null;
  }

  const normalized = summary.toLowerCase();
  return normalized === "completed" ||
    normalized === "ok" ||
    normalized === "success" ||
    isPlaceholderMissionResponseText(summary)
    ? null
    : summary;
}

export function resolveMissionDispatchResultText(record: MissionDispatchRecordLike) {
  const text = extractMissionCommandPayloads(record.result)
    .find((payload) => payload.text.trim().length > 0)
    ?.text.trim() ?? null;
  return isPlaceholderMissionResponseText(text) ? null : text;
}

// Keep output tied to its own receipt, even if a later continuation becomes primary.
export function missionDispatchReceipt(record: MissionDispatchRecordLike) {
  const session = record.result?.sessionId?.trim() || extractMissionDispatchSessionId(record);
  const run = record.result?.runId?.trim();
  const execution = resolveMissionDispatchCurrentExecution(record);
  const conflicting = (record.sessionId && session !== record.sessionId) ||
    (record.sessionKey && record.result?.sessionKey && record.sessionKey !== record.result.sessionKey) ||
    (execution.kind === "continuation" && (!execution.runId || run !== execution.runId)) ||
    ["error", "failed", "cancelled", "aborted"].includes(record.result?.status ?? "");
  return {
    dispatchResultText: resolveMissionDispatchResultText(record),
    dispatchResultRunId: !conflicting && run && !run.startsWith("runtime:") ? run : null,
    dispatchResultSessionId: conflicting ? null : session
  };
}

export function resolveMissionDispatchIntegrityWarning(record: MissionDispatchRecordLike) {
  const resultText = resolveMissionDispatchResultText(record);

  if (record.status !== "completed" || !isPlaceholderMissionReply(resultText)) {
    return null;
  }

  if (!record.observation.observedAt) {
    return "Dispatch finished, but the only saved result was READY and no mission transcript was linked.";
  }

  return "Dispatch finished, but the saved reply still looks like a placeholder READY response.";
}

export function resolveMissionDispatchCompletionDetail(record: MissionDispatchRecordLike) {
  const integrityWarning = resolveMissionDispatchIntegrityWarning(record);

  if (integrityWarning) {
    return integrityWarning;
  }

  if (record.status === "cancelled") {
    return summarizeText(record.error || "Mission aborted by operator.", 90);
  }

  if (record.status === "stalled") {
    return summarizeText(record.error || resolveMissionDispatchSummary(record) || "OpenClaw did not capture a final agent response.", 120);
  }

  const completedSummary = resolveMissionDispatchSummary(record) || resolveMissionDispatchResultText(record);

  if (completedSummary) {
    return completedSummary;
  }

  if (record.outputDirRelative) {
    return `Dispatch runner finished · ${record.outputDirRelative}`;
  }

  if (record.observation.observedAt) {
    return "Dispatch runner finished. Waiting for the final runtime transcript to sync.";
  }

  return "Dispatch runner finished.";
}

export function resolveMissionDispatchRuntimeStatus(
  record: MissionDispatchRecordLike,
  nowMs: number
): RuntimeRecord["status"] {
  if (record.status === "completed") {
    return "completed";
  }

  if (record.status === "cancelled") {
    return "cancelled";
  }

  if (record.status === "stalled") {
    return "stalled";
  }

  if (record.status === "running") {
    const heartbeatAt = Date.parse(record.runner.lastHeartbeatAt || record.updatedAt);
    return !Number.isNaN(heartbeatAt) && nowMs - heartbeatAt > missionDispatchHeartbeatStallMs
      ? "idle"
      : "running";
  }

  return "queued";
}

export function resolveMissionDispatchBootstrapStage(
  record: MissionDispatchRecordLike,
  status: RuntimeRecord["status"]
) {
  if (status === "completed") {
    return "completed";
  }

  if (status === "cancelled") {
    return "cancelled";
  }

  if (status === "stalled") {
    return "stalled";
  }

  if (record.admissionState === "preparing" || record.admissionState === "session-created" || record.admissionState === "unknown") {
    return "starting";
  }

  if (record.observation.runtimeId || record.observation.observedAt) {
    return "runtime-observed";
  }

  if (record.runner.lastHeartbeatAt) {
    return "waiting-for-runtime";
  }

  if (record.runner.startedAt || record.runner.pid) {
    return "waiting-for-heartbeat";
  }

  return "accepted";
}

export function resolveMissionDispatchSubtitle(
  record: MissionDispatchRecordLike,
  status: RuntimeRecord["status"]
) {
  if (status === "completed") {
    return summarizeText(resolveMissionDispatchCompletionDetail(record), 90);
  }

  if (status === "cancelled") {
    return summarizeText(resolveMissionDispatchCompletionDetail(record), 90);
  }

  if (status === "stalled") {
    if (record.error) {
      return summarizeText(record.error, 90);
    }

    if (!record.runner.lastHeartbeatAt) {
      return "Needs attention before the first runner heartbeat.";
    }

    return "Working silently while AgentOS waits for the first OpenClaw runtime.";
  }

  if (projectedMissionAdmission(record) === "unknown") {
    return "OpenClaw admission is unconfirmed. Refresh to reconcile before retrying.";
  }

  if (record.admissionState === "preparing" || record.admissionState === "session-created") {
    return "Starting — confirming session and run admission with OpenClaw.";
  }

  const bootstrapStage = resolveMissionDispatchBootstrapStage(record, status);

  if (bootstrapStage === "runtime-observed") {
    return "Runtime observed. Waiting for the first output update.";
  }

  if (bootstrapStage === "waiting-for-runtime") {
    return "Heartbeat received. Waiting for the first OpenClaw runtime.";
  }

  if (bootstrapStage === "waiting-for-heartbeat") {
    return "Dispatch runner started. Waiting for the first heartbeat.";
  }

  return "Task accepted by OpenClaw.";
}

export function reconcileTaskRecordWithDispatchRecord(task: TaskRecord, record: MissionDispatchRecordLike): TaskRecord {
  const status = task.metadata.currentExecution === true
    ? task.status
    : resolveMissionDispatchRuntimeStatus(record, Date.now());
  const currentExecution = task.metadata.currentExecution === true;
  const bootstrapStage = resolveMissionDispatchBootstrapStage(record, status);
  const updatedAt = Date.parse(record.updatedAt);
  const subtitle =
    currentExecution
      ? task.subtitle
      : status === "completed" || status === "cancelled"
      ? summarizeText(resolveMissionDispatchCompletionDetail(record), 90)
      : resolveMissionDispatchSubtitle(record, status);

  return {
    ...task,
    dispatchId: record.id,
    status,
    subtitle,
    updatedAt: currentExecution || Number.isNaN(updatedAt) ? task.updatedAt : updatedAt,
    ageMs: currentExecution || Number.isNaN(updatedAt) ? task.ageMs : Math.max(Date.now() - updatedAt, 0),
    liveRunCount: status === "running" || status === "queued" ? Math.max(task.liveRunCount, 1) : 0,
    warningCount:
      status === "stalled" || status === "cancelled"
        ? Math.max(task.warningCount, 1)
        : task.warningCount,
    metadata: {
      ...task.metadata,
      bootstrapStage,
      clientRequestId: record.clientRequestId ?? null,
      dispatchStatus: status,
      currentExecution,
      admissionState: projectedMissionAdmission(record),
      initialAdmissionError: record.initialAdmissionError ?? null,
      requestedModelId: extractMissionDispatchRequestedModelId(record),
      dispatchSubmittedAt: record.submittedAt,
      dispatchRunnerStartedAt: record.runner.startedAt,
      dispatchRunnerFinishedAt: record.runner.finishedAt,
      dispatchHeartbeatAt: record.runner.lastHeartbeatAt,
      dispatchObservedAt: record.observation.observedAt,
      dispatchError: record.error,
      ...missionDispatchReceipt(record),
      dispatchCancellation: record.cancellation ?? null,
      operatorHistory: record.operatorHistory ?? [],
      browserAccountId: record.browserBinding?.accountId ?? null,
      browserProfileName: record.browserBinding?.profileName ?? null,
      browserBindingStatus: record.browserBinding?.status ?? null,
      outputDir: record.outputDir,
      outputDirRelative: record.outputDirRelative
    }
  };
}

export function resolveMissionDispatchOutputFile(record: MissionDispatchRecordLike): RuntimeCreatedFile | null {
  const outputDir = normalizeOptionalValue(record.outputDir);
  const outputDirRelative = normalizeOptionalValue(record.outputDirRelative);
  const textCandidates = [
    resolveMissionDispatchSummary(record),
    resolveMissionDispatchResultText(record)
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);

  for (const text of textCandidates) {
    for (const file of inferCreatedFilesFromText(text)) {
      const resolvedPath = resolveArtifactPathAgainstOutputDir(file.path, outputDir, outputDirRelative);

      if (!resolvedPath) {
        continue;
      }

      return {
        path: resolvedPath,
        displayPath: file.displayPath
      };
    }
  }

  return null;
}

export function createMissionDispatchResultFromRuntimeOutput(
  runtime: RuntimeRecord,
  output: RuntimeOutputRecord
): MissionCommandPayloadLike | null {
  if (!output.finalText && !runtime.runId) {
    return null;
  }

  const usage = selectMissionDispatchResultTokenUsage(runtime.tokenUsage, output.tokenUsage);
  const hasAgentMeta = Boolean(runtime.agentId || runtime.sessionId || runtime.modelId || usage);

  return {
    runId: runtime.runId || (runtime.metadata?.recoveredFromObservation ? undefined : `runtime:${runtime.id}`),
    status: output.errorMessage ? "error" : "ok",
    summary: output.errorMessage || "completed",
    ...(hasAgentMeta
      ? {
          meta: {
            agentMeta: {
              agentId: runtime.agentId,
              sessionId: runtime.sessionId,
              model: runtime.modelId,
              usage
            }
          }
        }
      : {}),
    ...(output.finalText
      ? {
          result: {
            payloads: [
              {
                text: output.finalText,
                mediaUrl: null
              }
            ]
          }
        }
      : {})
  };
}

function selectMissionDispatchResultTokenUsage(
  runtimeUsage: RuntimeRecord["tokenUsage"] | undefined,
  outputUsage: RuntimeOutputRecord["tokenUsage"] | undefined
) {
  if (!runtimeUsage) {
    return outputUsage;
  }

  if (!outputUsage) {
    return runtimeUsage;
  }

  return outputUsage.total > runtimeUsage.total ? outputUsage : runtimeUsage;
}

export function normalizeMissionDispatchStatus(value: unknown): MissionDispatchStatus {
  return value === "running" || value === "completed" || value === "stalled" || value === "cancelled"
    ? value
    : "queued";
}

export function normalizeMissionThinking(value: unknown): NonNullable<MissionSubmission["thinking"]> {
  return value === "off" || value === "minimal" || value === "low" || value === "high" ? value : "medium";
}

export function isMissionCommandPayload(value: unknown): value is MissionCommandPayloadLike {
  const payloads = extractMissionCommandPayloads(value);
  const meta = extractMissionCommandMeta(value);

  return (
    typeof value === "object" &&
    value !== null &&
    (typeof (value as MissionCommandPayloadLike).runId === "string" ||
      typeof (value as MissionCommandPayloadLike).status === "string" ||
      typeof (value as MissionCommandPayloadLike).summary === "string" ||
      payloads.length > 0 ||
      Boolean(meta))
  );
}

export function extractMissionCommandPayloads(value: unknown) {
  if (!value || typeof value !== "object") {
    return [] as Array<{
      text: string;
      mediaUrl: string | null;
    }>;
  }

  const payload = value as MissionCommandPayloadLike;
  const candidates = Array.isArray(payload.result?.payloads)
    ? payload.result?.payloads
    : Array.isArray(payload.payloads)
      ? payload.payloads
      : [];

  return candidates.filter(
    (entry): entry is { text: string; mediaUrl: string | null } =>
      Boolean(entry) && typeof entry.text === "string"
  );
}

export function extractMissionCommandMeta(value: unknown) {
  if (!value || typeof value !== "object") {
    return null;
  }

  const payload = value as MissionCommandPayloadLike;
  const meta = payload.result?.meta ?? payload.meta;
  return meta && typeof meta === "object" ? meta : null;
}

function extractMissionDispatchAgentMeta(record: MissionDispatchRecordLike) {
  const meta = extractMissionCommandMeta(record.result);

  if (!meta || typeof meta !== "object") {
    return null;
  }

  const agentMeta = (meta as Record<string, unknown>).agentMeta;
  return agentMeta && typeof agentMeta === "object" ? (agentMeta as Record<string, unknown>) : null;
}

function extractMissionDispatchString(record: Record<string, unknown> | null, key: string) {
  const value = record?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function extractSessionIdFromRuntimeId(runtimeId: string | null | undefined) {
  const trimmed = runtimeId?.trim();

  if (!trimmed?.startsWith("runtime:")) {
    return null;
  }

  const segments = trimmed.split(":");
  const sessionId = segments[1];

  if (!sessionId || sessionId === "dispatch" || sessionId === "gateway") {
    return null;
  }

  return sessionId;
}

function extractMissionDispatchNumber(record: Record<string, unknown> | null, key: string) {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isPlaceholderMissionReply(value: string | null | undefined) {
  if (typeof value !== "string") {
    return false;
  }

  const normalized = value.replace(/\s+/g, " ").trim().toLowerCase();

  if (!normalized) {
    return false;
  }

  return (
    normalized === "ready" ||
    normalized === "[[reply_to_current]] ready" ||
    normalized === "mission accepted" ||
    normalized === "mission queued"
  );
}

function isPlaceholderMissionResponseText(value: string | null) {
  if (!value) {
    return false;
  }

  const normalized = value.trim().toLowerCase();

  return (
    normalized === "ready" ||
    normalized === "completed" ||
    normalized === "complete" ||
    normalized === "ok" ||
    normalized === "success"
  );
}

function inferCreatedFilesFromText(value: string | null | undefined) {
  if (typeof value !== "string" || value.trim().length === 0) {
    return [];
  }

  const matches = [
    ...value.matchAll(/(?:^|[\s:])((?:\/[^\s`),;]+)+\.[A-Za-z0-9][A-Za-z0-9._-]*)/g),
    ...value.matchAll(/(?:^|[\s(])((?:\.{1,2}\/)?deliverables\/[^\s`),;]+)/g),
    ...value.matchAll(/\]\(((?:\/|\.{1,2}\/|deliverables\/)[^)]+)\)/g),
    ...value.matchAll(/`((?:\/|\.{1,2}\/|deliverables\/)[^`\n]+)`/g)
  ];
  const createdFiles: RuntimeCreatedFile[] = [];

  for (const match of matches) {
    const pathValue = (match[1] || "").trim();

    if (!pathValue || !looksLikeArtifactFilePath(pathValue)) {
      continue;
    }

    createdFiles.push({
      path: pathValue,
      displayPath: pathValue
    });
  }

  return dedupeCreatedFiles(createdFiles);
}

function looksLikeArtifactFilePath(pathValue: string) {
  const normalized = pathValue.trim().replace(/[`'")\],;]+$/g, "");

  if (!normalized || normalized.endsWith("/")) {
    return false;
  }

  const basename = path.posix.basename(normalized);

  return basename.includes(".");
}

function resolveArtifactPathAgainstOutputDir(
  detectedPath: string | null | undefined,
  outputDir?: string | null,
  outputDirRelative?: string | null
) {
  const normalizedDetectedPath = normalizeOptionalValue(detectedPath);
  const normalizedOutputDir = normalizeOptionalValue(outputDir);
  const normalizedOutputDirRelative = normalizeOptionalValue(outputDirRelative);

  if (!normalizedDetectedPath) {
    return null;
  }

  if (path.isAbsolute(normalizedDetectedPath)) {
    return normalizedDetectedPath;
  }

  if (!normalizedOutputDir || !normalizedOutputDirRelative) {
    return normalizedDetectedPath;
  }

  const normalizedDirLabel = normalizedOutputDirRelative.replace(/\/+$/, "");
  const normalizedFileLabel = normalizedDetectedPath.replace(/\/+$/, "");

  if (normalizedFileLabel === normalizedDirLabel) {
    return normalizedOutputDir;
  }

  const prefix = `${normalizedDirLabel}/`;

  if (!normalizedFileLabel.startsWith(prefix)) {
    return normalizedDetectedPath;
  }

  return path.join(normalizedOutputDir, normalizedFileLabel.slice(prefix.length));
}

function dedupeCreatedFiles(files: RuntimeCreatedFile[]) {
  const seen = new Set<string>();
  const deduped: RuntimeCreatedFile[] = [];

  for (const file of files) {
    if (!file.path || seen.has(file.path)) {
      continue;
    }

    seen.add(file.path);
    deduped.push(file);
  }

  return deduped;
}

function normalizeOptionalValue(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function summarizeText(value: string, maxLength: number) {
  const normalized = value.replace(/\s+/g, " ").trim();

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(maxLength - 1, 1)).trimEnd()}…`;
}
