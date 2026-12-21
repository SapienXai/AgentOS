import assert from "node:assert/strict";
import test from "node:test";
import {
  validateChatAbortParams,
  validateChatPendingInputsDismissParams,
  validateChatSteerNowParams
} from "@openclaw/gateway-protocol";

import { chatQueueCommand, readChatQueue } from "@/lib/openclaw/domains/agent-chat-queue";

test("pending input projection keeps native steer feedback without copying internal metadata", () => {
  const item = {
    id: "input", state: "queued", runId: "r".repeat(256), queued: true, stuck: true,
    message: { role: "user", content: [{ type: "text", text: "Check the date" }], private: true },
    steerNow: { status: "blocked", tools: ["search"] },
    steerOutcome: { status: "queued", reason: "busy" }
  };
  const queue = readChatQueue({ total: 2, queuedCount: 1, items: [
    { ...item, internal: true },
    { id: "old", state: "interrupted", message: { role: "user", content: "Old input" } }
  ] });
  assert.equal(queue?.queuedCount, 1);
  const { id, state, runId, queued, stuck, steerNow, steerOutcome } = item;
  assert.deepEqual(queue?.items, [
    { id, state, runId, queued, stuck, steerNow, steerOutcome, text: "Check the date" },
    { id: "old", state: "interrupted", text: "Old input" }
  ]);
  assert.equal(readChatQueue({ total: 1, items: [{ ...item, state: "invalid" }] }), null);
  const future = readChatQueue({ total: 1, items: [{ ...item, steerOutcome: { status: "unknown" } }] });
  assert.equal(future?.items[0].steerOutcome, undefined);
  assert.equal(future?.items[0].text, "Check the date");
});

test("removal can only withdraw the queued run and never abort a whole session", () => {
  const sessionKey = "agent:worker:owned";
  const target = { sessionId: "session", runId: "waiting" };
  const remove = chatQueueCommand(sessionKey, { ...target, action: "remove" });
  assert.deepEqual(remove, { method: "chat.abort", params: { sessionKey, ...target, discardPendingInput: true } });
  assert.equal(validateChatAbortParams(remove.params), true);
  const dismiss = chatQueueCommand(sessionKey, { sessionId: target.sessionId, inputId: "old", action: "dismiss" });
  assert.equal(dismiss.method, "chat.pendingInputs.dismiss");
  assert.deepEqual(dismiss.params, { sessionKey, sessionId: target.sessionId, inputIds: ["old"] });
  assert.equal(validateChatPendingInputsDismissParams(dismiss.params), true);
});

test("interrupting a tool and retrying a queued steer have distinct native command shapes", () => {
  const sessionKey = "agent:worker:owned";
  const target = { sessionId: "session", runId: "waiting" };
  const steer = chatQueueCommand(sessionKey, { ...target, action: "steer" });
  assert.deepEqual(steer, { method: "chat.steerNow", params: { sessionKey, ...target } });
  assert.equal(validateChatSteerNowParams(steer.params), true);
  const retry = chatQueueCommand(sessionKey, { ...target, action: "retry-steer" });
  assert.deepEqual(retry, { method: "chat.steerNow", params: { sessionKey, ...target, retryQueued: true } });
});

test("cancelled inputs marked display false by native history stay dismissed across devices", () => {
  const retired = { id: "old", state: "cancelled", message: { role: "user", content: [], display: false } };
  assert.deepEqual(readChatQueue({ total: 1, queuedCount: 0, items: [retired] }),
    { total: 0, queuedCount: 0, items: [] });
  const queue = readChatQueue({ total: 5, queuedCount: 1, items: [retired,
    { ...retired, id: "active", state: "queued" },
    { id: "other", state: "cancelled", message: { role: "user", content: [] } }
  ] });
  assert.equal(queue?.total, 4);
  assert.equal(queue?.queuedCount, 1);
  assert.deepEqual(queue?.items.map(item => item.id), ["active", "other"]);
});
