import { NextResponse } from "next/server";
import { z } from "zod";

import {
  addModelManagementCatalogEntries,
  logoutModelProvider,
  readModelManagementState,
  setModelManagementDefault,
  setModelManagementFallbacks,
  setModelManagementPolicy
} from "@/lib/openclaw/application/model-management-service";
import { recoverOpenAiCredentialAuthority } from "@/lib/openclaw/application/credential-recovery-service";
import {
  advanceModelSetupWizardSession,
  cancelModelSetupWizardSession,
  readModelSetupWizardStatus,
  startModelSetupWizard,
  startSavedChatGptSignIn
} from "@/lib/openclaw/application/model-setup-wizard-service";
import {
  persistOpenClawExplicitProviderConfig,
  replaceOpenClawProviderCredential,
  readOpenClawExplicitProviderConfig,
  updateOpenClawProviderSettings
} from "@/lib/openclaw/application/model-provider-state-service";
import { disconnectModelProvider, inspectModelProviderDisconnect } from "@/lib/openclaw/application/model-provider-disconnect-service";
import { isBuiltInAddModelsProviderId } from "@/lib/openclaw/model-provider-registry";
import type { ModelManagementSnapshot } from "@/lib/openclaw/domains/model-management";
import { redactErrorMessage, redactSecrets } from "@/lib/security/redaction";
import {
  canAgentOsActorUseProductPermission,
  requireOwnerProductPermission,
  requireAgentOsProductPermission
} from "@/lib/security/agentos-product-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const viewSchema = z.enum(["default", "configured", "provider-config", "all"]);
const providerIdSchema = z.string().trim().min(2).max(63).regex(/^[a-z0-9][a-z0-9_-]{1,62}$/);
const modelRefSchema = z.string().trim().min(1).max(512);
const customApiSchema = z.enum(["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]);
const activationKindSchema = z.string().trim().min(1).max(256).refine(
  (value) => [
    "existing-model",
    "openai-api-key",
    "anthropic-api-key",
    "claude-cli",
    "codex-cli",
    "gemini-cli",
    "api-key"
  ].includes(value) || /^provider-auto:.+$/.test(value),
  "OpenClaw does not support this activation kind."
);

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add-models"), agentId: z.string().trim().min(1).max(128).optional(), provider: providerIdSchema, modelIds: z.array(modelRefSchema).min(1).max(32) }),
  z.object({ action: z.literal("set-default"), modelId: modelRefSchema }),
  z.object({ action: z.literal("set-fallbacks"), modelIds: z.array(modelRefSchema).max(32) }),
  z.object({ action: z.literal("set-policy"), allow: z.array(modelRefSchema).max(128).nullable() }),
  z.object({
    action: z.literal("logout"),
    provider: providerIdSchema,
    profileIds: z.array(z.string().trim().min(1).max(256)).max(32).optional(),
    agentId: z.string().trim().min(1).max(128).optional()
  }),
  z.object({
    action: z.literal("activate-api-key"),
    authChoice: z.string().trim().min(1).max(256),
    apiKey: z.string().min(1).max(4096),
    modelRef: modelRefSchema.optional(),
    agentId: z.string().trim().min(1).max(128).optional()
  }),
  z.object({
    action: z.literal("start-auth"),
    authChoice: z.string().trim().min(1).max(256),
    agentId: z.string().trim().min(1).max(128).optional(),
    workspace: z.string().trim().min(1).max(2048).optional()
  }),
  z.object({
    action: z.literal("start-prepare"),
    authChoice: z.string().trim().min(1).max(256),
    agentId: z.string().trim().min(1).max(128).optional(),
    workspace: z.string().trim().min(1).max(2048).optional()
  }),
  z.object({
    action: z.literal("start-activation"),
    kind: activationKindSchema,
    authChoice: z.string().trim().min(1).max(256).optional(),
    apiKey: z.string().min(1).max(4096).optional(),
    modelRef: modelRefSchema.optional(),
    agentId: z.string().trim().min(1).max(128).optional(),
    workspace: z.string().trim().min(1).max(2048).optional()
  }),
  z.object({
    action: z.literal("resume-chatgpt-sign-in"),
    profileId: z.string().trim().min(1).max(256),
    agentId: z.string().trim().min(1).max(128).optional()
  }),
  z.object({
    action: z.literal("wizard-next"),
    sessionId: z.string().trim().min(1).max(256),
    answer: z.object({ stepId: z.string().trim().min(1).max(256), value: z.unknown().optional() }).optional()
  }),
  z.object({ action: z.literal("wizard-cancel"), sessionId: z.string().trim().min(1).max(256) }),
  z.object({ action: z.literal("wizard-status"), sessionId: z.string().trim().min(1).max(256) }),
  z.object({ action: z.literal("update-custom-provider"), provider: providerIdSchema, endpoint: z.string().url().max(2048), api: customApiSchema.optional() }),
  z.object({ action: z.literal("replace-custom-credential"), provider: providerIdSchema, apiKey: z.string().trim().min(1).max(4096) }),
  z.object({ action: z.literal("inspect-custom-provider-removal"), provider: providerIdSchema }),
  z.object({ action: z.literal("remove-custom-provider"), provider: providerIdSchema, confirmed: z.literal(true) }),
  z.object({
    action: z.literal("create-custom-provider"),
    providerId: providerIdSchema,
    baseUrl: z.string().url().max(2048),
    apiKey: z.string().min(1).max(4096),
    api: customApiSchema.optional(),
    models: z.array(z.object({
      id: modelRefSchema,
      name: z.string().trim().min(1).max(256).optional(),
      contextWindow: z.number().int().positive().nullable().optional(),
      maxTokens: z.number().int().positive().nullable().optional()
    })).max(128).optional()
  })
]);

