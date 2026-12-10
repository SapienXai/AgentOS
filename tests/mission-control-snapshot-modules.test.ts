import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { setOpenClawAdapterForTesting, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { isDeferredPayloadResult } from "@/lib/openclaw/client/payload-cache";
import { OpenClawGatewayClientError } from "@/lib/openclaw/client/native-ws-gateway-errors";
import { settleTaskListPayloadFromOpenClaw } from "@/lib/openclaw/adapter/gateway-payloads";
import { mapOpenClawRuntimeSnapshotToRuntimes } from "@/lib/openclaw/application/runtime-state-service";
import {
  projectMissionControlRuntimeInventory,
  settleSessionsPayloadFromOpenClaw
} from "@/lib/openclaw/application/mission-control/payload-loader";
import {
  clearMissionControlRuntimeHistoryStore,
  createMissionControlRuntimeHistoryStore,
  mergeMissionControlRuntimeHistory
} from "@/lib/openclaw/application/mission-control/runtime-reconciliation";
import {
  createMissionControlWorkspaceBindings,
  hydrateMissionControlWorkspaceGraph
} from "@/lib/openclaw/application/mission-control/workspace-hydration";
import type { RuntimeRecord } from "@/lib/openclaw/types";

const tempRoots: string[] = [];

afterEach(async () => {
  setOpenClawAdapterForTesting(null);

  await Promise.all(
    tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  );
});

test("Gateway sessions.list failure falls back to local session catalogs", async () => {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "agentos-session-fallback-"));
  tempRoots.push(workspaceRoot);
  const sessionsPath = path.join(workspaceRoot, ".openclaw", "agents", "agent-1", "sessions");
  await mkdir(sessionsPath, { recursive: true });
  await writeFile(
    path.join(sessionsPath, "sessions.json"),
    JSON.stringify({
      "agent:agent-1:main": {
        sessionId: "session-1",
        updatedAt: 1_700_000_000_000,
        model: "openai/test"
      }
    })
  );

  setOpenClawAdapterForTesting({
    async listSessions() {
      throw new Error("Gateway sessions.list failed");
    }
  } as unknown as OpenClawAdapter);

  const result = await settleSessionsPayloadFromOpenClaw([
    {
      id: "agent-1",
      workspace: workspaceRoot
    }
  ]);

  assert.equal(result.status, "fulfilled");
  assert.equal(result.value.source, undefined);
  const fallbackSession = result.value.sessions.find((session) => session.sessionId === "session-1");
  assert.ok(fallbackSession);
  assert.equal(fallbackSession.agentId, "agent-1");
});

test("Gateway session keys contribute to their owning agent session count", async () => {
  setOpenClawAdapterForTesting({
    async listSessions() {
      return { sessions: [{ key: "agent:agent-1:cron:job-1", sessionId: "session-1", updatedAt: 1_700_000_000_000 }] };
    }
  } as unknown as OpenClawAdapter);

  const result = await settleSessionsPayloadFromOpenClaw([]);
  assert.equal(result.status, "fulfilled");
  assert.equal(result.value.source, "gateway");
  assert.equal(result.value.sessions[0]?.agentId, "agent-1");
});

test("an unsupported task ledger is optional, while a task transport failure is still reported", async () => {
  const unsupported = new OpenClawGatewayClientError("Gateway does not advertise tasks.list.", "unsupported");
  const timeout = new OpenClawGatewayClientError("Task inventory timed out.", "timeout");
  for (const error of [unsupported, timeout]) {
    const adapter = { async listTasks() { throw error; } } as unknown as OpenClawAdapter;
    const result = await settleTaskListPayloadFromOpenClaw(1_000, adapter);
    assert.equal(isDeferredPayloadResult(result), error === unsupported);
    if (error === timeout) assert.deepEqual(result, { status: "rejected", reason: timeout });
  }
});

