import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { setOpenClawAdapterForTesting, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import {
  readMissionDispatchRecordById,
  reconcileMissionDispatchRuntimeState,
  writeMissionDispatchRecord
} from "@/lib/openclaw/domains/mission-dispatch-lifecycle";
import { annotateMissionDispatchMetadata, buildMissionDispatchRuntimes, createMissionDispatchRuntime, matchMissionDispatchToRuntime } from "@/lib/openclaw/domains/mission-dispatch-runtime";
import type { MissionDispatchRecord } from "@/lib/openclaw/domains/mission-dispatch-lifecycle";
import type { RuntimeRecord } from "@/lib/openclaw/types";

const previousMissionControlRoot = process.env.AGENTOS_MISSION_CONTROL_ROOT;
const previousOpenClawStateDir = process.env.OPENCLAW_STATE_DIR;
const temporaryRoots = new Set<string>();

afterEach(async () => {
  setOpenClawAdapterForTesting(null);
  if (previousMissionControlRoot === undefined) delete process.env.AGENTOS_MISSION_CONTROL_ROOT;
  else process.env.AGENTOS_MISSION_CONTROL_ROOT = previousMissionControlRoot;
  if (previousOpenClawStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
  else process.env.OPENCLAW_STATE_DIR = previousOpenClawStateDir;
  await Promise.all([...temporaryRoots].map((root) => rm(root, { recursive: true, force: true })));
  temporaryRoots.clear();
});

test("current accepted run reconciles through its saved session when the runtime omits sessionId", async () => {
  const root = await createTemporaryRoot();
  const record = createDispatchRecord(root);
  await writeMissionDispatchRecord(record);
  let requestedSessionKey: string | null = null;
  setOpenClawAdapterForTesting({
    getSessionHistory: async (input: { sessionKey?: string } = {}) => {
      requestedSessionKey = input.sessionKey ?? null;
      return {
        messages: [
          { role: "user", content: "Complete the task", timestamp: "2026-10-03T15:00:00.000Z" },
          { role: "assistant", content: "Task completed successfully.", timestamp: "2026-10-03T15:00:03.000Z", stopReason: "stop" }
        ]
      };
    }
  } as unknown as OpenClawAdapter);

  const reconciled = await reconcileMissionDispatchRuntimeState(record, createRuntime({
    status: "running",
    runId: "native-run-1",
    sessionId: undefined
  }));

  assert.equal(requestedSessionKey, "agent:main:explicit:dispatch-dispatch-1");
  assert.equal(reconciled?.status, "completed");
  assert.equal(reconciled?.result?.runId, "native-run-1");
  assert.equal(reconciled?.result?.result?.payloads?.[0]?.text, "Task completed successfully.");
  assert.equal((await readMissionDispatchRecordById(record.id))?.status, "completed");
});

test("a previous run cannot reconcile over a newer accepted continuation", async () => {
  const root = await createTemporaryRoot();
  const record = createDispatchRecord(root, {
    status: "running",
    operatorHistory: [
      {
        id: "continue-1",
        idempotencyKey: "continue-request-1",
        kind: "continue",
        message: "Continue with the next step.",
        requestedAt: "2026-10-03T15:01:00.000Z",
        acceptedAt: "2026-10-03T15:01:01.000Z",
        sessionKey: "agent:main:explicit:dispatch-dispatch-1",
        sessionId: "native-session-1",
        runId: "native-run-2"
      }
    ]
  });
  await writeMissionDispatchRecord(record);
  let historyReads = 0;
  setOpenClawAdapterForTesting({
    getSessionHistory: async () => {
      historyReads += 1;
      return { messages: [] };
    }
  } as unknown as OpenClawAdapter);

  const previousRun = createRuntime({
    status: "completed",
    runId: "native-run-1",
    sessionId: "native-session-1"
  });
  const currentRun = createRuntime({
    status: "running",
    runId: "native-run-2",
    sessionId: "native-session-1"
  });
  assert.equal(matchMissionDispatchToRuntime(record, [previousRun, currentRun])?.runId, "native-run-2");

  await reconcileMissionDispatchRuntimeState(record, createRuntime({
    status: "completed",
    runId: "native-run-1",
    sessionId: "native-session-1"
  }));

  assert.equal(historyReads, 0);
  assert.equal((await readMissionDispatchRecordById(record.id))?.status, "running");
  assert.equal((await readMissionDispatchRecordById(record.id))?.result?.runId, "native-run-1");
});

test("terminal admission runtime persists the native result before exposing completion", async () => {
  const root = await createTemporaryRoot();
  const record = createDispatchRecord(root);
  await writeMissionDispatchRecord(record);
  setOpenClawAdapterForTesting({
    getSessionHistory: async () => ({
      messages: [
        { role: "user", content: "Complete the task", timestamp: "2026-10-03T15:00:00.000Z" },
        { role: "assistant", content: "Task completed successfully.", timestamp: "2026-10-03T15:00:03.000Z", stopReason: "stop" }
      ]
    })
  } as unknown as OpenClawAdapter);

  const reconciled = await reconcileMissionDispatchRuntimeState(record, createRuntime({
    status: "completed",
    runId: "native-run-1",
    sessionId: undefined
  }));

  assert.equal(reconciled?.status, "completed");
  assert.equal(reconciled?.result?.result?.payloads?.[0]?.text, "Task completed successfully.");
});

test("a final Gateway reply is persisted when only the admission receipt is on disk", async () => {
  const root = await createTemporaryRoot();
  const record = createDispatchRecord(root);
  await writeMissionDispatchRecord(record);
  setOpenClawAdapterForTesting({ getSessionHistory: async () => ({ messages: [] }) } as unknown as OpenClawAdapter);

  const runtime = createRuntime({ status: "completed", runId: "native-run-1", sessionId: undefined });
  runtime.metadata.nativeFinalText = "The verified final reply.";
  const reconciled = await reconcileMissionDispatchRuntimeState(record, runtime);
  assert.equal(reconciled?.status, "completed");
  assert.equal(reconciled?.result?.payloads?.[0].text, "The verified final reply.");
  assert.equal(reconciled?.result?.sessionId, record.result?.sessionId);
});

test("terminal native failures keep their captured partial output", async () => {
  const root = await createTemporaryRoot();
  const record = createDispatchRecord(root);
  await writeMissionDispatchRecord(record);
  setOpenClawAdapterForTesting({
    getSessionHistory: async () => ({
      messages: [
        { role: "user", content: "Complete the task", timestamp: "2026-10-03T15:00:00.000Z" },
        { role: "assistant", content: "Partial work before the failure.", timestamp: "2026-10-03T15:00:03.000Z", stopReason: "error" }
      ]
    })
  } as unknown as OpenClawAdapter);

  const reconciled = await reconcileMissionDispatchRuntimeState(record, createRuntime({
    status: "stalled",
    runId: "native-run-1",
    sessionId: undefined
  }));

  assert.equal(reconciled?.status, "stalled");
  assert.equal(reconciled?.result?.result?.payloads?.[0]?.text, "Partial work before the failure.");
});

async function createTemporaryRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), "agentos-dispatch-current-execution-"));
  temporaryRoots.add(root);
  process.env.AGENTOS_MISSION_CONTROL_ROOT = path.join(root, "mission-control");
  process.env.OPENCLAW_STATE_DIR = path.join(root, "openclaw-state");
  await mkdir(path.join(root, "workspace"), { recursive: true });
  await mkdir(process.env.OPENCLAW_STATE_DIR, { recursive: true });
  return root;
}

