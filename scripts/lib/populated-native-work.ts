import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createOfficialBackedOpenClawGatewayClient } from "@/lib/openclaw/client/official-gateway-factory";
import { getWorkerEffectiveCapabilities } from "@/lib/openclaw/application/worker-capability-service";
import { OPENCLAW_TARGET_VERSION } from "@/lib/openclaw/versions";
import { createOpenClawRuntimeProviderFixture } from "@/scripts/openclaw-runtime-provider-fixture";
import { isDisposableProcessStopped, stopDisposableProcess } from "./disposable-openclaw-env";

import { GatewayBackedOpenClawAdapter, setOpenClawAdapterForTesting } from "@/lib/openclaw/adapter/openclaw-adapter";
import { submitMissionDispatch, type MissionDispatchWorkflowDependencies } from "@/lib/openclaw/domains/mission-dispatch-workflow";
import type { OpenClawModelAuthStatusPayload } from "@/lib/openclaw/client/types";
import { extractMissionCommandPayloads } from "@/lib/openclaw/domains/mission-dispatch-model";
import { buildTaskRecords } from "@/lib/openclaw/domains/task-records";
import { buildMissionDispatchRuntimes } from "@/lib/openclaw/domains/mission-dispatch-runtime";
import { buildObservedMissionDispatchRuntime, persistMissionDispatchObservation, readMissionDispatchRecordById, reconcileMissionDispatchRuntimeState, writeMissionDispatchRecord } from "@/lib/openclaw/domains/mission-dispatch-lifecycle";

