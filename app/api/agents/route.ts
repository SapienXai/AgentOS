import { NextResponse } from "next/server";
import { z } from "zod";

import { validateGuidedToolIds } from "@/lib/agentos/application/guided-abilities";
import { createAgent, deleteAgent, getMissionControlSnapshot, updateAgent } from "@/lib/agentos/control-plane";
import { requireAgentOsOpenClawPreflight } from "@/lib/security/agentos-openclaw-request";
import { canAgentOsActorUseProductPermission, requireAgentOsProductPermission } from "@/lib/security/agentos-product-authorization";
import { recordAgentOsAuditEvent } from "@/lib/security/agentos-audit";
import { redactSecretText, redactSecrets } from "@/lib/security/redaction";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const agentPolicySchema = z.object({
  preset: z.enum(["worker", "setup", "browser", "monitoring", "custom"]),
  missingToolBehavior: z.enum(["fallback", "ask-setup", "route-setup", "allow-install"]),
  installScope: z.enum(["none", "workspace", "system"]),
  fileAccess: z.enum(["workspace-only", "extended"]),
  networkAccess: z.enum(["restricted", "enabled"])
});

const heartbeatSchema = z.object({
  enabled: z.boolean(),
  every: z.string().optional()
});

const workerProfileSchema = z.object({
  schemaVersion: z.literal(1),
  identity: z.object({
    displayName: z.string().nullable().optional(),
    emoji: z.string().nullable().optional(),
    theme: z.string().nullable().optional(),
    avatar: z.string().nullable().optional()
  }).optional(),
  employment: z.object({
    role: z.string().nullable().optional(),
    mission: z.string().nullable().optional(),
    behaviorInstructions: z.string().nullable().optional()
  }).optional(),
  operator: z.object({
    labels: z.array(z.string()).optional()
  }).optional()
});

const toolPolicySchema = z.object({
  profile: z.enum(["minimal", "coding", "messaging", "full"]).nullable().optional(),
  allow: z.array(z.string()).nullable().optional(),
  deny: z.array(z.string()).nullable().optional(),
  fs: z.object({
    workspaceOnly: z.boolean().optional()
  }).nullable().optional()
});

const sandboxSchema = z.object({
  mode: z.enum(["off", "non-main", "all"]).nullable().optional(),
  scope: z.enum(["session", "agent", "shared"]).nullable().optional(),
  workspaceAccess: z.enum(["none", "ro", "rw"]).nullable().optional()
});

const memorySearchSchema = z.object({
  enabled: z.boolean().nullable().optional(),
  sources: z.array(z.enum(["memory", "sessions"])).nullable().optional()
});

const createAgentSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  recoveryGeneration: z.number().int().min(1).optional(),
  modelId: z.string().optional(),
  name: z.string().optional(),
  emoji: z.string().optional(),
  theme: z.string().optional(),
  avatar: z.string().optional(),
  policy: agentPolicySchema.optional(),
  heartbeat: heartbeatSchema.optional(),
  channelIds: z.array(z.string()).optional(),
  skills: z.array(z.string()).optional(),
  tools: z.array(z.string()).optional(),
  guidedToolIds: z.array(z.string().max(100)).max(12).optional(),
  workerProfile: workerProfileSchema.optional(),
  toolPolicy: toolPolicySchema.nullable().optional(),
  sandbox: sandboxSchema.nullable().optional(),
  memorySearch: memorySearchSchema.nullable().optional()
});

const updateAgentSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().optional(),
  modelId: z.string().nullable().optional(),
  name: z.string().optional(),
  emoji: z.string().optional(),
  theme: z.string().optional(),
  avatar: z.string().optional(),
  policy: agentPolicySchema.optional(),
  heartbeat: heartbeatSchema.optional(),
  channelIds: z.array(z.string()).optional(),
  skills: z.array(z.string()).optional(),
  skillAssignments: z.array(z.string().trim().min(1).max(200)).max(300).optional(),
  tools: z.array(z.string()).optional(),
  toolAssignments: z.object({
    add: z.array(z.string().trim().regex(/^[a-z0-9_][a-z0-9_.:-]{0,199}$/i)).max(300),
    remove: z.array(z.string().trim().min(1).max(200)).max(300),
    profile: toolPolicySchema.shape.profile,
    deny: z.array(z.string().trim().regex(/^[a-z0-9_*.:-]{1,200}$/i)).max(300).optional(),
    denyAdd: z.array(z.string().trim().regex(/^[a-z0-9_*.:-]{1,200}$/i)).max(300).optional(),
    denyRemove: z.array(z.string().trim().regex(/^[a-z0-9_*.:-]{1,200}$/i)).max(300).optional()
  }).optional(),
  workerProfile: workerProfileSchema.optional(),
  toolPolicy: toolPolicySchema.nullable().optional(),
  sandbox: sandboxSchema.nullable().optional(),
  memorySearch: memorySearchSchema.nullable().optional()
}).refine((value) => (!value.toolAssignments && !value.skillAssignments) || Object.keys(value).length === 2, {
  message: "Save capability assignments separately from other agent settings."
});

