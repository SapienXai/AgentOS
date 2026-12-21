import { NextResponse } from "next/server";
import { z } from "zod";

import { clearMissionControlCaches, getMissionControlSnapshot, updateAgent } from "@/lib/agentos/control-plane";
import {
  chatHistoryPartId,
  formatChatToolActivity,
  emptyAgentChatResponseMessage,
  extractAgentChatEmptyResponseDiagnosticText,
  extractAssistantTextFromAgentChatStreamLine,
  extractAgentChatMessagesFromSessionHistory,
  readChatExecution,
  recoverStreamedAgentChatResponse,
  resolveAgentChatContextFailureMessage,
  resolveAgentChatRuntimeFailureMessage,
  sanitizeAgentChatVisibleText
} from "@/lib/openclaw/agent-chat-response";
import { isChatChildChange, readChatDelegation } from "@/lib/openclaw/domains/agent-chat-delegation";
import { chatQueueCommand, readChatQueue } from "@/lib/openclaw/domains/agent-chat-queue";
import { extractDirectAgentRenameName } from "@/lib/openclaw/chat-actions";
import { directChatAttachmentBytes, directChatAttachmentCount, directChatAttachmentTypes } from "@/lib/openclaw/chat-attachments";
import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { recoverChatCredentialAuthority } from "@/lib/openclaw/application/credential-recovery-service";
import { findNativeTurnModel } from "@/lib/openclaw/application/model-auth-service";
import { readKnownAgentChatModelIssue } from "@/lib/openclaw/application/model-provider-state-service";
import { refreshWorkspaceManagerPolicy } from "@/lib/openclaw/application/workspace-manager-policy-service";
import { inspectWorkspaceDeliverable, readWorkspaceDeliverable } from "@/lib/openclaw/application/workspace-file-service";
import { isWorkspaceManager } from "@/lib/openclaw/domains/workspace-manager";
import { isOpenAiBackedModel } from "@/lib/openclaw/domains/model-provider-connection";
import {
  buildDirectAgentChatSessionKey,
  directAgentChatSubmissionId,
  readDirectAgentChatSubmissionId
} from "@/lib/openclaw/domains/agent-chat-sessions";
import { persistRuntimeSmokeTest } from "@/lib/openclaw/domains/control-plane-settings";
import { stringifyCommandFailure } from "@/lib/openclaw/command-failure";
import { isOpenAiAuthFailure } from "@/lib/openclaw/model-auth-errors";
import { resolveOpenClawRuntimeFailureMessage } from "@/lib/openclaw/runtime-compatibility";
import { resolveOpenClawModelReadinessIssue } from "@/lib/openclaw/readiness";
import type { StatusPayload } from "@/lib/openclaw/client/types";
import { normalizeGatewayToolEvent } from "@/lib/openclaw/client/native-ws-gateway-mappers";
import { classifyNativeMutationError } from "@/lib/openclaw/client/native-ws-gateway-errors";
import { redactErrorMessage, redactSecretText, redactSecrets } from "@/lib/security/redaction";
import { requireAgentOsOpenClawPreflight } from "@/lib/security/agentos-openclaw-request";
import { canAgentOsActorUseProductPermission, requireAgentOsProductPermission } from "@/lib/security/agentos-product-authorization";
import type { MissionDispatchStatus, MissionResponse } from "@/lib/agentos/contracts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const conversationSchema = z.string().uuid().transform((value) => value.toLowerCase()).optional();
const nativeIdSchema = z.string().trim().min(1).max(240);
const stopSchema = z.object({
  conversationId: conversationSchema,
  runId: z.string().trim().min(1).max(256)
}).strict();
const archiveSchema = z.object({
  action: z.literal("set-archived"),
  conversationId: z.string().uuid().transform((value) => value.toLowerCase()),
  sessionId: nativeIdSchema,
  archived: z.boolean()
}).strict();
const queueActionSchema = z.discriminatedUnion("action", [
  stopSchema.extend({ action: z.enum(["steer", "retry-steer", "remove"]), sessionId: nativeIdSchema }),
  z.object({
    action: z.literal("dismiss"),
    conversationId: conversationSchema,
    sessionId: nativeIdSchema,
    inputId: z.string().trim().min(1).max(256)
  }).strict()
]);

