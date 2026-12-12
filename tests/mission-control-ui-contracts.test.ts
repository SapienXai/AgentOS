import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkforceMissionProjection } from "@/lib/agentos/workforce/types";
import { taskAction } from "@/components/workforce/task-action";
import { createDashboardStream } from "@/hooks/use-mission-control-data";

test("blocked tasks recover in employee scope without turning a failure into a question", () => {
  const task = {
    id: "task one", primaryAgentId: "employee 1", state: "blocked",
    error: "No model is connected.", humanControlItems: []
  } as unknown as WorkforceMissionProjection;
  const action = taskAction(task, true);
  assert.equal(action.label, "Connect model");
  const url = new URL(action.href, "http://localhost");
  assert.equal(url.pathname, "/models");
  assert.equal(url.searchParams.get("agent"), task.primaryAgentId);
  assert.equal(url.searchParams.get("mission"), task.id);
  assert.equal(taskAction({ ...task, error: "Gateway unreachable" }, true).href, "/settings#diagnostics");
});

test("the dashboard replays server data during navigation and drops it on session close", () => {
  const instances: FakeStream[] = [];
  class FakeStream extends EventTarget {
    closed = false;
    constructor() { super(); instances.push(this); }
    close() { this.closed = true; }
  }
  const old = Object.getOwnPropertyDescriptor(globalThis, "EventSource");
  Object.defineProperty(globalThis, "EventSource", { configurable: true, value: FakeStream });
  const stream = createDashboardStream();
  const seen: number[] = [];
  const listen = () => stream.subscribe({
    snapshot: snapshot => seen.push(snapshot.revision ?? -1),
    attention() {}, status() {}, connection() {}
  });
  try {
    const leave = listen();
    instances[0].dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify({ revision: 3 }) }));
    leave();
    listen()();
    assert.equal(instances.length, 1);
    assert.deepEqual(seen, [3, 3]);
    stream.close();
    assert.equal(instances[0].closed, true);
    listen()();
    assert.equal(instances.length, 2);
    assert.deepEqual(seen, [3, 3]);
  } finally {
    stream.close();
    if (old) Object.defineProperty(globalThis, "EventSource", old);
    else Reflect.deleteProperty(globalThis, "EventSource");
  }
});

test("an inconsistent delta reconnects once and the replacement stream must send a full snapshot", async () => {
  const instances: FakeStream[] = [];
  class FakeStream extends EventTarget {
    closed = false;
    constructor() { super(); instances.push(this); }
    close() { this.closed = true; }
  }
  const old = Object.getOwnPropertyDescriptor(globalThis, "EventSource");
  Object.defineProperty(globalThis, "EventSource", { configurable: true, value: FakeStream });
  const stream = createDashboardStream();
  const events: string[] = [];
  try {
    stream.subscribe({ snapshot: (value, resync) => events.push(String(value.revision) + ":" + resync),
      attention() {}, status() {}, connection: state => events.push(state) });
    const send = (index: number, type: string, data: unknown) =>
      instances[index].dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
    send(0, "snapshot", { revision: 12, generatedAt: "before" });
    send(0, "snapshot-delta", { baseRevision: 99, baseGeneratedAt: "lost" });
    assert.equal(instances[0].closed, true);
    await new Promise(resolve => setTimeout(resolve, 575));
    assert.equal(instances.length, 2);
    send(1, "ready", {});
    assert.equal(events.at(-1), "retrying");
    send(1, "snapshot", { revision: 1, generatedAt: "after" });
    assert.equal(events.at(-1), "1:true");
  } finally {
    stream.close();
    if (old) Object.defineProperty(globalThis, "EventSource", old);
    else Reflect.deleteProperty(globalThis, "EventSource");
  }
});
