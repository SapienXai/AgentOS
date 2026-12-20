import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  clearOpenClawCapabilityMatrixCacheForTesting,
  getOpenClawCapabilityMatrix,
  setOpenClawCapabilityMatrixNativeCallerForTesting
} from "@/lib/openclaw/application/capability-matrix-service";
import { MissionControlCacheService } from "@/lib/openclaw/application/mission-control-cache-service";
import {
  getOpenClawAttentionRevision,
  getOpenClawEventBridgeStatus,
  getOpenClawEventBridgeStreamStatus,
  isHumanControlAttentionEvent,
  registerMissionControlSnapshotInvalidator,
  resetOpenClawEventBridgeForTesting,
  subscribeOpenClawEventBridgeEvents
} from "@/lib/openclaw/application/event-bridge-service";
import { setOpenClawAdapterForTesting } from "@/lib/openclaw/adapter/openclaw-adapter";
import { createOfficialBackedOpenClawGatewayClient } from "@/lib/openclaw/client/gateway-client";
import { setOpenClawGatewayClientForTesting } from "@/lib/openclaw/client/gateway-client-factory";
import { OfficialGatewayHarness } from "@/tests/helpers/official-gateway-harness";

let activeClient: ReturnType<typeof createOfficialBackedOpenClawGatewayClient> | null = null;
let activeHarness: OfficialGatewayHarness | null = null;

afterEach(async () => {
  registerMissionControlSnapshotInvalidator(() => {});
  resetOpenClawEventBridgeForTesting();
  clearOpenClawCapabilityMatrixCacheForTesting();
  setOpenClawGatewayClientForTesting(null);
  setOpenClawAdapterForTesting(null);
  activeClient?.close?.("official event bridge test cleanup");
  activeClient = null;
  await activeHarness?.close();
  activeHarness = null;
});

test("official-backed event bridge replays subscriptions and continues delivering events", { concurrency: false }, async () => {
  activeHarness = await createHarness();
  activeClient = createOfficialBackedOpenClawGatewayClient({ url: activeHarness.url, token: "event-bridge-token" });
  setOpenClawGatewayClientForTesting(activeClient);
  await getOpenClawCapabilityMatrix({ force: true });

  const received: string[] = [];
  const unsubscribe = subscribeOpenClawEventBridgeEvents((frame) => received.push(frame.event));
  try {
    await waitFor(() => countRequests("sessions.subscribe") === 1);
    await waitFor(() => getOpenClawEventBridgeStatus().connected);

    activeHarness.emitEvent("task", { task: { id: "task-a", status: "running", agentId: "agent-a" } }, 1);
    await waitFor(() => received.length === 1);

    activeHarness.closeSockets(1012, "restart");
    await waitFor(() => countRequests("sessions.subscribe") === 2, 5_000);
    await waitFor(() => getOpenClawEventBridgeStreamStatus().lastReconciledAt !== null, 5_000);
    assert.equal(getOpenClawEventBridgeStatus().reconnecting, false);
    assert.equal(countRequests("tasks.subscribe"), 0);

    activeHarness.emitEvent("task", { task: { id: "task-b", status: "completed", agentId: "agent-b" } }, 1);
    await waitFor(() => received.length === 2);

    // The official client owns reconnect; an external bridge timer must not
    // create a third subscription after the official replay completed.
    await delay(100);
    assert.equal(countRequests("sessions.subscribe"), 2);
  } finally {
    unsubscribe();
  }
});