export async function GET(request: Request) {
  const permission = await requireAgentOsProductPermission(request, "runtime.use");
  if ("response" in permission) return permission.response;

  const url = new URL(request.url);
  const view = viewSchema.catch("default").parse(url.searchParams.get("view") ?? "default");
  const includeSetup = url.searchParams.get("setup") === "1";
  const refresh = url.searchParams.get("refresh") === "1";
  const agentId = url.searchParams.get("agentId")?.trim() || undefined;
  const sessionKey = url.searchParams.get("sessionKey")?.trim() || undefined;
  const canManageSecrets = canAgentOsActorUseProductPermission(permission.actor, "secrets.manage");
  const headers = { "Cache-Control": "private, no-store" };
  if (!canManageSecrets && (includeSetup || refresh || sessionKey)) {
    return NextResponse.json({
      error: "Provider accounts and session-specific model settings require an authorized operator."
    }, { status: 403, headers });
  }

  try {
    const state = await readModelManagementState({ view, includeSetup, refresh, agentId, sessionKey });
    return NextResponse.json(presentManagementState(state, permission.actor), { status: 200, headers });
  } catch (error) {
    return NextResponse.json(
      { error: redactErrorMessage(error, "OpenClaw model management is temporarily unavailable.") },
      { status: 503, headers }
    );
  }
}