const chatSchema = z.object({
  conversationId: conversationSchema,
  message: z.string().trim().min(1),
  rawMessage: z.string().trim().min(1).optional(),
  queueMode: z.enum(["followup", "steer"]).default("followup"),
  attachments: z.array(z.object({
    mimeType: z.enum(directChatAttachmentTypes),
    fileName: z.string().trim().min(1).max(160).refine((value) =>
      !value.includes("/") && !value.includes("\\") && Array.from(value).every((character) => character.charCodeAt(0) > 31)),
    origin: z.literal("file"),
    content: z.string().min(4).max(Math.ceil(directChatAttachmentBytes / 3) * 4)
      .refine((value) => value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value) &&
        Buffer.byteLength(value, "base64") <= directChatAttachmentBytes)
  }).strict()).max(directChatAttachmentCount).optional(),
  thinking: z.enum(["off", "minimal", "low", "medium", "high"]).optional(),
  idempotencyKey: z.string().trim().min(1).max(180).optional()
});

type AgentChatPayloadEntry = {
  text?: string;
  content?: string;
  mediaUrl?: string | null;
};

type AgentChatPayloadResult = {
  payloads?: AgentChatPayloadEntry[];
  meta?: Record<string, unknown>;
  summary?: string;
  stopReason?: string | null;
};

type AgentChatCommandPayload = {
  credentialAuthorityUnavailable?: true;
  runId?: string | null;
  sessionKey?: string | null;
  sessionId?: string | null;
  runStarted?: boolean;
  messageSeq?: number | null;
  idempotencyKey?: string | null;
  status?: string;
  summary?: string;
  payloads?: AgentChatPayloadEntry[];
  meta?: Record<string, unknown>;
  stopReason?: string | null;
  result?: AgentChatPayloadResult;
};

type AgentChatStreamEvent =
  | { type: "cancelled" }
  | { type: "settled" }
  | {
      type: "admitted";
      runId: string;
    }
  | {
      type: "status";
      message: string;
    }
  | {
      type: "assistant";
      text: string;
    }
  | {
      type: "done";
      ok: boolean;
      message: string;
      response?: MissionResponse;
    };

type RehydratedAgentChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: number;
  status: "sent";
  runId?: string | null;
  submissionId?: string | null;
  messageSeq?: number | null;
  phase?: "commentary" | "final";
  segmentId?: string;
  deliverables?: Array<{ path: string; href: string }>;
};

const chatDeliverableLimit = 1_048_576;