export async function proveNativeWork(repetitions: number, deps: MissionDispatchWorkflowDependencies) {
  const workspace = path.resolve("workspace");
  const config = path.resolve(".openclaw/openclaw.json");
  assert.equal(process.env.OPENCLAW_CONFIG_PATH, config);
  await mkdir(path.dirname(config), { recursive: true });
  const socket = net.createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  assert(address && typeof address !== "string");
  const { port } = address;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const token = randomUUID();
  let nonce = "";
  const fixture = await createOpenClawRuntimeProviderFixture({
    resolveResponse(_prompt, messages) {
      const tool = Array.isArray(messages) && messages.findLast(m => m.role === "tool" || m.role === "toolResult");
      if (!tool) return { toolCall: { id: "call_proof", name: "read", arguments: { path: "proof.txt" } } };
      const body = JSON.stringify(tool.content);
      if (body.includes(nonce)) return { content: "READ " + nonce };
      return { content: /denied|not available|not found|not allowed|unknown tool/i.test(body) ? "DENIED" : "UNEXPECTED" };
    }
  });
  const provider = "agentos-fixture";
  const connect = () => createOfficialBackedOpenClawGatewayClient({
    url: "ws://127.0.0.1:" + port, token, role: "operator", scopes: ["operator.admin", "operator.read", "operator.write"],
    timeoutMs: 10000, clientName: "gateway-client", clientVersion: "0.1.0-agentos-certification", sharedStateMode: "read-only"
  });
  let client = connect();
  let child: ReturnType<typeof spawn> | null = null;
  try {
    const profiles = ["main", "restricted"].map(id => provider + ":" + id);
    const authDir = path.resolve(".openclaw/agents/main/agent");
    await mkdir(authDir, { recursive: true });
    await writeFile(path.join(authDir, "auth-profiles.json"), JSON.stringify({
      version: 1, profiles: Object.fromEntries(profiles.map(profile => [profile, { type: "api_key", provider, key: randomUUID() }]))
    }), { mode: 0o600 });
    await writeFile(config, JSON.stringify({
      gateway: { mode: "local", bind: "loopback", auth: { mode: "token", token } },
      auth: { profiles: Object.fromEntries(profiles.map(id => [id, { provider, mode: "api_key" }])) },
      agents: { defaults: { workspace, model: { primary: provider + "/" + fixture.modelId } },
        entries: { main: { workspace, tools: { allow: ["read"] } }, restricted: { workspace, tools: { deny: ["read"] } } } },
      models: { providers: { [provider]: { baseUrl: fixture.baseUrl, api: "openai-completions",
        models: [{ id: fixture.modelId, name: "Proof fixture", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 128 }] } } },
      cron: { enabled: false }
    }), { mode: 0o600 });
    const cli = path.resolve(path.dirname(process.argv[1]), "../packages/openclaw-agentos/node_modules/openclaw/openclaw.mjs");
    // Only the disposable fixture needs its seeded profiles migrated to the pinned store.
    await new Promise<void>((resolve, reject) => execFile(process.execPath,
      [cli, "doctor", "--repair", "--non-interactive", "--no-workspace-suggestions"],
      { cwd: workspace, timeout: 60000 }, error => error ? reject(new Error("Fixture migration failed")) : resolve()));
    const startGateway = async () => {
      child = spawn(process.execPath, [cli,
        "gateway", "run", "--port", String(port), "--bind", "loopback", "--auth", "token"], {
        cwd: workspace, env: { ...process.env, OPENCLAW_GATEWAY_TOKEN: token }, stdio: ["ignore", "ignore", "pipe"]
      });
      let diagnostic = "";
      child.stderr!.on("data", chunk => { diagnostic = (diagnostic + chunk).slice(-1400); });
      for (let i = 0; i < 240; i++) {
        if (isDisposableProcessStopped(child)) throw new Error(diagnostic.replaceAll(token, "[redacted]"));
        if (await fetch("http://127.0.0.1:" + port + "/healthz").then(r => r.ok, () => false)) break;
        if (i === 239) throw new Error("Disposable Gateway readiness timed out");
        await delay(250);
      }
      const hello = await client.probeNativeHandshake({ timeoutMs: 10000 });
      assert.equal(hello.server?.version, OPENCLAW_TARGET_VERSION);
    };
    await startGateway();
    setOpenClawAdapterForTesting(new GatewayBackedOpenClawAdapter(() => client));
    const auth = await client.callNative<OpenClawModelAuthStatusPayload>("models.authStatus", { agentId: "main" }, {}, { safety: "read", timeoutMs: 10000 });
    const observed = auth.providers?.find(row => row.provider === provider)?.profiles ?? [];
    for (const id of profiles) assert(observed.some(row => row.profileId === id && row.status === "static"), "Native profile missing or unavailable: " + observed.map(row => row.status).join(","));
    const proofs = [];
    for (let i = 0; i < repetitions; i++) {
      nonce = randomUUID();
      await writeFile(path.join(workspace, "proof.txt"), nonce);
      const admissions = [];
      for (const agentId of ["main", "restricted"]) {
        const id = randomUUID();
        const options = { allowCliFallback: false, timeoutMs: 30000 };
        const input = {
          requestId: id, agentId, workspaceId: "w", thinking: "off" as const,
          mission: (agentId === "main" ? "Read proof.txt " : "Verify read of proof.txt is denied ") + id
        };
        const result = await submitMissionDispatch(input, deps, options);
        assert(result.runId && result.dispatchId, result.summary);
        const created = await readMissionDispatchRecordById(result.dispatchId);
        const sessionKey = created?.sessionKey;
        assert(sessionKey?.startsWith("agent:" + agentId + ":") && created?.sessionId);
        assert.equal(created.result?.runId, result.runId);
        const wait = await client.callNative<{status:string}>("agent.wait", { runId: result.runId, timeoutMs: 25000 }, options, { safety: "read", timeoutMs: 30000 });
        assert.equal(wait.status, "ok");
        const history = await client.callNative<{sessionId:string; messages: {role:string; isError?:boolean; provider:string; model:string; content:{text:string}[]}[]}>(
          "chat.history", { sessionKey, limit: 20 }, options, { safety: "read", timeoutMs: 10000 });
        const last = history.messages.at(-1);
        assert.equal(history.sessionId, created.sessionId);
        assert.equal(last?.role, "assistant");
        assert.equal(last.provider, provider);
        assert.equal(last.model, fixture.modelId);
        const answer = last.content.map(part => part.text).join("").trim();
        if (agentId === "main") assert.equal(answer, "READ " + nonce);
        else {
          assert(!JSON.stringify(history).includes(nonce));
          assert.match(answer, /^DENIED$|can't use the tool "read" here because it isn't available/);
        }
        // Compare the employee projection with the tool outcome for this exact session.
        // Sample both policies once, without multiplying inventory RPCs across restarts.
        if (i === 0) {
          const access = await getWorkerEffectiveCapabilities(agentId, { sessionKey });
          assert.equal(access.sources.toolsEffective, "native");
          const read = access.capabilities.find(item => item.evidence.tool?.toolIds?.includes("read"));
          assert.ok(read, "Missing read capability in the native inventory");
          if (agentId === "main") assert.equal(read.status, "available");
          else assert.ok(read.status === "blocked" || read.status === "unavailable",
            "The restricted worker cannot read the proof file but the session projection did not reflect that");
        }
        await reconcileMissionDispatchRuntimeState(created, {
          id: "runtime:gateway:" + result.runId, source: "turn", key: sessionKey!, title: created.mission,
          subtitle: answer, status: "completed", updatedAt: Date.now(), ageMs: 0, agentId,
          sessionId: history.sessionId, runId: result.runId, modelId: last.provider + "/" + last.model,
          metadata: { nativeFinalText: answer }
        });
        const closed = await readMissionDispatchRecordById(created.id);
        // A denied tool can produce a successful assistant reply but still fail the operation.
        const denied = agentId === "restricted" && history.messages.some(message =>
          message.role === "toolResult" && message.isError === true);
        const expectedStatus = denied ? "stalled" : "completed";
        assert.equal(closed?.status, expectedStatus);
        if (denied) assert.match(closed.error ?? "", /read.*(?:not found|denied|not allowed|not available)/i);
        assert.equal(closed.result?.runId, result.runId);
        assert.equal(extractMissionCommandPayloads(closed.result).at(-1)?.text, answer);
        admissions.push({ input, sessionKey, answer, result, sessionId: history.sessionId, created, expectedStatus });
        proofs.push({ agentId, dispatchId: result.dispatchId, runId: result.runId, sessionId: created.sessionId, model: last.provider + "/" + last.model });
      }
      // Terminate the actual loopback Gateway with the client attached. A new
      // handshake and persisted history must prove recovery without a new turn.
      const calls = fixture.stats.requestCount;
      await stopDisposableProcess(child);
      // Simulate a lost local completion write. Preserve only the earlier admission receipt.
      const interrupted = admissions[0].created;
      await writeMissionDispatchRecord({ ...interrupted, status: "queued", admissionState: "unknown",
        error: "Completion not observed before disconnect" });
      client.close("Restart fixture");
      client = connect();
      await startGateway();
      const pending = await readMissionDispatchRecordById(interrupted.id);
      assert(pending && pending.admissionState === "unknown");
      const restoredRuntimes = await buildMissionDispatchRuntimes([], [pending], {
        buildObservedRuntime: buildObservedMissionDispatchRuntime,
        persistObservation: persistMissionDispatchObservation,
        reconcileRuntimeState: reconcileMissionDispatchRuntimeState
      });
      const recovered = await readMissionDispatchRecordById(interrupted.id);
      assert.equal(recovered?.admissionState, "accepted");
      assert.equal(recovered?.status, "completed");
      assert.equal(extractMissionCommandPayloads(recovered?.result).at(-1)?.text, admissions[0].answer);
      const [restoredTask] = buildTaskRecords(restoredRuntimes, []);
      assert.equal(restoredTask.metadata.dispatchResultRunId, admissions[0].result.runId);
      assert.equal(restoredTask.metadata.dispatchResultSessionId, admissions[0].sessionId);
      assert.deepEqual(restoredTask.runIds, [admissions[0].result.runId]);
      assert.equal(restoredTask.metadata.dispatchResultText, admissions[0].answer);
      for (const entry of admissions) {
        const replay = await submitMissionDispatch(entry.input, deps, { allowCliFallback: false });
        assert.equal(replay.meta?.idempotentReplay, true);
        assert.equal(replay.status, entry.expectedStatus);
        assert.equal(replay.dispatchId, entry.result.dispatchId);
        assert.equal(replay.runId, entry.result.runId);
        const restored = await client.callNative<{ sessionId: string; messages: { content: { text: string }[] }[] }>(
          "chat.history", { sessionKey: entry.sessionKey, limit: 20 }, {}, { safety: "read", timeoutMs: 10000 });
        assert.equal(restored.sessionId, entry.sessionId);
        assert.equal(restored.messages.at(-1)?.content.map(part => part.text).join("").trim(), entry.answer);
      }
      assert.equal(fixture.stats.requestCount, calls, "Replay must not invoke the provider");
      console.log("Gateway proof and restart", i + 1);
    }
    return proofs;
  } finally {
    client.close("Certification complete");
    await stopDisposableProcess(child);
    await fixture.close();
  }
}
