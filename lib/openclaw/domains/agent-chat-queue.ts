import { z } from "zod";
import { extractAgentChatMessagesFromSessionHistory } from "@/lib/openclaw/agent-chat-response";

const id = z.string().trim().min(1).max(256);
const pageSchema = z.object({
  total: z.number().int().nonnegative(),
  queuedCount: z.number().int().nonnegative().optional(),
  items: z.array(z.object({
    id,
    runId: id.optional(),
    message: z.unknown(),
    state: z.enum(["queued", "cancelled", "interrupted"]),
    queued: z.literal(true).optional(),
    stuck: z.literal(true).optional(),
    steerOutcome: z.object({
      status: z.literal("queued"),
      reason: z.enum(["no_active_run", "target_ended", "delivery_unavailable", "unavailable", "incompatible", "busy"])
    }).optional().catch(undefined),
    steerNow: z.object({
      status: z.enum(["available", "blocked"]),
      tools: z.array(z.string())
    }).optional().catch(undefined)
  })).max(20)
});

export function readChatQueue(value: unknown) {
  const page = pageSchema.safeParse(value);
  if (!page.success) return null;
  // Native dismissal leaves a cancelled row in history with a hidden message.
  // Preserve the server's count of inputs outside this page.
  const items = page.data.items.filter(({ state, message }) =>
    !(state === "cancelled" && message && typeof message === "object" && "display" in message && message.display === false)
  );
  return {
    total: Math.max(items.length, page.data.total - (page.data.items.length - items.length)),
    queuedCount: page.data.queuedCount,
    items: items.map(({ message, ...item }) => ({
      ...item,
      text: extractAgentChatMessagesFromSessionHistory({ messages: [message] })[0]?.text ?? ""
    }))
  };
}

export type NativeChatQueue = NonNullable<ReturnType<typeof readChatQueue>>;

type QueueCommand = { sessionId: string } & (
  | { action: "remove" | "steer" | "retry-steer"; runId: string }
  | { action: "dismiss"; inputId: string }
);

// Always bind to the actor's server-resolved session. A pending input is never sent twice.
export function chatQueueCommand(sessionKey: string, input: QueueCommand) {
  const target = { sessionKey, sessionId: input.sessionId };
  if (input.action === "dismiss") {
    return { method: "chat.pendingInputs.dismiss", params: { ...target, inputIds: [input.inputId] } };
  }
  const run = { ...target, runId: input.runId };
  if (input.action === "remove") {
    // OpenClaw refuses withdrawal if this input has already started.
    return { method: "chat.abort", params: { ...run, discardPendingInput: true } };
  }
  return {
    method: "chat.steerNow",
    params: input.action === "retry-steer" ? { ...run, retryQueued: true } : run
  };
}