const deleteAgentSchema = z.object({
  agentId: z.string().min(1),
  recoveryGeneration: z.number().int().min(1).optional()
});

export async function GET(request: Request) {
  const permission = await requireAgentOsProductPermission(request, "runtime.inspect");
  if ("response" in permission) return permission.response;
  const snapshot = await getMissionControlSnapshot();
  return NextResponse.json(redactSecrets({
    agents: snapshot.agents
  }));
}

export async function POST(request: Request) {
  const authorization = await requireAgentOsOpenClawPreflight(request, {
    operation: "agent.create",
    method: "agents.create",
    targetKind: "agent",
    securityClass: "privileged-mutation",
    executionPath: "gateway-or-verified-cli",
    productPermission: "agents.manage"
  });
  if ("response" in authorization) return authorization.response;

  let targetId: string | undefined;
  try {
    const { guidedToolIds, ...input } = createAgentSchema.parse(await request.json());
    targetId = input.id;
    await recordAgentOsAuditEvent({
      actor: authorization.actor,
      operation: "agent.create",
      targetKind: "agent",
      targetId,
      result: "started"
    }).catch(() => {});
    const guided = await validateGuidedToolIds(guidedToolIds ?? [], authorization.commandOptions);
    const authorizeWorkspaceKnowledge = canAgentOsActorUseProductPermission(authorization.actor, "workspace.manage")
      ? async () => {
          const knowledgeAuthorization = await requireAgentOsOpenClawPreflight(request, {
            operation: "workspace.knowledge.bind-on-hire",
            method: "config.patch",
            targetKind: "workspace",
            securityClass: "privileged-mutation",
            executionPath: "gateway-native",
            productPermission: "workspace.manage"
          });
          if ("response" in knowledgeAuthorization) throw new Error("Shared knowledge configuration was denied or unavailable.");
          return knowledgeAuthorization.commandOptions;
        }
      : undefined;
    const created = await createAgent(
      guided.length ? { ...input, tools: [...new Set([...(input.tools ?? []), ...guided])] } : input,
      authorization.commandOptions,
      authorizeWorkspaceKnowledge
    );
    await recordAgentOsAuditEvent({
      actor: authorization.actor,
      operation: "agent.create",
      targetKind: "agent",
      targetId: input.id,
      correlationId: created.operationId,
      result: auditResultForLifecycleOutcome(created.outcome)
    }).catch(() => {});
    return NextResponse.json(redactSecrets(created), { status: lifecycleHttpStatus(created.outcome, "error" in created ? created.error : undefined) });
  } catch (error) {
    await recordAgentOsAuditEvent({
      actor: authorization.actor,
      operation: "agent.create",
      targetKind: "agent",
      targetId,
      result: "failed"
    }).catch(() => {});
    return NextResponse.json(
      {
        error: formatAgentApiError("create", error)
      },
      { status: lifecycleErrorHttpStatus(error) }
    );
  }
}

export async function PATCH(request: Request) {
  const authorization = await requireAgentOsOpenClawPreflight(request, {
    operation: "agent.update",
    method: "agents.update",
    targetKind: "agent",
    securityClass: "privileged-mutation",
    executionPath: "gateway-or-verified-cli",
    productPermission: "agents.manage"
  });
  if ("response" in authorization) return authorization.response;

  try {
    const input = updateAgentSchema.parse(await request.json());
    const updated = await updateAgent(input, authorization.commandOptions);
    await recordAgentOsAuditEvent({
      actor: authorization.actor,
      operation: "agent.update",
      targetKind: "agent",
      targetId: input.id,
      result: "succeeded"
    }).catch(() => {});
    return NextResponse.json(redactSecrets(updated));
  } catch (error) {
    await recordAgentOsAuditEvent({
      actor: authorization.actor,
      operation: "agent.update",
      targetKind: "agent",
      result: "failed"
    }).catch(() => {});
    return NextResponse.json(
      {
        error: formatAgentApiError("update", error)
      },
      { status: 400 }
    );
  }
}

