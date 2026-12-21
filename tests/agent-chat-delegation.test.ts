import assert from "node:assert/strict";
import test from "node:test";

import { validateSessionsListParams } from "@openclaw/gateway-protocol";
import { isChatChildChange, readChatDelegation } from "@/lib/openclaw/domains/agent-chat-delegation";

const key = "agent:manager:chat:me";
const a = "agent:worker:subagent:opaque-a";
const b = "agent:worker:subagent:opaque-b";
const row = { key: a, parentSessionKey: key, spawnedBy: key, parentSessionId: "s", status: "running" };
const history = (info = {}) => ({ sessionId: "s", sessionKey: key,
  sessionInfo: { key, sessionId: "s", hasActiveRun: false, childSessions: [a, b], ...info } });

test("idle parent still exposes its parallel work with one bounded parent-scoped read", async () => {
  const calls: unknown[] = [];
  const result = await readChatDelegation(history(), key, async input => {
    calls.push(input);
    assert.ok(validateSessionsListParams(input));
    return { sessions: [
      { ...row, label: "Review", lastRunError: "PRIVATE", task: "PRIVATE", sessionId: "PRIVATE" },
      { ...row, key: b, label: "Compare", status: "queued" },
      row, { ...row, key: "agent:other:subagent:c", label: "PRIVATE" }
    ] };
  });
  assert.deepEqual(calls, [{ spawnedBy: key, archived: "all", limit: 100 }]);
  assert.equal(result?.active, true);
  assert.equal(result?.partial, false);
  assert.deepEqual(result?.items.map(item => [item.label, item.state]), [["Review", "running"], ["Compare", "queued"]]);
  assert.doesNotMatch(JSON.stringify(result), /opaque|PRIVATE|agent:|sessionId/);
});

test("unrelated, reset and ordinary chats never enumerate child sessions", async () => {
  let calls = 0;
  for (const h of [history({ childSessions: [] }), history({ key: "other" }), history({ sessionId: "reset" }),
    { ...history(), sessionKey: "other" }, history({ childSessions: ["agent:other:main"] }), {}]) {
    assert.equal(await readChatDelegation(h, key, async () => { calls++; return { sessions: [] }; }), undefined);
  }
  assert.equal(calls, 0);
});

test("conflicting or missing parent evidence never exposes child data", async () => {
  for (const bad of [{ spawnedBy: "other" }, { parentSessionKey: "other" }, { parentSessionId: "old" },
    { spawnedBy: undefined, parentSessionKey: undefined }]) {
    const work = await readChatDelegation(history(), key, async () => ({ sessions: [{ ...row, label: "PRIVATE", ...bad }] }));
    assert.deepEqual(work?.items, []);
    assert.equal(work?.partial, true);
  }
});

test("lost child detail preserves native busy evidence and never fails parent history", async () => {
  const work = await readChatDelegation(history({ hasActiveSubagentRun: true }), key, async () => { throw Error("PRIVATE"); });
  assert.deepEqual(work, { active: true, partial: true, items: [] });
});

test("swarm membership and native outcomes remain distinct from active work", async () => {
  for (const [status, state] of [["done", "completed"], ["failed", "failed"], ["timeout", "timed out"],
    ["killed", "cancelled"], ["interrupted", "interrupted"], ["new-value", "unknown"]]) {
    const work = await readChatDelegation(history({ childSessions: [], swarm: { groups: [
      { children: [{ sessionKey: a, status: "running" }] }
    ] } }), key, async () => ({ sessions: [{ ...row, status }] }));
    assert.equal(work?.items[0]?.state, state);
    assert.equal(work?.active, false);
  }
});

test("a bare active hint never leads to a futile list read and incomplete swarm coverage is explicit", async () => {
  let calls = 0;
  const load = async () => { calls++; return { sessions: [] }; };
  for (const info of [{ hasActiveSubagentRun: true }, { swarm: { groups: [{ running: 2 }] } }]) {
    assert.deepEqual(await readChatDelegation(history({ ...info, childSessions: [] }), key, load),
      { items: [], active: true, partial: true });
  }
  assert.equal(calls, 0);
});

test("a private label falls back to a readable worker name, with paused and unknown distinct", async () => {
  const result = await readChatDelegation(history(), key, async () => ({ sessions: [
    { ...row, label: "TOKEN=private", subagentRunState: "paused" },
    { ...row, key: b, status: undefined, label: "Review", agentId: "worker" }
  ] }));
  assert.deepEqual(result?.items.map(item => [item.agent, item.state]), [["Worker", "paused"], ["Worker", "unknown"]]);
  assert.equal(result?.active, false);
  assert.doesNotMatch(JSON.stringify(result), /private|TOKEN|agent:/);
});

test("only an unambiguous direct child lifecycle event can refresh the parent", () => {
  assert.ok(isChatChildChange("sessions.changed", row, key));
  assert.ok(isChatChildChange("sessions.changed", { sessionKey: a, parentSessionKey: key }, key));
  assert.equal(isChatChildChange("sessions.changed", { ...row, spawnedBy: "other" }, key), false);
  assert.equal(isChatChildChange("sessions.changed", { ...row, key: "agent:other:main" }, key), false);
  assert.equal(isChatChildChange("agent", row, key), false);
});