test("the shared inventory keeps native task identity and session fallback provenance", async () => {
  const sessionKey = "agent:agent-1:main";
  const sessionId = "native-session-1";
  const calls: string[] = [];
  setOpenClawAdapterForTesting({
    async listSessions() {
      calls.push("sessions.list");
      return { sessions: [{ key: sessionKey, sessionId, title: "Deployment investigation" }] };
    },
    async listTasks() {
      calls.push("tasks.list");
      return { tasks: [{ id: "task-1", agentId: "agent-1", sessionKey, status: "completed" }] };
    }
  } as unknown as OpenClawAdapter);

  const [sessions, tasks] = await Promise.all([
    settleSessionsPayloadFromOpenClaw([]),
    settleTaskListPayloadFromOpenClaw()
  ]);
  assert.equal(sessions.status, "fulfilled");
  assert.equal(tasks.status, "fulfilled");
  const context = { agentConfig: [], agentsList: [] };
  const native = mapOpenClawRuntimeSnapshotToRuntimes(
    projectMissionControlRuntimeInventory(sessions.value, tasks.value),
    context
  );
  assert.deepEqual(calls, ["sessions.list", "tasks.list"]);
  assert.equal(native.find((runtime) => runtime.source === "turn")?.sessionId, sessionId);
  assert.equal(native.find((runtime) => runtime.source === "turn")?.status, "completed");
  assert.equal(native.find((runtime) => runtime.metadata.gatewayObjectKind === "session")?.title, "Deployment investigation");

  const localFallback = mapOpenClawRuntimeSnapshotToRuntimes(
    projectMissionControlRuntimeInventory({ sessions: sessions.value.sessions }, tasks.value),
    context
  );
  assert.equal(localFallback.length, 1);
  assert.equal(localFallback[0]?.taskId, "task-1");
  assert.equal(localFallback[0]?.sessionId, undefined);
});

test("runtime history merge preserves ordering, dedupes, and can be cleared", () => {
  const historyStore = createMissionControlRuntimeHistoryStore();
  const older = createRuntimeRecord("runtime-older", 1_700_000_000_000, "running");
  const newer = createRuntimeRecord("runtime-newer", 1_700_000_001_000, "running");

  assert.deepEqual(
    mergeMissionControlRuntimeHistory([older, newer], historyStore).map((runtime) => runtime.id),
    ["runtime-newer", "runtime-older"]
  );

  const refreshedNewer = createRuntimeRecord("runtime-newer", 1_700_000_002_000, "running");
  const merged = mergeMissionControlRuntimeHistory([refreshedNewer], historyStore);

  assert.deepEqual(merged.map((runtime) => runtime.id), ["runtime-newer", "runtime-older"]);
  assert.equal(merged.find((runtime) => runtime.id === "runtime-older")?.status, "completed");
  assert.equal(merged.find((runtime) => runtime.id === "runtime-older")?.metadata.historical, true);

  clearMissionControlRuntimeHistoryStore(historyStore);

  assert.deepEqual(
    mergeMissionControlRuntimeHistory([refreshedNewer], historyStore).map((runtime) => runtime.id),
    ["runtime-newer"]
  );
});

test("runtime snapshot mapper preserves gateway runtime metadata from partial payloads", () => {
  const runtimes = mapOpenClawRuntimeSnapshotToRuntimes(
    {
      runtimes: [{
        id: "runtime-1",
        key: "agent:agent-1:main",
        title: "Gateway runtime",
        subtitle: "Partial snapshot",
        status: "running",
        updatedAt: 1_700_000_000_000,
        agentId: "agent-1",
        metadata: {
          partialFailure: true,
          failedSection: "artifacts"
        }
      }]
    },
    {
      agentConfig: [{ id: "agent-1", workspace: "/tmp/workspace", model: "openai/test" }],
      agentsList: [{ id: "agent-1", workspace: "/tmp/workspace", model: "openai/test" }],
      resolveWorkspaceId: () => "workspace-1"
    }
  );

  assert.equal(runtimes.length, 1);
  assert.equal((runtimes[0].metadata as Record<string, unknown>).partialFailure, true);
  assert.equal((runtimes[0].metadata as Record<string, unknown>).failedSection, "artifacts");
  assert.equal(runtimes[0].metadata.gatewayObjectKind, "runtime");
});

test("runtime snapshot mapper qualifies session models with the OpenClaw provider", () => {
  const runtimes = mapOpenClawRuntimeSnapshotToRuntimes(
    {
      sessions: [{
        key: "agent:agent-1:main",
        sessionId: "session-1",
        agentId: "agent-1",
        model: "Qwen/Qwen3.6-35B-A3B",
        modelProvider: "entrim",
        updatedAt: 1_700_000_000_000
      }]
    },
    {
      agentConfig: [{ id: "agent-1", workspace: "/tmp/workspace", model: "entrim/Qwen/Qwen3.6-35B-A3B" }],
      agentsList: [{ id: "agent-1", workspace: "/tmp/workspace", model: "entrim/Qwen/Qwen3.6-35B-A3B" }],
      resolveWorkspaceId: () => "workspace-1"
    }
  );

  assert.equal((runtimes[0] as RuntimeRecord | undefined)?.modelId, "entrim/Qwen/Qwen3.6-35B-A3B");
});