function chatDeliverablePaths(text: string) {
  return [...new Set(text.match(/\bdeliverables\/(?:[\w-]+\/)*[\w-]+\.(?:md|csv|txt)\b/giu) ?? [])].slice(0, 4);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ agentId: string }> }
) {
  const permission = await requireAgentOsProductPermission(request, "agents.chat");
  if ("response" in permission) return permission.response;

  try {
    const params = await Promise.resolve(context.params);
    const agentId = params.agentId.trim();

    if (!agentId) {
      return NextResponse.json({ error: "Agent id is required." }, { status: 400 });
    }

    const url = new URL(request.url);
    const catalog = url.searchParams.get("conversations") === "1";
    const watch = url.searchParams.get("watch") === "1";
    const queueOnly = url.searchParams.get("queue") === "1";
    const authorizeRead = (method: "sessions.list" | "sessions.messages.subscribe" | "chat.history") =>
      requireAgentOsOpenClawPreflight(request, {
        operation: "agent.chat.read",
        method,
        targetKind: "agent-session",
        targetId: agentId,
        securityClass: "read",
        requireNativeIdentity: true,
        productPermission: "agents.chat"
      });
    const authorization = await authorizeRead(catalog ? "sessions.list" : watch ? "sessions.messages.subscribe" : "chat.history");
    if ("response" in authorization) {
      if (watch && authorization.response.status === 503) {
        return new Response("retry: 5000\n\n", {
          headers: { "Content-Type": "text/event-stream", "Cache-Control": "private, no-store" }
        });
      }
      return authorization.response;
    }
    if (authorization.actor.actorId !== permission.actor.actorId) {
      return NextResponse.json({ error: "The active operator changed. Reopen the conversation." }, { status: 403 });
    }

    const agent = await readDirectChatAgent(agentId, request.signal);

    if (!agent) {
      return NextResponse.json({ error: "Agent could not be found." }, { status: 404 });
    }

    const headers = { "Cache-Control": "private, no-store" };
    if (catalog) {
      const prefix = `${buildDirectAgentChatSessionKey(agent, permission.actor.actorId)}:`;
      const { sessions } = await getOpenClawAdapter().listSessions(
        { search: prefix, agentId, limit: 50, archived: "all" },
        { timeoutMs: 5_000, signal: request.signal, allowCliFallback: false }
      );
      const conversations = sessions.flatMap(({ key, updatedAt, archived }) => {
        if (!key?.startsWith(prefix)) return [];
        const id = conversationSchema.safeParse(key.slice(prefix.length));
        return id.success && id.data ? [{ id: id.data, updatedAt: updatedAt ?? null, archived: archived === true }] : [];
      });
      return NextResponse.json({ conversations }, { headers });
    }
    const conversation = conversationSchema.safeParse(url.searchParams.get("conversation") ?? undefined);
    if (!conversation.success) {
      return NextResponse.json({ error: "Invalid conversation id." }, { status: 400 });
    }
    const sessionKey = buildDirectAgentChatSessionKey(agent, permission.actor.actorId, conversation.data);
    if (watch) return streamAgentChatInvalidations(request, sessionKey, permission.actor.actorId);
    const cursor = z.string().trim().min(1).max(4096).optional().safeParse(url.searchParams.get("before") ?? undefined);
    if (!cursor.success) return NextResponse.json({ error: "Invalid conversation history cursor." }, { status: 400 });
    const history = await getOpenClawAdapter().getSessionHistory(
      { sessionKey, limit: queueOnly ? 20 : cursor.data ? 60 : 120, cursor: cursor.data },
      { timeoutMs: 5_000, signal: request.signal, allowCliFallback: false }
    );
    const sessionId = typeof history.sessionId === "string" ? history.sessionId : null;
    const execution = readChatExecution(history, sessionKey);
    const pendingInputs = readChatQueue(history.pendingInputs);
    const delegation = cursor.data || url.searchParams.has("deliverable") ? undefined : await readChatDelegation(history, sessionKey, async input => {
      const access = await authorizeRead("sessions.list");
      if ("response" in access || access.actor.actorId !== permission.actor.actorId) {
        throw new Error("Delegated work is unavailable.");
      }
      return getOpenClawAdapter().listSessions(input, {
        timeoutMs: 3_000, signal: request.signal, allowCliFallback: false
      });
    });
    if (queueOnly) return NextResponse.json(redactSecrets({ sessionId, pendingInputs, execution, delegation }), { headers });
    const messages: RehydratedAgentChatMessage[] = extractAgentChatMessagesFromSessionHistory(history)
      .map((message, index) => ({
        id: chatHistoryPartId(`openclaw-history:${sessionId ?? sessionKey}:${message.messageSeq ?? message.id}`, message),
        role: message.role,
        phase: message.phase,
        segmentId: message.segmentId,
        runId: message.runId,
        text: message.text,
        createdAt: normalizeAgentChatMessageTimestamp(message.timestamp, index),
        status: "sent",
        submissionId: readDirectAgentChatSubmissionId(sessionKey, message.idempotencyKey),
        messageSeq: message.messageSeq
      }));
    const deliverable = url.searchParams.get("deliverable");
    if (deliverable !== null && !isWorkspaceManager({ id: agent.id })) {
      return NextResponse.json({ error: "Deliverable unavailable." }, { status: 404, headers });
    }
    if (isWorkspaceManager({ id: agent.id })) {
      const mentioned = messages.flatMap((message) => message.role === "assistant"
        ? chatDeliverablePaths(message.text).map((path) => ({ message, path })) : []);
      if (deliverable !== null) {
        if (!mentioned.some(({ path }) => path === deliverable)) {
          return NextResponse.json({ error: "Deliverable unavailable in this conversation." }, { status: 404, headers });
        }
        const size = await inspectWorkspaceDeliverable(agent.workspaceId, deliverable);
        const bytes = size !== null && size <= chatDeliverableLimit ? await readWorkspaceDeliverable(agent.workspaceId, deliverable) : null;
        if (!bytes || bytes.length > chatDeliverableLimit) {
          return NextResponse.json({ error: "Deliverable unavailable." }, { status: 404, headers });
        }
        return new Response(redactSecretText(new TextDecoder().decode(bytes)), { headers: {
          ...headers, "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": `attachment; filename="${deliverable.split("/").at(-1)}"`,
          "X-Content-Type-Options": "nosniff"
        } });
      }
      const recent = [...new Map(mentioned.map((entry) => [entry.path, entry])).values()].reverse().slice(0, 8);
      for (const artifact of await Promise.all(recent.map(async ({ message, path }) => {
        const size = await inspectWorkspaceDeliverable(agent.workspaceId, path);
        if (size === null || size > chatDeliverableLimit) return null;
        const query = new URLSearchParams({ deliverable: path });
        if (conversation.data) query.set("conversation", conversation.data);
        if (cursor.data) query.set("before", cursor.data);
        return { message, path, href: `/api/agents/${encodeURIComponent(agentId)}/chat?${query}` };
      }))) {
        if (artifact) (artifact.message.deliverables ??= []).push({ path: artifact.path, href: artifact.href });
      }
    }
    return NextResponse.json(redactSecrets({
      agentId,
      sessionId,
      pendingInputs,
      execution,
      delegation,
      before: typeof history.olderCursor === "string" ? history.olderCursor : null,
      source: "openclaw-session",
      messages
    }), { headers });
  } catch (error) {
    return NextResponse.json(
      {
        error: redactErrorMessage(error, "OpenClaw chat history is unavailable.")
      },
      { status: 503, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ agentId: string }> }
) {
  const routeParams = await Promise.resolve(context.params);
  const agentId = routeParams.agentId.trim();

  if (!agentId) {
    return NextResponse.json({ error: "Agent id is required." }, { status: 400 });
  }

  const permission = await requireAgentOsProductPermission(request, "agents.chat");
  if ("response" in permission) return permission.response;

  try {
    const input = chatSchema.parse(await request.json());
    const agent = await readDirectChatAgent(agentId, request.signal);
    if (!agent) {
      return NextResponse.json({ error: "Agent could not be found." }, { status: 404 });
    }

    const sessionKey = buildDirectAgentChatSessionKey(agent, permission.actor.actorId, input.conversationId);
    const authorization = await requireAgentOsOpenClawPreflight(request, {
      operation: "agent.chat",
      method: "chat.send",
      params: { sessionKey },
      targetKind: "agent-session",
      targetId: agentId,
      securityClass: "privileged-mutation",
      executionPath: "gateway-native",
      productPermission: "agents.chat"
    });
    if ("response" in authorization) return authorization.response;
    if (authorization.actor.actorId !== permission.actor.actorId) {
      return NextResponse.json({ error: "The active operator changed. Reopen the conversation." }, { status: 403 });
    }

    const stream = new TransformStream();
    const writer = stream.writable.getWriter();
    const encoder = new TextEncoder();
    let writeChain = Promise.resolve();
    let closed = false;

    const send = (event: AgentChatStreamEvent) => {
      const safeEvent = redactSecrets(event);
      if (closed) {
        return Promise.resolve();
      }

      writeChain = writeChain
        .then(() => writer.write(encoder.encode(`${JSON.stringify(safeEvent)}\n`)))
        .catch(() => {});

      return writeChain;
    };

    const closeWriter = async () => {
      if (closed) {
        return;
      }

      closed = true;
      await writeChain;

      try {
        await writer.close();
      } catch {
        // The reader may already be gone.
      }
    };

    void (async () => {
      let latestAssistantText = "";
      let admittedRunId: string | undefined;
      let streamStdoutBuffer = "";
      const activeAgentModelId = agent.modelId;

      const emitAssistantText = async (value: string | null | undefined) => {
        const currentText = sanitizeAgentChatVisibleText(value);

        if (!currentText || currentText === latestAssistantText) {
          return;
        }

        latestAssistantText = currentText;
        await send({
          type: "assistant",
          text: currentText
        });
      };

      const handleCommandStdout = async (chunk: string) => {
        streamStdoutBuffer += chunk;
        const lines = streamStdoutBuffer.split(/\r?\n/);
        streamStdoutBuffer = lines.pop() ?? "";

        for (const line of lines) {
          await emitAssistantText(extractAssistantTextFromAgentChatStreamLine(line));
        }
      };

      try {
        await send({
          type: "status",
          message: "Starting agent turn..."
        });

        const operatorMessage = input.rawMessage ?? input.message;
        const directRename = input.queueMode === "followup" && !input.attachments?.length
          ? extractDirectAgentRenameName(operatorMessage)
          : null;
        const canManageAgents = canAgentOsActorUseProductPermission(authorization.actor, "agents.manage");
        if (directRename && canManageAgents) {
          const renameAuthorization = await requireAgentOsOpenClawPreflight(request, {
            operation: "agent.rename-from-chat",
            method: "agents.update",
            params: { agentId },
            targetKind: "agent",
            targetId: agentId,
            securityClass: "privileged-mutation",
            executionPath: "gateway-native",
            productPermission: "agents.manage"
          });
          if ("response" in renameAuthorization || renameAuthorization.actor.actorId !== authorization.actor.actorId) {
            await send({ type: "done", ok: false, message: "OpenClaw authorization is required to rename this agent." });
            return;
          }
          await updateAgent({
            id: agentId,
            name: directRename
          }, { ...renameAuthorization.commandOptions, allowCliFallback: false });
          clearMissionControlCaches();

          const summary = `Renamed agent to ${directRename}.`;
          const response: MissionResponse = {
            runId: null,
            agentId,
            status: "completed",
            summary,
            payloads: [{ text: summary, mediaUrl: null }],
            meta: { missionControlAction: { type: "rename_agent", name: directRename, applied: true } }
          };

          await send({
            type: "done",
            ok: true,
            message: response.summary,
            response
          });
          return;
        }

        if (!activeAgentModelId || isOpenAiBackedModel(activeAgentModelId)) {
          const readiness = await getMissionControlSnapshot({ includeHidden: true });
          const modelReadinessError = resolveOpenClawModelReadinessIssue(readiness, activeAgentModelId);
          const nativeTurnModel = modelReadinessError && activeAgentModelId
            ? await findNativeTurnModel(agentId, activeAgentModelId, { ...authorization.commandOptions, signal: request.signal })
            : false;
          if (modelReadinessError && !nativeTurnModel) {
            await send({
              type: "done",
              ok: false,
              message: `${modelReadinessError} Refresh Models to check availability.`
            });
            return;
          }
        }
        if (activeAgentModelId?.includes("gpt-6.2-sol")) {
          const gatewayInfo = await getOpenClawAdapter().getGatewaySurfacePort?.()
            .probeNativeGateway<StatusPayload>("status", {}, { timeoutMs: 5_000, signal: request.signal });
          const compatibilityIssue = await readKnownAgentChatModelIssue({
            agentId,
            modelId: activeAgentModelId,
            gatewayVersion: gatewayInfo?.runtimeVersion ?? gatewayInfo?.version
          });
          if (compatibilityIssue) {
            await send({ type: "done", ok: false, message: compatibilityIssue });
            return;
          }
        }

        await refreshWorkspaceManagerPolicy(agentId, agent.workspaceId).catch(() => {});
        request.signal.throwIfAborted();
        let connection: { client: object; connectionId: string | null } | undefined;
        const result: AgentChatCommandPayload = await getOpenClawAdapter().streamAgentTurn(
          {
            agentId,
            sessionKey,
            message: operatorMessage,
            thinking: input.thinking,
            queueMode: input.queueMode,
            attachments: input.attachments,
            idempotencyKey: input.idempotencyKey
              ? directAgentChatSubmissionId(sessionKey, input.idempotencyKey)
              : undefined
          },
          {
            onStdout: handleCommandStdout,
            onAdmission: (runId) => {
              connection = getOpenClawAdapter().getConnectionIdentity?.();
              admittedRunId = runId;
              void send({ type: "admitted", runId });
            },
            onToolStart: (name) => {
              void send({ type: "status", message: formatChatToolActivity(name, "running") });
            },
            onToolEnd: (name, failed) => {
              void send({ type: "status", message: formatChatToolActivity(name, failed ? "failed" : "completed") });
            }
          },
          {
            timeoutMs: 120_000,
            ...authorization.commandOptions,
            allowCliFallback: false
          }
        );
        if (streamStdoutBuffer.trim()) {
          await emitAssistantText(extractAssistantTextFromAgentChatStreamLine(streamStdoutBuffer));
        }
        if (result.status === "cancelled" || result.stopReason === "aborted" ||
            (result.status === "timeout" && result.summary === "aborted")) {
          await send({ type: "cancelled" });
          return;
        }
        if (admittedRunId && result.status &&
            ["accepted", "started", "queued", "in_flight", "timeout"].includes(result.status)) {
          // agent.wait can time out while an accepted turn is still executing.
          return;
        }

        if (result.credentialAuthorityUnavailable && result.status === "stalled" && admittedRunId &&
            result.runId === admittedRunId && !latestAssistantText && !result.payloads?.length && !result.result?.payloads?.length) {
          await send({ type: "status", message: "Checking the saved OpenAI connection with OpenClaw…" });
          const recovery = await recoverChatCredentialAuthority(request, authorization.actor.actorId, agentId, connection)
            .catch(() => "unverified" as const);
          clearMissionControlCaches();
          const messages = {
            verified: "OpenClaw verified the OpenAI connection. Your message was not resent. Send it again when ready.",
            busy: "OpenClaw is busy. Wait for active work to finish, then check the saved OpenAI account in Models.",
            cooldown: "Gateway recovery was recently requested. Wait a minute, then check OpenAI in Models.",
            "local-required": "Ask the owner to check OpenAI in Models on the Gateway computer.",
            unverified: "OpenClaw could not verify this agent’s OpenAI connection. Check Gateway health and Models before retrying."
          };
          await send({ type: "done", ok: false, message: messages[recovery] });
          return;
        }

        // agent.wait can confirm completion after a missed terminal chat event.
        // A fresh native history read reconciles the reply independently.
        if (result.status === "ok" && result.runId && !latestAssistantText &&
            !result.payloads?.length && !result.result?.payloads?.length) {
          await send({ type: "settled" });
          return;
        }

        let response = toAgentChatResponse(agentId, result);
        if (latestAssistantText && response.payloads.length === 0) {
          response = {
            ...response,
            summary: latestAssistantText,
            payloads: [
              {
                text: latestAssistantText,
                mediaUrl: null
              }
            ]
          };
        }
        response = recoverStreamedAgentChatResponse(response, latestAssistantText);
        const emptyResponseDiagnosticMessage = resolveEmptyAgentChatDiagnosticMessage(result, {
          modelId: activeAgentModelId
        });
        const contextFailure = [
          response.summary,
          ...response.payloads.map(({ text }) => text),
          emptyResponseDiagnosticMessage ?? ""
        ]
          .map(resolveAgentChatContextFailureMessage)
          .find(Boolean);
        if (contextFailure) {
          await send({ type: "done", ok: false, message: contextFailure });
          return;
        }

        response = recoverSilentOpenAiChatFailure(response, activeAgentModelId);
        if (isEmptyAgentChatResponse(response) || response.status !== "completed") {
          await send({
            type: "done",
            ok: false,
            message: emptyResponseDiagnosticMessage || response.summary || emptyAgentChatResponseMessage
          });
          return;
        }

        await send({
          type: "done",
          ok: true,
          message: response.summary,
          response
        });
      } catch (error) {
        if (request.signal.aborted) {
          return;
        }

        if (admittedRunId && classifyNativeMutationError(error).disposition === "ambiguous-outcome") {
          // End observation without declaring a runtime outcome. The client retains
          // the admission and reconciles through the scoped native conversation.
          return;
        }

        const rawFailure = redactSecretText(stringifyCommandFailure(error) || redactErrorMessage(error, ""));
        const agentRegistryFailureMessage = resolveGatewayAgentRegistryFailureMessage(rawFailure, agentId);
        const failureMessage =
          resolveOpenClawRuntimeFailureMessage(rawFailure, { modelId: activeAgentModelId }) ||
          agentRegistryFailureMessage ||
          resolveAgentChatRuntimeFailureMessage(rawFailure) ||
          (error instanceof Error
            ? redactSecretText(error.message)
            : "OpenClaw could not send the message right now. Please try again.");

        if (agentRegistryFailureMessage) {
          clearMissionControlCaches();
        }

        if (isOpenAiAuthFailure(rawFailure) || isOpenAiAuthFailure(failureMessage)) {
          await persistRuntimeSmokeTest({
            status: "failed",
            checkedAt: new Date().toISOString(),
            agentId,
            runId: null,
            summary: null,
            error: failureMessage
          }).catch(() => {});
          clearMissionControlCaches();
        }

        await send({
          type: "done",
          ok: false,
          message: failureMessage
        });
      } finally {
        await closeWriter();
      }
    })();

    return new Response(stream.readable, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store"
      }
    });
  } catch (error) {
    const invalidInput = error instanceof z.ZodError || error instanceof SyntaxError;
    return NextResponse.json(
      {
        error:
          redactErrorMessage(error, "OpenClaw could not send the message right now. Please try again.")
      },
      { status: invalidInput ? 400 : 503, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ agentId: string }> }) {
  const permission = await requireAgentOsProductPermission(request, "agents.chat");
  if ("response" in permission) return permission.response;

  const parsed = z.union([stopSchema, queueActionSchema, archiveSchema]).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "A valid conversation action is required." }, { status: 400 });
  const input = parsed.data;

  const { agentId } = await context.params;
  try {
    const agent = await readDirectChatAgent(agentId, request.signal);
    if (!agent) return NextResponse.json({ error: "Agent could not be found." }, { status: 404 });
    const sessionKey = buildDirectAgentChatSessionKey(agent, permission.actor.actorId, input.conversationId);
    const action = "action" in input ? input.action : "stop";
    const { method, params } = !("action" in input)
      ? { method: "sessions.abort", params: { key: sessionKey, runId: input.runId } }
      : input.action === "set-archived"
        ? { method: "sessions.patch", params: { key: sessionKey, expectedSessionId: input.sessionId, archived: input.archived, expectedArchived: !input.archived } }
        : chatQueueCommand(sessionKey, input);
    const authorization = await requireAgentOsOpenClawPreflight(request, {
      operation: `agent.chat.${action}`,
      method,
      params,
      targetKind: "agent-session",
      targetId: agentId,
      securityClass: "privileged-mutation",
      executionPath: "gateway-native",
      productPermission: "agents.chat"
    });
    if ("response" in authorization) return authorization.response;
    if (authorization.actor.actorId !== permission.actor.actorId) {
      return NextResponse.json({ error: "The active operator changed. Reopen the conversation." }, { status: 403 });
    }
    const adapter = getOpenClawAdapter();
    const options = { ...authorization.commandOptions, allowCliFallback: false, signal: request.signal };
    const headers = { "Cache-Control": "private, no-store" };
    if ("action" in input) {
      const result = await adapter.call<Record<string, unknown>>(method, params, options);
      if (input.action === "set-archived") {
        if (result.ok !== true) throw new Error("OpenClaw did not confirm the archive change.");
        return NextResponse.json({ archived: input.archived }, { headers });
      }
      if (input.action === "remove") {
        if (typeof result.aborted !== "boolean") throw new Error("OpenClaw did not confirm removal.");
        return NextResponse.json({ aborted: result.aborted }, { headers });
      }
      return NextResponse.json(redactSecrets({
        status: result.status, reason: result.reason, dismissedIds: result.dismissedIds
      }), { headers });
    }
    const result = await adapter.abortAgentTurn({ sessionKey, agentId, runId: input.runId }, options);
    return NextResponse.json({ aborted: result.status === "aborted" }, { headers });
  } catch (error) {
    return NextResponse.json({
      error: redactErrorMessage(error, "OpenClaw could not complete this conversation action.")
    }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
}

async function readDirectChatAgent(agentId: string, signal: AbortSignal) {
  const adapter = getOpenClawAdapter();
  if (!adapter.getGatewaySurfacePort?.().canProbeNativeGateway()) {
    throw new Error("Direct chat requires a native OpenClaw Gateway.");
  }
  const { agents } = await adapter.listAgents({
    signal,
    timeoutMs: 5_000,
    allowCliFallback: false
  });
  const agent = agents.find(({ id }) => id === agentId);
  if (!agent) return null;
  const workspace = agent.workspace?.trim();
  if (!workspace) throw new Error("OpenClaw did not expose the agent's workspace for direct chat.");
  return { id: agent.id, workspaceId: workspace, modelId: agent.model?.primary ?? null };
}

function streamAgentChatInvalidations(request: Request, sessionKey: string, actorId: string) {
  const encoder = new TextEncoder();
  const lifetime = AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]);
  let close: ((cancelled?: boolean) => void) | undefined;
  let pendingInvalidation = false;
  let flush: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let subscription: { close: () => void } | undefined;
      let closed = false;
      let checkingPermission = false;
      let pendingActivity: { runId: string; message: string } | undefined;
      flush = () => {
        if (closed || (!pendingInvalidation && !pendingActivity) || checkingPermission || (controller.desiredSize ?? 0) <= 0) return;
        checkingPermission = true;
        void requireAgentOsProductPermission(request, "agents.chat").then((permission) => {
          if (closed) return;
          if ("response" in permission || permission.actor.actorId !== actorId) {
            close?.();
            return;
          }
          if (pendingActivity) {
            controller.enqueue(encoder.encode(`event: activity\ndata: ${JSON.stringify(redactSecrets(pendingActivity))}\n\n`));
            pendingActivity = undefined;
          } else {
            pendingInvalidation = false;
            controller.enqueue(encoder.encode("event: history\ndata: {}\n\n"));
          }
        }).catch(() => close?.()).finally(() => {
          checkingPermission = false;
          flush?.();
        });
      };
      const invalidate = () => {
        pendingInvalidation = true;
        flush?.();
      };
      close = (cancelled = false) => {
        if (closed) return;
        closed = true;
        lifetime.removeEventListener("abort", onAbort);
        subscription?.close();
        if (!cancelled) controller.close();
      };
      const onAbort = () => close?.();
      if (lifetime.aborted) {
        close();
        return;
      }
      lifetime.addEventListener("abort", onAbort, { once: true });
      controller.enqueue(encoder.encode("retry: 5000\n\n"));
      try {
        subscription = await getOpenClawAdapter().subscribeNativeRuntimeEvents?.(
          { includeSessions: false, sessionKeys: [sessionKey] },
          {
            onEvent: ({ event, payload }) => {
              if (!isRecord(payload)) return;
              if (isChatChildChange(event, payload, sessionKey)) return invalidate();
              if (payload.sessionKey !== sessionKey && payload.key !== sessionKey) return;
              if (event === "agent" && payload.sessionKey === sessionKey && typeof payload.runId === "string") {
                const tool = normalizeGatewayToolEvent(payload);
                if (tool) {
                  pendingActivity = { runId: payload.runId, message: formatChatToolActivity(tool.name, tool.phase) };
                  flush?.();
                  return;
                }
              }
              // The POST carries tokens. Re-read native history on lifecycle changes, not every token.
              if (event === "session.message" || event === "sessions.changed" ||
                (event === "chat" && payload.state !== "delta") ||
                (event === "agent" && payload.stream === "lifecycle")) {
                invalidate();
              }
            },
            onGap: invalidate,
            onReconnected: invalidate
          },
          { signal: lifetime, timeoutMs: 5_000, allowCliFallback: false }
        );
        if (!subscription) {
          close();
        } else if (closed) {
          subscription.close();
        } else {
          invalidate();
        }
      } catch {
        close();
      }
    },
    pull() {
      flush?.();
    },
    cancel() {
      close?.(true);
    }
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no"
    }
  });
}

