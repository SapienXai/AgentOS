import { createOpenClawGatewayClient } from "@/lib/openclaw/client/gateway-client-factory";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { OpenClawGatewayClient } from "@/lib/openclaw/client/types";
import { buildDirectAgentChatSessionKey, directAgentChatSubmissionId } from "@/lib/openclaw/domains/agent-chat-sessions";
import { readChatQueue, chatQueueCommand } from "@/lib/openclaw/domains/agent-chat-queue";
import { readChatDelegation } from "@/lib/openclaw/domains/agent-chat-delegation";
import { extractAgentChatMessagesFromSessionHistory as messages, readChatExecution } from "@/lib/openclaw/agent-chat-response";
import { createOpenClawRuntimeProviderFixture } from "../openclaw-runtime-provider-fixture";
import type { requiredChatOperations } from "./chat-certification-requirements";

export function createChatProvider() {
  return createOpenClawRuntimeProviderFixture({
    resolveResponse(prompt, messages) {
      const content = JSON.stringify(messages);
      if (content.includes("PROOF_UPDATE")) return { content: "DIRECTION_UPDATED" };
      if (prompt.includes("PROOF_CHANGE")) {
        if (content.includes("call_check")) return { content: "ORIGINAL_RESPONSE" };
        return { delayMs: 2600, toolCall: { id: "call_check", name: "read", arguments: { path: "AGENTS.md" } } };
      }
      if (prompt.includes("PROOF_STREAM")) return { content: "STREAM_PART_A STREAM_PART_B", chunkDelayMs: 1200 };
      if (prompt.includes("PROOF_NEXT")) return { content: "NEXT_RESPONSE" };
      if (prompt.includes("PROOF_PEER")) return { content: "PEER_RESPONSE", delayMs: 1500 };
      if (prompt.includes("PROOF_BUSY")) return { content: "ORIGINAL_RESPONSE", delayMs: 5500 };
    }
  });
}

async function until(label: string, test: () => Promise<boolean>, timeout = 25000) {
  const end = Date.now() + timeout;
  do {
    if (await test()) return;
    await delay(300);
  } while (Date.now() < end);
  throw new Error("No native evidence for " + label);
}