function createDispatchRecord(root: string, overrides: Partial<MissionDispatchRecord> = {}): MissionDispatchRecord {
  const sessionKey = "agent:main:explicit:dispatch-dispatch-1";
  const workspacePath = path.join(root, "workspace");
  return {
    id: "dispatch-1",
    clientRequestId: "request-1",
    status: "running",
    admissionState: "accepted",
    initialAdmissionError: null,
    cancellation: null,
    operatorHistory: [],
    agentId: "main",
    sessionId: "native-session-1",
    sessionKey,
    mission: "Complete the task",
    routedMission: "Complete the task",
    thinking: "medium",
    requestedModelId: null,
    workspaceId: "workspace-1",
    workspacePath,
    executionMode: "standard",
    submittedAt: "2026-10-03T15:00:00.000Z",
    updatedAt: "2026-10-03T15:00:01.000Z",
    outputDir: null,
    outputDirRelative: null,
    notesDirRelative: null,
    runner: {
      pid: null,
      childPid: null,
      startedAt: "2026-10-03T15:00:00.000Z",
      finishedAt: null,
      lastHeartbeatAt: "2026-10-03T15:00:01.000Z",
      logPath: null
    },
    observation: { runtimeId: null, observedAt: null },
    result: {
      runId: "native-run-1",
      sessionKey,
      sessionId: "native-session-1",
      status: "accepted"
    },
    error: null,
    ...overrides
  };
}