function normalizeAgentChatMessageTimestamp(value: string | number | null, index: number) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }

  return index;
}

function toAgentChatResponse(agentId: string, payload: AgentChatCommandPayload): MissionResponse {
  const resultPayload = resolveAgentChatResultPayload(payload);
  const payloads = Array.isArray(resultPayload.payloads)
    ? resultPayload.payloads
        .map((entry) => {
          return {
            text: sanitizeAgentChatVisibleText(resolveAgentChatEntryText(entry)),
            mediaUrl: typeof entry.mediaUrl === "string" || entry.mediaUrl === null ? entry.mediaUrl : null
          };
        })
        .filter((entry) => entry.text.length > 0)
    : [];
  const summaryText = sanitizeAgentChatVisibleText(
    typeof payload.summary === "string" ? payload.summary : resultPayload.summary
  );
  const text = summaryText || payloads.map((entry) => entry.text).join("\n\n");
  const status = normalizeStatus(resolveAgentChatStatus(payload, resultPayload));
  const meta = { ...resultPayload.meta };
  delete meta.missionControlAction;

  return {
    runId: typeof payload.runId === "string" && payload.runId.trim() ? payload.runId : null,
    agentId,
    status: text ? status : "stalled",
    summary: text || emptyAgentChatResponseMessage,
    payloads,
    meta: text ? meta : { ...meta, emptyAgentChatResponse: true, emptyAgentChatStatus: status }
  };
}

