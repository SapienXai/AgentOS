import { isModelCoolingDown, isSelectableModel } from "@/lib/openclaw/domains/model-management";
import type { MissionControlSnapshot } from "@/lib/openclaw/types";
import { redactSecretText } from "@/lib/security/redaction";

export function isOpenClawRuntimeStateReady(snapshot: MissionControlSnapshot) {
  return Boolean(snapshot.diagnostics.runtime?.stateWritable && snapshot.diagnostics.runtime?.sessionStoreWritable);
}

export function isOpenClawOnboardingSystemReady(snapshot: MissionControlSnapshot) {
  return isOpenClawSystemReady(snapshot);
}

export function isOpenClawOnboardingModelReady(snapshot: MissionControlSnapshot) {
  return isOpenClawOnboardingSystemReady(snapshot) && (
    snapshot.diagnostics.modelReadiness.ready ||
    Boolean(resolveUsableAgentModelId(snapshot))
  );
}

export function isOpenClawRuntimeSmokeTestReady(snapshot: MissionControlSnapshot) {
  return snapshot.diagnostics.runtime.smokeTest.status === "passed";
}

export function isOpenClawSystemReady(snapshot: MissionControlSnapshot) {
  return snapshot.diagnostics.installed && snapshot.diagnostics.rpcOk && isOpenClawRuntimeStateReady(snapshot);
}

export function isOpenClawMissionReady(snapshot: MissionControlSnapshot) {
  return isOpenClawSystemReady(snapshot) &&
    isOpenClawOnboardingModelReady(snapshot) &&
    isOpenClawRuntimeSmokeTestReady(snapshot);
}

export function resolveMissionDispatchReadinessError(
  snapshot: MissionControlSnapshot,
  requestedModelId?: string | null
) {
  const systemIssue = resolveOpenClawSystemReadinessIssue(snapshot);

  if (systemIssue) {
    return `${systemIssue} Mission dispatch is blocked until OpenClaw system readiness is healthy.`;
  }

  const modelIssue = resolveOpenClawModelReadinessIssue(snapshot, requestedModelId);

  if (modelIssue) {
    return `${modelIssue} Mission dispatch is blocked until a usable model is ready.`;
  }

  return null;
}

/** A lightweight employee summary from the same snapshot used for dispatch. */
export function resolveEmployeeWorkReadiness(snapshot: MissionControlSnapshot, modelId: string | null | undefined) {
  if (!snapshot.diagnostics.rpcOk) return { state: "unknown", label: "Runtime connection unavailable" } as const;
  if (resolveOpenClawSystemReadinessIssue(snapshot)) return { state: "needs-setup", label: "Runtime setup needs attention" } as const;
  const modelIssue = resolveOpenClawModelReadinessIssue(snapshot, modelId === "unassigned" ? null : modelId);
  if (!modelIssue) return { state: "ready", label: "Ready for a task" } as const;
  const model = modelId && findSnapshotModel(snapshot, modelId.trim());
  if (model && isModelCoolingDown(model)) {
    return { state: "unknown", label: "Model cooling down. OpenClaw will check availability on start." } as const;
  }
  if (modelId?.includes("@")) return { state: "unknown", label: "Model access will be checked on start" } as const;
  return { state: "needs-setup", label: "Connect a model" } as const;
}

export function resolveWorkspaceCreationReadinessError(
  snapshot: MissionControlSnapshot,
  requestedModelId?: string | null
) {
  const systemIssue = resolveOpenClawSystemReadinessIssue(snapshot);

  if (systemIssue) {
    return `${systemIssue} Workspace creation is blocked before any files are written.`;
  }

  const modelIssue = resolveOpenClawModelReadinessIssue(snapshot, requestedModelId);

  if (modelIssue) {
    return `${modelIssue} Choose a model before creating the first workspace.`;
  }

  return null;
}

type NativeAgentModelEvidenceInput = {
  requestedModelId?: string | null;
  candidateAgentIds?: readonly string[];
  verifyAgentModel: (input: { agentId: string; modelId: string }) => Promise<boolean>;
};

/**
 * Reconcile a stale global model snapshot with bounded, agent-scoped native
 * evidence. OpenClaw model status is owner-scoped in a multi-agent Gateway,
 * so a global "not ready" result must not override a successful check for the
 * agent that owns the connected provider/model. System readiness failures are
 * never bypassed by this helper.
 */
