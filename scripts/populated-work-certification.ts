import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createDisposableOpenClawEnvironment } from "@/scripts/lib/disposable-openclaw-env";
import type { OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import type { MissionControlSnapshot } from "@/lib/openclaw/types";

const repetitions = 20;
const scenarios = ["race", "lost", "disconnect", "401", "429", "missing"];
const model = "agentos-fixture/agentos-runtime-fixture";

async function worker(mode: string, url: string) {
  assert.equal(process.cwd(), process.env.HOME);
  assert.equal(process.env.OPENCLAW_STATE_DIR, path.resolve(".openclaw"));
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const { submitMissionDispatch } = await import("@/lib/openclaw/domains/mission-dispatch-workflow");
  const { setOpenClawAdapterForTesting } = await import("@/lib/openclaw/adapter/openclaw-adapter");
  const { setOpenClawCapabilityMatrixNativeCallerForTesting } = await import("@/lib/openclaw/application/capability-matrix-service");
  setOpenClawCapabilityMatrixNativeCallerForTesting(async () => ({ protocolVersion: 4, methods: ["chat.send"] }));
  const workspace = path.resolve("workspace");
  const snapshot = {
    mode: "live", generatedAt: new Date().toISOString(),
    diagnostics: { installed: true, loaded: true, rpcOk: true, health: "healthy",
      runtime: { stateWritable: true, sessionStoreWritable: true },
      modelReadiness: { ready: true, defaultModel: model, issues: [] } },
    agents: ["main", "restricted"].map(id => ({ id, name: id, workspaceId: "w", workspacePath: workspace, modelId: model, policy: { preset: "custom" } })),
    workspaces: [{ id: "w", name: "Fixture", path: workspace, agentIds: ["main", "restricted"] }],
    models: [{ id: model, available: false, tags: [], local: true }], channelAccounts: []
  } as unknown as MissionControlSnapshot;
  const deps = {
    getMissionControlSnapshot: async () => snapshot, resolveAgentForMission: () => "main",
    invalidateMissionControlCaches: () => {}
  };
  if (mode === "native") {
    snapshot.models[0].available = true;
    const { proveNativeWork } = await import("@/scripts/lib/populated-native-work");
    console.log(JSON.stringify(await proveNativeWork(repetitions, deps)));
    return;
  }
  const { NativeGatewayError } = await import("@/lib/openclaw/client/native-ws-gateway-errors");
  const results = [];
  for (const scenario of mode === "race" ? ["race"] : mode === "restart" ? scenarios : scenarios.slice(1)) {
    for (let i = 0; i < repetitions; i++) {
      const requestId = scenario + "-" + i;
      if (mode === "race") {
        const start = await fetch(url + "/barrier/" + i, { signal: AbortSignal.timeout(30000) });
        assert.equal(start.status, 204);
      }
      setOpenClawAdapterForTesting({
        async listModels() {
          if (scenario === "race") await delay(150);
          return { models: scenario === "missing" ? [] : [{ key: model, available: true, tags: [] }] };
        },
        async createSession(input: { key: string }) {
          return { key: input.key, sessionId: randomUUID() };
        },
        async runAgentTurn() {
          const response = await fetch(url + "/" + requestId, { method: "POST" });
          if (!response.ok) throw new NativeGatewayError("Provider returned " + response.status, { kind: response.status === 401 ? "auth" : "rate-limited" });
          return { runId: randomUUID(), status: "running", summary: "Accepted" };
        }
      } as unknown as OpenClawAdapter);
      const result = await submitMissionDispatch({ requestId, mission: "Check " + requestId, agentId: "main", workspaceId: "w", thinking: "off" }, deps, { allowCliFallback: false });
      if (["disconnect", "lost"].includes(scenario)) assert.equal(result.meta?.admissionState, "unknown");
      if (mode === "restart") assert.equal(result.meta?.idempotentReplay, true);
      assert.equal(result.status, scenario === "race" ? "running" : ["disconnect", "lost"].includes(scenario) ? "queued" : "stalled", result.summary);
      results.push([requestId, result.dispatchId, result.status, result.runId]);
    }
  }
  console.log(JSON.stringify(results));
}

async function certify() {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "agentos-work-"));
  const attempts = new Map<string, number>();
  const effects = new Map<string, number>();
  const barriers = new Map<string, ServerResponse>();
  const server = createServer((req, res) => {
    const id = req.url!.slice(1);
    if (id.startsWith("barrier/")) {
      const first = barriers.get(id);
      if (!first) {
        barriers.set(id, res);
        return;
      }
      barriers.delete(id);
      first.writeHead(204).end();
      res.writeHead(204).end();
      return;
    }
    attempts.set(id, (attempts.get(id) ?? 0) + 1);
    if (id.startsWith("disconnect-")) return res.destroy();
    if (/^(401|429)-/.test(id)) return res.writeHead(Number(id.slice(0, 3))).end();
    effects.set(id, (effects.get(id) ?? 0) + 1);
    if (id.startsWith("lost-")) return res.destroy();
    res.end("accepted");
  });
  try {
    await mkdir(path.join(root, "workspace"));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert(address && typeof address !== "string");
    const env = createDisposableOpenClawEnvironment({ homeDir: root, overrides: {
      TMPDIR: root, NODE_ENV: "test", AGENTOS_RUNTIME_DIR: path.join(root, "runtime"),
      OPENCLAW_STATE_DIR: path.join(root, ".openclaw"), OPENCLAW_CONFIG_PATH: path.join(root, ".openclaw/openclaw.json")
    } });
    const run = async (mode: string) => {
      const { stdout } = await promisify(execFile)(process.execPath, [
        "-r", path.resolve("tests/register-paths.cjs"), "-r", require.resolve("jiti/register.js"),
        path.resolve(process.argv[1]), mode, "http://127.0.0.1:" + address.port
      ], { cwd: root, env, timeout: 600000 });
      return JSON.parse(stdout.trim().split("\n").at(-1)!);
    };
    const proofs = await run("native");
    assert.equal(proofs.length, repetitions * 2);
    for (const field of ["runId", "sessionId", "dispatchId"]) {
      assert.equal(new Set(proofs.map((row: Record<string, string>) => row[field])).size, proofs.length);
    }
    console.log("Native proofs", proofs.length);
    const races = await Promise.allSettled([run("race"), run("race")]);
    const [first, second] = races.map(result => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
    assert.equal(first.length, repetitions);
    assert.equal(barriers.size, 0);
    assert.deepEqual(first, second, "Concurrent submissions must share a single dispatch");
    const failures = await run("failures");
    const replay = await run("restart");
    assert.equal(replay.length, scenarios.length * repetitions);
    assert.deepEqual(replay, [...first, ...failures]);
    console.log("Fresh process verified", replay.length, "persisted submissions");
    for (const scenario of scenarios) {
      for (let i = 0; i < repetitions; i++) {
        const id = scenario + "-" + i;
        assert.equal(attempts.get(id) ?? 0, scenario === "missing" ? 0 : 1, id);
        assert.equal(effects.get(id) ?? 0, ["race", "lost"].includes(scenario) ? 1 : 0, id);
      }
      console.log("Adapter simulation passed", scenario, repetitions);
    }
    if (process.env.AGENTOS_WORK_EVIDENCE) {
      await writeFile(process.env.AGENTOS_WORK_EVIDENCE, JSON.stringify({
        repetitions, native: proofs, adapterSimulation: {
          scenarios, replayed: replay.length, attempts: Object.fromEntries(attempts), effects: Object.fromEntries(effects)
        }
      }, null, 2) + "\n");
    }
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
}

(process.argv[2] ? worker(process.argv[2], process.argv[3]) : certify()).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