export async function proveNativeChat(
  client: OpenClawGatewayClient,
  provider: Awaited<ReturnType<typeof createChatProvider>>,
  pass: (operation: keyof typeof requiredChatOperations, reason: string) => void
) {
  const options = { allowCliFallback: false, timeoutMs: 12000 };
  const session = () => buildDirectAgentChatSessionKey({ id: "main", workspaceId: "proof" }, "operator", randomUUID());
  const history = (sessionKey: string) => client.getSessionHistory({ sessionKey, limit: 40 }, options);
  const turn = (sessionKey: string, message: string, queueMode?: "followup" | "steer") => ({
    agentId: "main", sessionKey, message, queueMode, thinking: "off" as const,
    idempotencyKey: directAgentChatSubmissionId(sessionKey, randomUUID())
  });
  const send = (input: ReturnType<typeof turn>) => client.runAgentTurn({ ...input, admissionOnly: true }, options);
  const count = async (key: string, text: string) => messages(await history(key)).filter(m => m.text.includes(text)).length;
  const key = session();
  const chunks: string[] = [];
  const input = turn(key, "PROOF_STREAM");
  const first = await client.streamAgentTurn(input, { onStdout: text => { chunks.push(text); } }, options);
  assert(first.runId, "No native admission");
  await until("turn persistence", async () => (await count(key, "STREAM_PART_B")) === 1);
  pass("run turn", "The official client persisted one loopback provider reply.");
  assert(provider.stats.streamingCompletionCount && chunks.some(c => c.includes("STREAM_PART") && !c.includes("PART_B")), "No partial stream");
  pass("stream turn", "AgentOS received a partial assistant delta before the persisted answer.");

  const calls = provider.stats.completionCount;
  await send(input);
  assert(client.injectChat);
  await client.injectChat({ sessionKey: key, message: "PROOF_NOTE" }, options);
  await until("injected note", async () => (await count(key, "PROOF_NOTE")) === 1);
  assert.equal(provider.stats.completionCount, calls, "A replay or note dispatched another turn");
  pass("inject", "One native transcript note with no additional inference.");

  const busy = async (k: string, prompt = "PROOF_BUSY") => {
    const before = provider.stats.completionCount;
    const result = await send(turn(k, prompt));
    assert(result.runId);
    await until("active provider", async () => provider.stats.completionCount > before && provider.stats.lastPrompt.includes(prompt) &&
      readChatExecution(await history(k), k).state === "running");
    return result.runId;
  };
  const q = session();
  const active = await busy(q);
  const queued = await send(turn(q, "PROOF_REMOVE", "followup"));
  assert(queued.runId && queued.runId !== active);
  await until("pending input", async () => Boolean(readChatQueue((await history(q)).pendingInputs)?.items.some(item =>
    item.runId === queued.runId && item.state === "queued")));
  const { sessionId } = await history(q);
  assert(typeof sessionId === "string");
  const remove = chatQueueCommand(q, { sessionId, runId: queued.runId, action: "remove" });
  const result = await client.call<{ aborted: boolean }>(remove.method, remove.params, options);
  assert(result.aborted);
  await until("withdrawn follow-up", async () => {
    const current = await history(q);
    return readChatExecution(current, q).state === "running" &&
      !readChatQueue(current.pendingInputs)?.items.some(item => item.runId === queued.runId && item.state === "queued");
  });
  pass("queue withdrawal", "Removing the exact follow-up left the initial turn active.");
  await client.call("sessions.abort", { key: q, runId: active }, options);
  await until("abort", async () => readChatExecution(await history(q), q).state === "cancelled");
  assert.equal(await count(q, "ORIGINAL_RESPONSE"), 0);
  pass("abort", "The targeted native run stopped before its delayed reply.");

  const s = session();
  await busy(s, "PROOF_CHANGE");
  await send(turn(s, "PROOF_UPDATE", "steer"));
  await until("steering", async () => (await count(s, "DIRECTION_UPDATED")) === 1);
  assert.equal(await count(s, "PROOF_UPDATE"), 1);
  assert.equal(await count(s, "ORIGINAL_RESPONSE"), 0, "Steering became a separate follow-up");
  pass("steer", "The Gateway received a steering input during an active turn and applied the update once.");

  const reload = session();
  const interrupted = createOpenClawGatewayClient();
  const pending = turn(reload, "PROOF_NEXT", "followup");
  const before = provider.stats.completionCount;
  try {
    await interrupted.runAgentTurn({ ...turn(reload, "PROOF_BUSY"), admissionOnly: true }, options);
    await until("first run before disconnect", async () => provider.stats.completionCount > before &&
      readChatExecution(await history(reload), reload).state === "running");
    await interrupted.runAgentTurn({ ...pending, admissionOnly: true }, options);
    assert.equal(interrupted.getDiagnostics?.().fallbackTotal, 0);
  } finally {
    await interrupted.close?.("simulate page disconnect");
  }
  await until("restored queue", async () => Boolean(readChatQueue((await history(reload)).pendingInputs)?.items.some(item =>
    item.state === "queued" && item.text.includes("PROOF_NEXT"))));
  await until("queued answer", async () => {
    const h = await history(reload);
    return readChatExecution(h, reload).state === "idle" && messages(h).some(m => m.text.includes("NEXT_RESPONSE"));
  });
  await send(pending);
  const replay = await history(reload);
  assert.equal(readChatExecution(replay, reload).state, "idle");
  const restored = messages(replay);
  for (const text of ["PROOF_BUSY", "ORIGINAL_RESPONSE", "PROOF_NEXT", "NEXT_RESPONSE"]) {
    assert.equal(restored.filter(m => m.text.includes(text)).length, 1, "Missing or repeated transcript entry");
  }
  assert.equal(provider.stats.completionCount, before + 2);
  pass("reconnect replay", "A second client recovered the queue and both replies. Replay preserved two inferences and one copy of each message.");

  const childKey = session();
  await send(turn(childKey, "WORKFORCE_ACCEPTANCE_DELEGATION"));
  const delegation = async () => readChatDelegation(await history(childKey), childKey, params => client.listSessions(params, options));
  await until("active child", async () => (await delegation())?.items.some(item => item.state === "running") === true);
  await until("completed child", async () => (await delegation())?.items.some(item => item.state === "completed") === true);
  pass("delegated work", "The parent projection exposed a running child and its terminal outcome.");
}

// Opt-in: only an explicitly named, already installed loopback model. No profile
// import, automatic download, external provider, operator data or model tools.
export async function proveLocalChat(client: OpenClawGatewayClient, model: string) {
  const options = { allowCliFallback: false, timeoutMs: 120000 };
  const sessionKey = buildDirectAgentChatSessionKey({ id: "localproof", workspaceId: "proof" }, "operator");
  const history = () => client.getSessionHistory({ sessionKey, limit: 20 }, options);
  const input = { agentId: "localproof", sessionKey, thinking: "off" as const };
  const chunks = new Set<string>();
  await client.streamAgentTurn({
    ...input, message: "In English, write ten short sentences about mountain hiking. Begin with Mountain."
  }, { onStdout: text => { chunks.add(text); } }, options);
  assert(chunks.size > 1, "Expected multiple assistant updates from the local model");
  const saved = await history();
  assert(saved.messages?.some(row => typeof row === "object" && row && "model" in row &&
    row.model === model && "provider" in row && row.provider === "localproof"), "Local model identity missing");
  assert(messages(saved).some(m => m.role === "assistant" && m.text.length > 60), "No persisted local response");

  let runId: string | undefined;
  let stop: Promise<unknown> | undefined;
  await client.streamAgentTurn({
    ...input, message: "List 100 hiking destinations. Include a short description for each one."
  }, {
    onAdmission: id => { runId = id; },
    onStdout: () => {
      if (!runId || stop) return;
      stop = client.call("sessions.abort", { key: sessionKey, runId }, options);
      void stop.catch(() => {});
    }
  }, options);
  assert(stop, "No live delta to interrupt");
  await stop;
  await until("local model cancellation", async () => readChatExecution(await history(), sessionKey).state === "cancelled");
  return chunks.size;
}