test("official-backed event bridge coalesces sequence gaps into bounded reconciliation", { concurrency: false }, async () => {
  activeHarness = await createHarness();
  activeClient = createOfficialBackedOpenClawGatewayClient({ url: activeHarness.url, token: "gap-token" });
  setOpenClawGatewayClientForTesting(activeClient);
  await getOpenClawCapabilityMatrix({ force: true });

  const unsubscribe = subscribeOpenClawEventBridgeEvents(() => {});
  try {
    await waitFor(() => countRequests("sessions.subscribe") === 1);
    const baselineSessions = countRequests("sessions.list");
    const baselineTasks = countRequests("tasks.list");
    const baselineReconciledAt = getOpenClawEventBridgeStreamStatus().lastReconciledAt;

    activeHarness.emitEvent("task", { task: { id: "task-gap", status: "running" } }, 1);
    activeHarness.emitEvent("task", { task: { id: "task-gap", status: "completed" } }, 3);
    await waitFor(() => getOpenClawEventBridgeStatus().sequenceGapCount === 1);
    await waitFor(() => getOpenClawEventBridgeStreamStatus().lastReconciledAt !== baselineReconciledAt, 5_000);
    await waitFor(() => getOpenClawEventBridgeStreamStatus().reconciliationState === "idle", 5_000);

    const sessionReconciliations = countRequests("sessions.list") - baselineSessions;
    const taskReconciliations = countRequests("tasks.list") - baselineTasks;
    assert.ok(sessionReconciliations >= 1);
    assert.ok(taskReconciliations >= 1);
    assert.ok(sessionReconciliations <= 2);
    assert.ok(taskReconciliations <= 2);
    for (const method of ["taskSuggestions.list", "worktrees.list", "exec.approval.list", "plugin.approval.list", "question.list"]) {
      assert.equal(countRequests(method), 0, method);
    }
    assert.equal(getOpenClawEventBridgeStreamStatus().reconciliationState, "idle");
    assert.equal(getOpenClawEventBridgeStreamStatus().expectedSeq, 2);
    assert.equal(getOpenClawEventBridgeStreamStatus().receivedSeq, 3);
  } finally {
    unsubscribe();
  }
});

test("native keepalives leave the projection cached while task events refresh it", { concurrency: false }, async () => {
  activeHarness = await createHarness();
  activeClient = createOfficialBackedOpenClawGatewayClient({ url: activeHarness.url, token: "keepalive-token" });
  setOpenClawGatewayClientForTesting(activeClient);
  await getOpenClawCapabilityMatrix({ force: true });

  let loads = 0;
  const snapshot = new MissionControlCacheService<number>({
    ttlMs: 30_000,
    load: async () => {
      const version = ++loads;
      return { visible: version, full: version };
    }
  });
  registerMissionControlSnapshotInvalidator(() => snapshot.clear());
  const observed: Array<Promise<number>> = [];
  const unsubscribe = subscribeOpenClawEventBridgeEvents(() => observed.push(snapshot.getSnapshot()));
  try {
    await waitFor(() => countRequests("sessions.subscribe") === 1);
    assert.equal(await snapshot.getSnapshot(), 1);
    activeHarness.emitEvent("tick", { ts: Date.now() }, 1);
    activeHarness.emitEvent("tick", { ts: Date.now() }, 2);
    activeHarness.emitEvent("task", { task: { id: "snapshot-task", status: "completed" } }, 3);
    await waitFor(() => observed.length > 0);
    assert.deepEqual(await Promise.all(observed), [2]);
    assert.equal(getOpenClawEventBridgeStatus().sequenceGapCount, 0);
    assert.equal(loads, 2);
  } finally {
    unsubscribe();
  }
});

test("a complete Gateway inventory without tasks.list keeps session reconciliation healthy", { concurrency: false }, async () => {
  activeHarness = await createHarness({ methods: ["sessions.subscribe", "sessions.list"] });
  activeClient = createOfficialBackedOpenClawGatewayClient({ url: activeHarness.url, token: "no-task-list-token" });
  setOpenClawGatewayClientForTesting(activeClient);
  await getOpenClawCapabilityMatrix({ force: true });

  const unsubscribe = subscribeOpenClawEventBridgeEvents(() => {});
  try {
    await waitFor(() => countRequests("sessions.subscribe") === 1);
    const baselineSessions = countRequests("sessions.list");
    activeHarness.emitEvent("task", { task: { id: "task-gap", status: "running" } }, 1);
    activeHarness.emitEvent("task", { task: { id: "task-gap", status: "completed" } }, 3);
    await waitFor(() => getOpenClawEventBridgeStatus().sequenceGapCount === 1);
    await waitFor(() => getOpenClawEventBridgeStreamStatus().lastReconciledAt !== null, 5_000);
    await waitFor(() => getOpenClawEventBridgeStreamStatus().reconciliationState === "idle", 5_000);

    assert.ok(countRequests("sessions.list") > baselineSessions);
    assert.equal(countRequests("tasks.list"), 0);
    assert.equal(getOpenClawEventBridgeStreamStatus().reconciliationState, "idle");
  } finally {
    unsubscribe();
  }
});