export async function resolveWorkspaceCreationReadinessErrorWithNativeAgentEvidence(
  snapshot: MissionControlSnapshot,
  input: NativeAgentModelEvidenceInput
) {
  return resolveReadinessErrorWithNativeAgentEvidence(
    snapshot,
    input,
    resolveWorkspaceCreationReadinessError
  );
}

/**
 * Agent creation and model assignment use the same bounded native proof as
 * workspace creation, but retain the agent-specific recovery message.
 */
export async function resolveAgentCreationReadinessErrorWithNativeAgentEvidence(
  snapshot: MissionControlSnapshot,
  input: NativeAgentModelEvidenceInput
) {
  return resolveReadinessErrorWithNativeAgentEvidence(
    snapshot,
    input,
    resolveAgentCreationReadinessError
  );
}

/**
 * Model assignment uses the same native proof as agent creation, but keeps
 * the recovery copy accurate for an existing agent's Change Model flow.
 */
export async function resolveAgentModelAssignmentReadinessErrorWithNativeAgentEvidence(
  snapshot: MissionControlSnapshot,
  input: NativeAgentModelEvidenceInput
) {
  return resolveReadinessErrorWithNativeAgentEvidence(
    snapshot,
    input,
    (state, id) => resolveAgentModelAssignmentReadinessError(state, id)
      ?? (id ? "OpenClaw could not verify this model for the selected agent. Refresh models and try again." : null)
  );
}

async function resolveReadinessErrorWithNativeAgentEvidence(
  snapshot: MissionControlSnapshot,
  input: NativeAgentModelEvidenceInput,
  resolveReadinessError: (
    snapshot: MissionControlSnapshot,
    requestedModelId?: string | null
  ) => string | null
) {
  const readinessError = resolveReadinessError(snapshot, input.requestedModelId);

  if (!readinessError || resolveOpenClawSystemReadinessIssue(snapshot)) {
    return readinessError;
  }

  const modelId = normalizeModelId(input.requestedModelId);

  if (!modelId) {
    return readinessError;
  }

  const candidateAgentIds = Array.from(new Set(
    (input.candidateAgentIds ?? [])
      .map((agentId) => agentId.trim())
      .filter(Boolean)
  )).slice(0, 3);

  for (const agentId of candidateAgentIds) {
    try {
      if (await input.verifyAgentModel({ agentId, modelId })) {
        return null;
      }
    } catch {
      // Native evidence is best-effort reconciliation. A failed probe must
      // remain a readiness failure rather than becoming implicit approval.
    }
  }

  return readinessError;
}

export function resolveAgentCreationReadinessError(
  snapshot: MissionControlSnapshot,
  requestedModelId?: string | null
) {
  const systemIssue = resolveOpenClawSystemReadinessIssue(snapshot);

  if (systemIssue) {
    return `${systemIssue} Agent creation is blocked until OpenClaw is ready.`;
  }

  const modelIssue = resolveOpenClawModelReadinessIssue(snapshot, requestedModelId);

  if (modelIssue) {
    return `${modelIssue} Choose a ready model before creating the agent.`;
  }

  return null;
}

export function resolveAgentModelAssignmentReadinessError(
  snapshot: MissionControlSnapshot,
  requestedModelId?: string | null
) {
  const systemIssue = resolveOpenClawSystemReadinessIssue(snapshot);

  if (systemIssue) {
    return `${systemIssue} Model assignment is blocked until OpenClaw is ready.`;
  }

  const modelIssue = resolveOpenClawModelReadinessIssue(snapshot, requestedModelId);

  if (modelIssue) {
    return `${modelIssue} Choose a ready model before assigning it to the agent.`;
  }

  return null;
}