function createRuntime(input: {
  status: RuntimeRecord["status"];
  runId: string;
  sessionId: string | undefined;
}): RuntimeRecord {
  return {
    id: `runtime:${input.runId}`,
    source: "turn",
    key: "agent:main:explicit:dispatch-dispatch-1",
    title: "Complete the task",
    subtitle: "Native task execution",
    status: input.status,
    updatedAt: Date.parse("2026-10-03T15:00:03.000Z"),
    ageMs: 0,
    agentId: "main",
    sessionId: input.sessionId,
    runId: input.runId,
    metadata: { dispatchId: "dispatch-1" }
  };
}

for (const status of ["running", "completed", "stalled"] as const) {
  test(`lost admission acknowledgement recovers a native ${status} run without resending`, async () => {
    const record = createDispatchRecord(await createTemporaryRoot(), {
      status: "queued", admissionState: "unknown", result: null, error: "Admission unconfirmed"
    });
    await writeMissionDispatchRecord(record);
    setOpenClawAdapterForTesting({ getSessionHistory: async () => ({ messages: [] }) } as unknown as OpenClawAdapter);
    const runtime = createRuntime({ status, runId: record.id, sessionId: "native-session-1" });
    await reconcileMissionDispatchRuntimeState(record, runtime);
    const saved = await readMissionDispatchRecordById(record.id);
    assert.equal(saved?.admissionState, "accepted");
    assert.equal(saved?.status, status);
    assert.equal(saved?.result?.runId, record.id);
    assert.equal(saved?.error, status === "stalled" ? runtime.subtitle : null);
  });
}

test("a different session or an unrelated turn cannot resolve uncertain admission", async () => {
  const record = createDispatchRecord(await createTemporaryRoot(), {
    status: "queued", admissionState: "unknown", result: null
  });
  const runtime = createRuntime({ status: "completed", runId: record.id, sessionId: "other" });
  assert.equal(matchMissionDispatchToRuntime(record, [runtime]), undefined);
  const unrelated = { ...runtime, sessionId: "native-session-1", runId: "other", metadata: {} };
  assert.equal(matchMissionDispatchToRuntime(record, annotateMissionDispatchMetadata([unrelated], [record])), undefined);
});

test("a cancellation during the Gateway history read wins over late completion", async () => {
  const record = createDispatchRecord(await createTemporaryRoot());
  await writeMissionDispatchRecord(record);
  setOpenClawAdapterForTesting({ getSessionHistory: async () => {
    await writeMissionDispatchRecord({ ...record, status: "cancelled" });
    return { messages: [] };
  } } as unknown as OpenClawAdapter);
  await reconcileMissionDispatchRuntimeState(record, createRuntime({
    status: "completed", runId: "native-run-1", sessionId: record.sessionId ?? undefined
  }));
  assert.equal((await readMissionDispatchRecordById(record.id))?.status, "cancelled");
});

test("interrupted setup becomes visible to Human Control without retrying", async () => {
  for (const admissionState of ["preparing", "session-created"] as const) {
    const record = createDispatchRecord(await createTemporaryRoot(), { status: "queued", admissionState, result: null });
    const start = Date.parse(record.updatedAt);
    assert.equal(createMissionDispatchRuntime(record, start).metadata.admissionState, admissionState);
    assert.equal(createMissionDispatchRuntime(record, start + 300_001).metadata.admissionState, "unknown");
  }
});

test("native gateway observation ids never replace the saved session id", async () => {
  const record = createDispatchRecord(await createTemporaryRoot(), {
    observation: { runtimeId: "runtime:gateway:native-run-1", observedAt: null }
  });
  assert.equal(createMissionDispatchRuntime(record, Date.now()).sessionId, "native-session-1");
});