export async function POST(request: Request) {
  const rawAction = await request.clone().json().catch(() => null) as { action?: unknown } | null;
  const requiredPermission = (["add-models", "set-default", "set-fallbacks", "set-policy"] as const).includes(
    rawAction?.action as "add-models" | "set-default" | "set-fallbacks" | "set-policy"
  )
    ? ("models.manage" as const)
    : ("secrets.manage" as const);
  const permission = await requireAgentOsProductPermission(request, requiredPermission);
  if ("response" in permission) return permission.response;

  let input: z.infer<typeof actionSchema>;
  try {
    input = actionSchema.parse(await request.json());
  } catch (error) {
    return NextResponse.json(
      { error: redactErrorMessage(error, "A valid model management action is required.") },
      { status: 400 }
    );
  }

  try {
    const recoverCredentials = (agentId?: string) => recoverOpenAiCredentialAuthority(request, permission.actor.actorId, agentId);
    let message = "OpenClaw model settings updated.";
    switch (input.action) {
      case "add-models":
        await addModelManagementCatalogEntries(input.provider, input.modelIds, input.agentId);
        message = "Models added to OpenClaw.";
        break;
      case "set-default":
        await setModelManagementDefault(input.modelId);
        message = "Default model updated.";
        break;
      case "set-fallbacks":
        await setModelManagementFallbacks(input.modelIds);
        message = input.modelIds.length ? "Fallback order updated." : "Fallbacks cleared.";
        break;
      case "set-policy":
        await setModelManagementPolicy(input.allow);
        message = input.allow?.length ? "Model access policy updated." : "All models are allowed.";
        break;
      case "logout":
        await logoutModelProvider(input.provider, input.profileIds, input.agentId);
        message = "Provider connection removed.";
        break;
      case "activate-api-key":
        {
          const { sessionId, wizard } = await startModelSetupWizard({
            actorId: permission.actor.actorId,
            method: "openclaw.setup.activate.start",
            kind: "api-key",
            authChoice: input.authChoice,
            apiKey: input.apiKey,
            modelRef: input.modelRef,
            agentId: input.agentId,
            signal: request.signal
          });
          return NextResponse.json(redactSecrets({ ok: true, message: "OpenClaw provider activation started.", sessionId, wizard }), { status: 200 });
        }
      case "start-auth": {
        const { sessionId, wizard } = await startModelSetupWizard({
          actorId: permission.actor.actorId,
          method: "openclaw.setup.auth.start",
          authChoice: input.authChoice,
          presentDeviceCodes: true,
          nativeOnly: input.authChoice === "openai-token-sharing",
          recoverCredentials,
          agentId: input.agentId,
          workspace: input.workspace,
          signal: request.signal
        });
        return NextResponse.json(redactSecrets({ ok: true, message: "OpenClaw sign-in started.", sessionId, wizard }), { status: 200 });
      }
      case "start-prepare": {
        const { sessionId, wizard } = await startModelSetupWizard({
          actorId: permission.actor.actorId,
          method: "openclaw.setup.prepare.start",
          authChoice: input.authChoice,
          agentId: input.agentId,
          workspace: input.workspace,
          signal: request.signal
        });
        return NextResponse.json(redactSecrets({ ok: true, message: "OpenClaw model preparation started.", sessionId, wizard }), { status: 200 });
      }
      case "start-activation": {
        const { sessionId, wizard } = await startModelSetupWizard({
          actorId: permission.actor.actorId,
          method: "openclaw.setup.activate.start",
          kind: input.kind,
          authChoice: input.authChoice,
          apiKey: input.apiKey,
          modelRef: input.modelRef,
          agentId: input.agentId,
          workspace: input.workspace,
          signal: request.signal
        });
        return NextResponse.json(redactSecrets({ ok: true, message: "OpenClaw model activation started.", sessionId, wizard }), { status: 200 });
      }
      case "resume-chatgpt-sign-in": {
        const wizard = await startSavedChatGptSignIn({ recoverCredentials, profileId: input.profileId, actorId: permission.actor.actorId,
          agentId: input.agentId, signal: request.signal });
        return NextResponse.json(redactSecrets(wizard), { headers: { "Cache-Control": "private, no-store" } });
      }
      case "wizard-next": {
        const wizard = await advanceModelSetupWizardSession(input.sessionId, input.answer, request.signal, permission.actor.actorId, recoverCredentials);
        return NextResponse.json(redactSecrets({ ok: true, message: "OpenClaw setup advanced.", sessionId: input.sessionId, wizard }), { status: 200 });
      }
      case "wizard-status": {
        const status = await readModelSetupWizardStatus(input.sessionId, permission.actor.actorId);
        return NextResponse.json(redactSecrets({ ok: true, sessionId: input.sessionId, status }), { status: 200 });
      }
      case "wizard-cancel": {
        const status = await cancelModelSetupWizardSession(input.sessionId, permission.actor.actorId);
        message = status.status === "cancelled" ? "OpenClaw provider setup cancelled." : "OpenClaw setup is no longer running.";
        break;
      }
      case "update-custom-provider":
        await requireCustomConnection(input.provider);
        await updateOpenClawProviderSettings(input.provider, { endpoint: input.endpoint, api: input.api });
        message = "Provider settings saved in OpenClaw.";
        break;
      case "replace-custom-credential":
        await requireCustomConnection(input.provider);
        await replaceOpenClawProviderCredential(input.provider, input.apiKey);
        message = "Provider credential saved in OpenClaw.";
        break;
      case "inspect-custom-provider-removal": {
        await requireCustomConnection(input.provider);
        const impact = await inspectModelProviderDisconnect(input.provider);
        return NextResponse.json(redactSecrets({
          impact: {
            blockedReason: impact.blockedReason,
            modelCount: impact.providerModelIds.length,
            employeeCount: impact.affectedAgents.length,
            defaultModelAffected: impact.defaultModelAffected,
            replacementModel: impact.replacementModelId
          }
        }), { headers: { "Cache-Control": "private, no-store" } });
      }
      case "remove-custom-provider":
        await requireCustomConnection(input.provider);
        await disconnectModelProvider(input.provider);
        message = "Custom provider removed from OpenClaw.";
        break;
      case "create-custom-provider":
        if (isBuiltInAddModelsProviderId(input.providerId) || await readOpenClawExplicitProviderConfig(input.providerId)) {
          throw new Error("This provider ID is already in use. Open the existing provider to manage it.");
        }
        await persistOpenClawExplicitProviderConfig(input.providerId, {
          baseUrl: input.baseUrl,
          apiKey: input.apiKey,
          api: input.api,
          models: input.models
        });
        message = "Custom provider saved in OpenClaw.";
        break;
    }

    const canManageSecrets = canAgentOsActorUseProductPermission(permission.actor, "secrets.manage");
    const state = await readModelManagementState({ includeSetup: canManageSecrets, refresh: true });
    return NextResponse.json({ ok: true, message, state: presentManagementState(state, permission.actor) });
  } catch (error) {
    return NextResponse.json(
      { error: redactErrorMessage(error, "OpenClaw could not complete this model management action.") },
      { status: 500 }
    );
  }
}