export function resolveOpenClawSystemReadinessIssue(snapshot: MissionControlSnapshot) {
  const diagnostics = snapshot.diagnostics;

  if (!diagnostics.installed) {
    return "OpenClaw CLI is not installed or not on PATH. Install OpenClaw, then run agentos doctor and agentos start --open.";
  }

  if (!diagnostics.rpcOk) {
    const transport = diagnostics.transport;
    const recovery = redactOptionalDiagnostic(transport?.recovery);
    const lastNativeError = redactOptionalDiagnostic(transport?.lastNativeError);
    const suffix = recovery || lastNativeError ? ` ${recovery || lastNativeError}` : "";

    if (transport?.gatewayMode === "cli-forced") {
      return `OpenClaw Gateway native transport is disabled by CLI-forced mode.${suffix || " Unset CLI-forced Gateway mode and restart AgentOS."}`;
    }

    if (transport?.gatewayMode === "unreachable") {
      return `OpenClaw Gateway is unreachable.${suffix || " Start or restart the Gateway, then retry."}`;
    }

    if (transport?.gatewayMode === "fallback-active" || transport?.gatewayMode === "degraded") {
      return `OpenClaw Gateway is not fully ready (${transport.statusLabel}).${suffix || " Inspect Gateway diagnostics, repair auth/device access, and retry."}`;
    }

    if (diagnostics.loaded) {
      return "OpenClaw Gateway service is registered, but RPC is not ready. Restart the Gateway and inspect diagnostics if it stays offline.";
    }

    return "OpenClaw Gateway is not running. Start or repair the local Gateway before using write actions.";
  }

  if (!diagnostics.runtime.stateWritable || !diagnostics.runtime.sessionStoreWritable) {
    const runtimeIssue = diagnostics.runtime.issues.map(redactSecretText).find(Boolean);
    return runtimeIssue
      ? `OpenClaw runtime state is not writable. ${runtimeIssue}`
      : `OpenClaw runtime state is not writable at ${diagnostics.runtime.stateRoot}. Check permissions and retry.`;
  }

  return null;
}

export function resolveOpenClawModelReadinessIssue(
  snapshot: MissionControlSnapshot,
  requestedModelId?: string | null
) {
  const readiness = snapshot.diagnostics.modelReadiness;
  const requestedModel = normalizeModelId(requestedModelId);

  if (requestedModel) {
    const model = findSnapshotModel(snapshot, requestedModel);

    if (model) {
      if (isModelCoolingDown(model)) return `OpenClaw model ${requestedModel} is cooling down.`;
      return isSnapshotModelRecordUsable(model)
        ? null
        : `OpenClaw model setup is incomplete. Requested model ${requestedModel} is not ready.`;
    }

    if (readiness.ready && isConfiguredModelReference(snapshot, requestedModel)) {
      return null;
    }

    return `OpenClaw model setup is incomplete. Requested model ${requestedModel} is not ready.`;
  }

  if (readiness.ready || resolveUsableAgentModelId(snapshot)) {
    return null;
  }

  const firstIssue = readiness.issues.map(redactSecretText).find(Boolean);

  if (firstIssue) {
    return `OpenClaw model setup is incomplete. ${firstIssue}`;
  }

  if (readiness.totalModelCount === 0) {
    return "OpenClaw model setup is incomplete. No models are configured yet.";
  }

  if (readiness.availableModelCount === 0) {
    return "OpenClaw model setup is incomplete. Models are configured, but none are currently available.";
  }

  if (readiness.defaultModel && !readiness.defaultModelReady) {
    return `OpenClaw model setup is incomplete. Default model ${readiness.defaultModel} is not ready.`;
  }

  return "OpenClaw model setup is incomplete. Connect a provider and choose a usable default model in Models.";
}

function redactOptionalDiagnostic(value: string | null | undefined) {
  const redacted = typeof value === "string" ? redactSecretText(value).trim() : "";
  return redacted || null;
}

function resolveUsableAgentModelId(snapshot: MissionControlSnapshot) {
  return snapshot.agents
    .map((agent) => normalizeModelId(agent.modelId))
    .find((modelId) => modelId && isSnapshotModelUsable(snapshot, modelId));
}

function normalizeModelId(value: string | null | undefined) {
  const normalized = value?.trim();
  return normalized && normalized !== "unassigned" ? normalized : null;
}

function isSnapshotModelUsable(snapshot: MissionControlSnapshot, modelId: string) {
  const model = findSnapshotModel(snapshot, modelId);

  if (!model) {
    return false;
  }

  return isSnapshotModelRecordUsable(model);
}

function findSnapshotModel(snapshot: MissionControlSnapshot, modelId: string) {
  return snapshot.models.find((entry) => entry.id === modelId);
}

function isSnapshotModelRecordUsable(model: MissionControlSnapshot["models"][number]) {
  return isSelectableModel(model);
}

function isConfiguredModelReference(snapshot: MissionControlSnapshot, modelId: string) {
  const readiness = snapshot.diagnostics.modelReadiness;
  const configuredIds = [
    normalizeModelId(readiness.resolvedDefaultModel),
    normalizeModelId(readiness.defaultModel),
    normalizeModelId(readiness.recommendedModelId),
    ...snapshot.agents.map((agent) => normalizeModelId(agent.modelId))
  ];

  return configuredIds.includes(modelId);
}