test("official event delivery invalidates the snapshot before SSE subscribers refresh", { concurrency: false }, async () => {
  activeHarness = await createHarness();
  activeClient = createOfficialBackedOpenClawGatewayClient({ url: activeHarness.url, token: "freshness-token" });
  setOpenClawGatewayClientForTesting(activeClient);
  await getOpenClawCapabilityMatrix({ force: true });

  const order: string[] = [];
  let suggestionVisible = false;
  let loads = 0;
  const releaseFirstLoad = Promise.withResolvers<void>();
  const firstLoadStarted = Promise.withResolvers<void>();
  const freshnessCache = new MissionControlCacheService<{ suggestionVisible: boolean }>({
    ttlMs: 30_000,
    load: async () => {
      const value = { suggestionVisible };
      if (++loads === 1) {
        firstLoadStarted.resolve();
        await releaseFirstLoad.promise;
      }
      return { visible: value, full: value };
    }
  });
  const earlierSnapshot = freshnessCache.getSnapshot();
  await firstLoadStarted.promise;
  registerMissionControlSnapshotInvalidator(() => {
    freshnessCache.clear();
    order.push("invalidate");
  });
  const unsubscribe = subscribeOpenClawEventBridgeEvents((frame) => {
    suggestionVisible = true;
    order.push(`subscriber:${frame.event}`);
  });
  try {
    await waitFor(() => countRequests("sessions.subscribe") === 1);
    activeHarness.emitEvent("task.suggestion", { suggestion: { id: "suggestion-1" } });
    activeHarness.emitEvent("session.sharing.evidence", { sessionKey: "agent:main:detail" });
    await waitFor(() => order.filter((entry) => entry.startsWith("subscriber:")).length === 2);

    assert.deepEqual(order.slice(0, 4), [
      "invalidate",
      "subscriber:task.suggestion",
      "invalidate",
      "subscriber:session.sharing.evidence"
    ]);
    assert.equal((await freshnessCache.getSnapshot()).suggestionVisible, true);
    releaseFirstLoad.resolve();
    assert.equal((await earlierSnapshot).suggestionVisible, true);
    assert.equal((await freshnessCache.getSnapshot()).suggestionVisible, true);
    assert.equal(loads, 2);
  } finally {
    releaseFirstLoad.resolve();
    unsubscribe();
  }
});

test("capability and Human Control fact events invalidate the shared Gateway read cache", { concurrency: false }, async () => {
  let invalidations = 0;
  type TestEventCallbacks = { onEvent?: (frame: unknown) => void };
  let callbacks: TestEventCallbacks | null = null;
  setOpenClawCapabilityMatrixNativeCallerForTesting(async () => ({
    protocolVersion: 4,
    methods: ["sessions.subscribe"],
    events: ["skills.changed", "session.tool"]
  }));
  setOpenClawAdapterForTesting({
    invalidateReadCache: () => { invalidations += 1; },
    subscribeRuntimeEvents: async (_input: unknown, next: TestEventCallbacks) => {
      callbacks = next;
      return { close: () => {} };
    }
  } as never);

  const unsubscribe = subscribeOpenClawEventBridgeEvents(() => {});
  try {
    await waitFor(() => callbacks !== null);
    const eventCallbacks = callbacks as unknown as TestEventCallbacks;
    const attentionBefore = getOpenClawAttentionRevision();
    eventCallbacks.onEvent?.({ event: "skills.changed", payload: {}, seq: 1 });
    eventCallbacks.onEvent?.({ event: "exec.approval.requested", payload: {}, seq: 2 });
    eventCallbacks.onEvent?.({ event: "plugin.approval.resolved", payload: {}, seq: 3 });
    eventCallbacks.onEvent?.({ event: "question.requested", payload: {}, seq: 4 });
    eventCallbacks.onEvent?.({ event: "task.suggestion", payload: {}, seq: 5 });
    eventCallbacks.onEvent?.({ event: "task", payload: {}, seq: 6 });
    eventCallbacks.onEvent?.({ event: "health", payload: {}, seq: 7 });
    assert.equal(invalidations, 5);
    assert.equal(getOpenClawAttentionRevision(), attentionBefore + 6);
  } finally {
    unsubscribe();
  }
});