async function requireCustomConnection(provider: string) {
  if (isBuiltInAddModelsProviderId(provider) || !await readOpenClawExplicitProviderConfig(provider)) {
    throw new Error("OpenClaw has not configured this custom provider.");
  }
}

function presentManagementState(state: ModelManagementSnapshot, actor: Parameters<typeof canAgentOsActorUseProductPermission>[0]) {
  const canManageSecrets = canAgentOsActorUseProductPermission(actor, "secrets.manage");
  const canManageModels = canAgentOsActorUseProductPermission(actor, "models.manage");
  const canSetDefaultAgent = requireOwnerProductPermission(actor, "gateway.manage");
  const { defaultAgent, ...catalog } = state;
  return redactSecrets({
    ...(canManageSecrets ? catalog : {
      checkedAt: state.checkedAt,
      models: state.models,
      selection: state.selection,
      ...(canManageModels ? { defaultModel: state.defaultModel, fallbackModels: state.fallbackModels, modelPolicy: state.modelPolicy } : {}),
      diagnostics: { catalogWarning: state.diagnostics.catalogWarning }
    }),
    ...(canSetDefaultAgent && defaultAgent ? { defaultAgent } : {}),
    permissions: {
      canManageModels,
      canManageSecrets,
      canManageAgentModels: canAgentOsActorUseProductPermission(actor, "agents.manage"),
      canSetDefaultAgent
    }
  });
}