test("workspace bindings keep workspace, agent, and resolver shape stable", () => {
  const bindings = createMissionControlWorkspaceBindings([
    { id: "agent-1", workspace: "/tmp/acme", agentDir: "/tmp/acme/.openclaw/agents/agent-1", model: "openai/test" },
    { id: "agent-2", workspace: "/tmp/acme", agentDir: "/tmp/acme/.openclaw/agents/agent-2", model: "openai/test" },
    { id: "global-agent", workspace: "", agentDir: "/tmp/openclaw/agents/global-agent", model: "openai/test" }
  ]);

  assert.deepEqual(bindings.workspacePaths, ["/tmp/acme"]);
  assert.deepEqual(bindings.activeAgentIdsByWorkspacePath.get("/tmp/acme"), ["agent-1", "agent-2"]);
  assert.equal(bindings.resolveWorkspaceId("/tmp/acme"), "acme");
  assert.deepEqual(bindings.workspaceBoundAgents.map((agent) => agent.id), ["agent-1", "agent-2"]);
});

test("workspace hydration keeps runtime-only workspace context visible during rehydrate", async () => {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "agentos-runtime-only-workspace-"));
  tempRoots.push(workspaceRoot);
  await mkdir(path.join(workspaceRoot, ".openclaw"), { recursive: true });

  const bindings = createMissionControlWorkspaceBindings([]);
  const hydrated = await hydrateMissionControlWorkspaceGraph({
    bindings,
    agentConfig: [],
    sessions: [],
    hasOpenClawSignal: true,
    runtimes: [{
      id: "runtime-1",
      source: "turn",
      key: "task-1",
      title: "Gateway task",
      subtitle: "OpenClaw task update",
      status: "running",
      updatedAt: 1_700_000_000_000,
      ageMs: null,
      agentId: "missing-agent",
      workspaceId: "runtime-only-workspace",
      workspacePath: workspaceRoot,
      modelId: "openai/test",
      sessionId: "session-1",
      taskId: "task-1",
      metadata: {
        origin: "openclaw-runtime-snapshot"
      }
    }]
  });

  assert.equal(hydrated.workspaces.length, 1);
  assert.equal(hydrated.workspaces[0].id, "runtime-only-workspace");
  assert.equal(hydrated.workspaces[0].path, workspaceRoot);
  assert.deepEqual(hydrated.workspaces[0].activeRuntimeIds, ["runtime-1"]);
  assert.deepEqual(hydrated.workspaces[0].modelIds, ["openai/test"]);
  assert.equal(hydrated.workspaces[0].totalSessions, 1);
});

test("workspace hydration dedupes provider-qualified and runtime model aliases", async () => {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "agentos-model-alias-workspace-"));
  tempRoots.push(workspaceRoot);
  await mkdir(path.join(workspaceRoot, ".openclaw"), { recursive: true });

  const bindings = createMissionControlWorkspaceBindings([
    {
      id: "agent-1",
      workspace: workspaceRoot,
      agentDir: path.join(workspaceRoot, ".openclaw", "agents", "agent-1", "agent"),
      model: "entrim/Qwen/Qwen3.6-35B-A3B"
    },
    {
      id: "agent-2",
      workspace: workspaceRoot,
      agentDir: path.join(workspaceRoot, ".openclaw", "agents", "agent-2", "agent"),
      model: "entrim/Qwen/Qwen3.6-35B-A3B"
    }
  ]);
  const hydrated = await hydrateMissionControlWorkspaceGraph({
    bindings,
    agentConfig: [
      { id: "agent-1", workspace: workspaceRoot, model: "entrim/Qwen/Qwen3.6-35B-A3B" },
      { id: "agent-2", workspace: workspaceRoot, model: "entrim/Qwen/Qwen3.6-35B-A3B" }
    ],
    sessions: [],
    hasOpenClawSignal: true,
    runtimes: [{
      id: "runtime-1",
      source: "turn",
      key: "agent:agent-1:main",
      title: "Gateway task",
      subtitle: "OpenClaw task update",
      status: "running",
      updatedAt: 1_700_000_000_000,
      ageMs: null,
      agentId: "agent-1",
      workspacePath: workspaceRoot,
      modelId: "Qwen/Qwen3.6-35B-A3B",
      metadata: {}
    }]
  });

  assert.equal(hydrated.workspaces.length, 1);
  assert.deepEqual(hydrated.workspaces[0].modelIds, ["entrim/Qwen/Qwen3.6-35B-A3B"]);
});

function createRuntimeRecord(
  id: string,
  updatedAt: number,
  status: RuntimeRecord["status"]
): RuntimeRecord {
  return {
    id,
    source: "turn",
    key: id,
    title: id,
    subtitle: id,
    status,
    updatedAt,
    ageMs: null,
    agentId: "agent-1",
    workspaceId: "workspace-1",
    metadata: {}
  };
}