test("Human Control attention revision excludes generic runtime noise", () => {
  assert.equal(isHumanControlAttentionEvent({ event: "exec.approval.requested" }), true);
  assert.equal(isHumanControlAttentionEvent({ event: "task" }), true);
  assert.equal(isHumanControlAttentionEvent({ event: "session.message" }), false);
  assert.equal(isHumanControlAttentionEvent({ event: "health" }), false);
  assert.equal(isHumanControlAttentionEvent({ event: "heartbeat" }), false);
});

test("official-backed event bridge leaves reconnect storms to the official client", { concurrency: false }, async () => {
  activeHarness = await createHarness();
  activeClient = createOfficialBackedOpenClawGatewayClient({ url: activeHarness.url, token: "storm-token" });
  setOpenClawGatewayClientForTesting(activeClient);
  await getOpenClawCapabilityMatrix({ force: true });

  const unsubscribe = subscribeOpenClawEventBridgeEvents(() => {});
  try {
    await waitFor(() => countRequests("sessions.subscribe") === 1);
    await waitFor(() => getOpenClawEventBridgeStatus().connected);
    const initialConnections = activeHarness.connectionCount;

    await activeHarness.close();
    await waitFor(() => getOpenClawEventBridgeStatus().reconnecting, 2_000);
    await delay(1_200);

    assert.equal(getOpenClawEventBridgeStatus().reconnectAttempt, 1);
    assert.equal(getOpenClawEventBridgeStatus().connected, false);
    assert.equal(activeHarness.connectionCount, initialConnections);
  } finally {
    unsubscribe();
  }
});

async function createHarness(options: { methods?: string[] } = {}) {
  const methods = options.methods ?? ["sessions.subscribe", "sessions.list", "tasks.list"];
  setOpenClawCapabilityMatrixNativeCallerForTesting(async () => ({
    protocolVersion: 4,
    methods,
    events: ["task", "session.message"]
  }));

  const harness = await OfficialGatewayHarness.create({
    routes: {
      status: ({ respond }) => respond({ version: "2026.9.1" }),
      "sessions.subscribe": ({ respond }) => respond({ ok: true }),
      "sessions.list": ({ respond }) => respond({ sessions: [] }),
      "tasks.list": ({ respond }) => respond({ tasks: [] })
    }
  });
  return harness;
}

function countRequests(method: string) {
  return activeHarness?.requests.filter((request) => request.method === method).length ?? 0;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out waiting for official event bridge state: ${JSON.stringify(getOpenClawEventBridgeStatus())}`);
    }
    await delay(10);
  }
}

test("Human Control receives native terminal transitions without streaming token noise", () => {
  for (const state of ["error", "aborted", "final", "delta"]) {
    assert.equal(isHumanControlAttentionEvent({ event: "chat", payload: { state } }), state !== "delta");
  }
  for (const phase of ["error", "end", "start"]) {
    assert.equal(isHumanControlAttentionEvent({ event: "agent", payload: { stream: "lifecycle", data: { phase } } }), phase !== "start");
  }
  assert.equal(isHumanControlAttentionEvent({ event: "agent", payload: { stream: "tool", data: { phase: "end" } } }), false);
});