function isEmptyAgentChatResponse(response: MissionResponse) {
  return response.meta?.emptyAgentChatResponse === true;
}

function recoverSilentOpenAiChatFailure(response: MissionResponse, modelId?: string | null): MissionResponse {
  if (!modelId || !isOpenAiBackedModel(modelId) || response.status !== "stalled") {
    return response;
  }

  const responseText = [response.summary, ...response.payloads.map((entry) => entry.text)].join("\n\n");
  if (!/OpenClaw Gateway reported the chat stream failed before assistant text was available\./i.test(responseText)) {
    return response;
  }

  const message = [
    "OpenClaw reported the OpenAI chat stream failed before assistant text was available, but did not expose the provider error.",
    "Check the conversation for a completed response before retrying. Refresh Models to check account and model availability."
  ].join(" ");

  return {
    ...response,
    summary: message,
    payloads: [
      {
        text: message,
        mediaUrl: null
      }
    ]
  };
}

function resolveEmptyAgentChatDiagnosticMessage(
  payload: AgentChatCommandPayload,
  options: {
    modelId?: string | null;
  } = {}
) {
  const diagnosticText = extractAgentChatEmptyResponseDiagnosticText(payload);

  if (!diagnosticText) {
    return null;
  }

  return (
    resolveOpenClawRuntimeFailureMessage(diagnosticText, options) ||
    resolveAgentChatRuntimeFailureMessage(diagnosticText) ||
    `OpenClaw completed the chat turn without assistant text, but exposed this diagnostic: ${diagnosticText}`
  );
}