test("missing local transcript recovers from scoped Gateway history and bounds repeated reads", async () => {
  const root = await createTemporaryRoot();
  const record = createDispatchRecord(root, { id: "lost-history", status: "queued", admissionState: "unknown" });
  await writeMissionDispatchRecord(record);
  let reads = 0;
  setOpenClawAdapterForTesting({ getSessionHistory: async () => {
    reads++;
    return {
      sessionId: record.sessionId, sessionKey: record.sessionKey,
      messages: [
        { role: "user", content: record.mission, timestamp: record.submittedAt },
        { role: "assistant", content: "Recovered result", timestamp: "2026-10-03T15:00:03.000Z", stopReason: "stop" }
      ]
    };
  } } as unknown as OpenClawAdapter);
  const scan = () => buildMissionDispatchRuntimes([], [record], {
    buildObservedRuntime: async () => null,
    persistObservation: async () => assert.fail("No live run"),
    reconcileRuntimeState: reconcileMissionDispatchRuntimeState
  });
  await Promise.all([scan(), scan()]);
  assert.equal(reads, 1);
  const restored = await readMissionDispatchRecordById(record.id);
  assert.equal(restored?.status, "completed");
  assert.equal(restored?.result?.runId, record.result?.runId);
  assert.equal(restored?.result?.result?.payloads?.[0]?.text, "Recovered result");
});

test("a recovered transcript without a native run ID cannot manufacture a run receipt", async () => {
  const record = createDispatchRecord(await createTemporaryRoot(), {
    id: "missing-receipt", status: "queued", admissionState: "unknown", result: null
  });
  await writeMissionDispatchRecord(record);
  setOpenClawAdapterForTesting({ getSessionHistory: async () => ({
    sessionKey: record.sessionKey, sessionId: record.sessionId,
    messages: [
      { role: "user", content: record.mission, timestamp: record.submittedAt },
      { role: "assistant", content: "Done", timestamp: "2026-10-03T15:00:03.000Z", stopReason: "stop" }
    ]
  }) } as unknown as OpenClawAdapter);
  await buildMissionDispatchRuntimes([], [record], {
    buildObservedRuntime: async () => null, persistObservation: async () => {},
    reconcileRuntimeState: reconcileMissionDispatchRuntimeState
  });
  const saved = await readMissionDispatchRecordById(record.id);
  assert.equal(saved?.status, "completed");
  assert.equal(saved?.result?.runId, undefined);
});

test("slow snapshots rotate unresolved history reads without increasing the RPC budget", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T00:00:00Z") });
  const root = await createTemporaryRoot();
  const records = ["a", "b", "c"].map(id => createDispatchRecord(root, {
    id: "rotate-" + id, status: "queued", admissionState: "unknown", sessionId: "session-" + id
  }));
  const probes: string[] = [];
  for (let i = 0; i < records.length; i++) {
    await buildMissionDispatchRuntimes([], records, {
      buildObservedRuntime: async () => null, persistObservation: async () => {},
      reconcileRuntimeState: async record => { probes.push(record.id); return record; }
    });
    assert.equal(probes.length, i + 1);
    t.mock.timers.tick(31_000);
  }
  assert.deepEqual(probes, records.map(record => record.id));
});

test("a completed transcript retains only the receipt for its own session", async () => {
  const { buildTaskRecords } = await import("@/lib/openclaw/domains/task-records");
  const { buildMissionDispatchTranscriptRuntime } = await import("@/lib/openclaw/domains/mission-dispatch-runtime");
  const record = createDispatchRecord(await createTemporaryRoot(), { status: "completed" });
  record.result = { ...record.result, status: "completed", result: { payloads: [{ text: "Verified", mediaUrl: null }] } };
  const [task] = buildTaskRecords([buildMissionDispatchTranscriptRuntime(record)], []);
  assert.deepEqual(task.runIds, ["native-run-1"]);
  assert.equal(task.metadata.dispatchResultSessionId, record.sessionId);
  assert.equal(task.metadata.dispatchResultRunId, "native-run-1");
  assert.equal(buildMissionDispatchTranscriptRuntime(record, "other").runId, undefined);
});

test("a history read remains single flight even past its cooldown", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T00:00:00Z") });
  const record = createDispatchRecord(await createTemporaryRoot(), {
    id: "slow-lookup", status: "queued", admissionState: "unknown"
  });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let reads = 0;
  const scan = () => buildMissionDispatchRuntimes([], [record], {
    buildObservedRuntime: async () => null, persistObservation: async () => {},
    reconcileRuntimeState: async () => {
      if (++reads === 1) {
        started.resolve();
        await release.promise;
      }
    }
  });
  const first = scan();
  await started.promise;
  t.mock.timers.tick(35_000);
  try {
    await scan();
    assert.equal(reads, 1);
  } finally {
    release.resolve();
    await first;
  }
});