export async function DELETE(request: Request) {
  const authorization = await requireAgentOsOpenClawPreflight(request, {
    operation: "agent.delete",
    method: "agents.delete",
    targetKind: "agent",
    securityClass: "privileged-mutation",
    executionPath: "gateway-or-verified-cli",
    productPermission: "agents.manage"
  });
  if ("response" in authorization) return authorization.response;

  let targetId: string | undefined;
  try {
    const input = deleteAgentSchema.parse(await request.json());
    targetId = input.agentId;
    await recordAgentOsAuditEvent({
      actor: authorization.actor,
      operation: "agent.delete",
      targetKind: "agent",
      targetId,
      result: "started"
    }).catch(() => {});
    const deleted = await deleteAgent(input, authorization.commandOptions);
    await recordAgentOsAuditEvent({
      actor: authorization.actor,
      operation: "agent.delete",
      targetKind: "agent",
      targetId: input.agentId,
      correlationId: deleted.operationId,
      result: auditResultForLifecycleOutcome(deleted.outcome)
    }).catch(() => {});
    return NextResponse.json(redactSecrets(deleted), { status: lifecycleHttpStatus(deleted.outcome, "error" in deleted ? deleted.error : undefined) });
  } catch (error) {
    await recordAgentOsAuditEvent({
      actor: authorization.actor,
      operation: "agent.delete",
      targetKind: "agent",
      targetId,
      result: "failed"
    }).catch(() => {});
    return NextResponse.json(
      {
        error: formatAgentApiError("delete", error)
      },
      { status: lifecycleErrorHttpStatus(error) }
    );
  }
}

function auditResultForLifecycleOutcome(outcome: "ready" | "partial" | "failed" | "unknown" | undefined) {
  return outcome === "partial" ? "partial" : outcome === "unknown" ? "unknown" : outcome === "failed" ? "failed" : "succeeded";
}

function lifecycleHttpStatus(
  outcome: "ready" | "partial" | "failed" | "unknown" | undefined,
  error?: { code: string; message: string }
) {
  if (outcome === "unknown") return 409;
  if (outcome !== "failed") return 200;
  return lifecycleErrorHttpStatus(error);
}

function lifecycleErrorHttpStatus(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  if (code === "lifecycle-operation-busy" || code === "lifecycle-operation-revision-conflict" || code.endsWith("-conflict")) {
    return 409;
  }
  if (code.endsWith("-auth") || code.endsWith("-scope-limited")) return 403;
  if (code.endsWith("-rate-limited")) return 429;
  return 400;
}

function formatAgentApiError(
  action: "create" | "update" | "delete",
  error: unknown
) {
  const message = error instanceof Error ? redactSecretText(error.message) : "";

  if (/Config path not found:\s*agents\.list/i.test(message)) {
    return "OpenClaw is still initializing the agent registry for this workspace. Please try again in a moment.";
  }

  if (/Agent was not found\./i.test(message)) {
    return "That agent no longer exists in the current workspace.";
  }

  if (
    /OpenClaw (?:CLI|Gateway|runtime|model setup|system setup)|Agent creation is blocked|Choose a ready model|Workspace was not found|already exists|No API key found|Auth store|Configure auth|Unknown model|provider auth|OAuth token refresh failed/i.test(message)
  ) {
    return message;
  }

  if (/OpenClaw command failed with exit code \d+:/i.test(message)) {
    const detail = message.replace(/^OpenClaw command failed with exit code \d+:\s*/i, "").trim();

    return action === "delete"
      ? detail
        ? `OpenClaw could not delete the agent right now. ${detail}`
        : "OpenClaw could not delete the agent right now. Please try again."
      : action === "create"
        ? detail
          ? `OpenClaw could not create the agent right now. ${detail}`
          : "OpenClaw could not create the agent right now. Please try again."
        : detail
          ? `OpenClaw could not update the agent right now. ${detail}`
          : "OpenClaw could not update the agent right now. Please try again.";
  }

  if (message) {
    return action === "delete"
      ? `OpenClaw could not delete the agent right now. ${message}`
      : action === "create"
        ? `OpenClaw could not create the agent right now. ${message}`
        : `OpenClaw could not update the agent right now. ${message}`;
  }

  return action === "delete"
    ? "OpenClaw could not delete the agent right now. Please try again."
    : action === "create"
      ? "OpenClaw could not create the agent right now. Please try again."
      : "OpenClaw could not update the agent right now. Please try again.";
}