function normalizeStatus(value: string): MissionDispatchStatus {
  return value === "running" || value === "completed" || value === "stalled" || value === "cancelled"
    ? value
    : "completed";
}

function resolveAgentChatResultPayload(payload: AgentChatCommandPayload): AgentChatPayloadResult {
  return isRecord(payload.result) ? payload.result : payload;
}

function resolveAgentChatEntryText(entry: AgentChatPayloadEntry) {
  if (typeof entry.text === "string") {
    return entry.text;
  }

  if (typeof entry.content === "string") {
    return entry.content;
  }

  return "";
}

function resolveAgentChatStatus(payload: AgentChatCommandPayload, resultPayload: AgentChatPayloadResult) {
  if (typeof payload.status === "string") {
    return payload.status;
  }

  if (resultPayload.stopReason === "aborted") {
    return "cancelled";
  }

  if (resultPayload.stopReason === "error") {
    return "stalled";
  }

  return "completed";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}


function resolveGatewayAgentRegistryFailureMessage(output: string, agentId: string) {
  if (!isGatewayAgentRegistryMissingFailure(output, agentId)) {
    return null;
  }

  return `OpenClaw Gateway has not loaded agent "${agentId}" yet. AgentOS refreshed local state; restart the OpenClaw Gateway from System Setup or Settings, then retry chat.`;
}

function isGatewayAgentRegistryMissingFailure(output: string, agentId: string) {
  const normalized = output.replace(/\s+/g, " ").trim();

  if (!normalized || !/\bagent\b/i.test(normalized) || !/\bnot found\b/i.test(normalized)) {
    return false;
  }

  const escapedAgentId = escapeRegExp(agentId);
  return new RegExp(`\\bagent\\s+["'\`]?${escapedAgentId}["'\`]?\\s+not\\s+found\\b`, "i").test(normalized);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
