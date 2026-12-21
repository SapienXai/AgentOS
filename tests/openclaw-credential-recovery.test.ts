import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { recoverCurrentConnection } from "@/lib/openclaw/application/credential-recovery-service";

const owner = async () => ({
  key: "fixture", actor: {
    actorId: "owner", authenticated: true, kind: "instance-operator", username: null, displayName: null,
    agentOsRole: "owner", authenticationMethod: "instance-session"
  }
} as const);

const idle = { safe: true, counts: { totalActive: 0 }, blockers: [] };
function fixture(preflight: unknown = idle) {
  const calls: string[] = [];
  let generation = 1;
  const state = { valid: true, appliedConfigHash: "a", device: "device", probeId: "current", healthy: true };
  const client = { getOperatorIdentity: async () => ({
    connectionId: "test-" + generation, authenticated: true, deviceId: state.device, source: "native-handshake"
  }) };
  const adapter = {
    getNativeHealth: async () => ({ ok: state.healthy }),
    getNativeStatus: async () => ({}),
    getConfigSnapshot: async () => ({ valid: state.valid, configRevisionHash: "a", appliedConfigHash: state.appliedConfigHash }),
    getConnectionIdentity: () => ({ client, connectionId: "test-" + generation }),
    getNativeConnectionGeneration: () => generation,
    subscribeNativeRuntimeEvents() { throw Error("Already reconnected"); },
    async getNativeGatewayRestartPreflight() { calls.push("preflight"); return preflight; },
    async requestNativeGatewayRestart(input: { skipDeferral: boolean }, options: { expectedConnectionGeneration: number; allowCliFallback: boolean }) {
      calls.push("restart");
      assert.equal(input.skipDeferral, false);
      assert.equal(options.allowCliFallback, false);
      assert.equal(options.expectedConnectionGeneration, 1);
      generation++;
      return { status: "accepted" };
    },
    async call(method: string, params: Record<string, unknown>, options: { allowCliFallback: boolean }) {
      calls.push(method);
      assert.equal(options.allowCliFallback, false);
      assert.equal(params.agentId, "worker");
      if (method === "models.authStatus") return { providers: [{
        provider: "openai", effectiveProfileOrder: ["current"], profiles: [
          { profileId: "staged", status: "missing", reasonCode: "setup_inactive" },
          { profileId: "current", status: "ok" }
        ]
      }] };
      assert.deepEqual(params, { agentId: "worker", provider: "openai", profileId: "current" });
      return { provider: "openai", status: "ok", results: [{ profileId: state.probeId, status: "ok" }] };
    }
  } as unknown as OpenClawAdapter;
  return { calls, adapter, state };
}

test("recovery refuses ambiguous or busy preflight, pending config, cancellation and loss of owner", async () => {
  for (const preflight of [null, {}, { ...idle, safe: false }, { ...idle, counts: { totalActive: 1 } }, { ...idle, blockers: ["busy"] }]) {
    const { calls, adapter } = fixture(preflight);
    const result = await recoverCurrentConnection(adapter, new AbortController().signal, owner, "worker");
    assert.equal(result, preflight && "safe" in preflight ? "busy" : "unverified");
    assert.ok(!calls.includes("restart"));
  }
  const { calls, adapter, state } = fixture();
  state.appliedConfigHash = "b";
  assert.equal(await recoverCurrentConnection(adapter, new AbortController().signal, owner, "worker"), "unverified");
  state.appliedConfigHash = "a";
  assert.equal(await recoverCurrentConnection(adapter, new AbortController().signal, async () => null, "worker"), "local-required");
  assert.equal(await recoverCurrentConnection(adapter, AbortSignal.abort(), owner, "worker"), "unverified");
  assert.ok(!calls.includes("restart"));
});

test("one idle native restart must reconnect and probe the same effective profile without replaying chat or activation", async t => {
  const previous = process.env.AGENTOS_RUNTIME_DIR;
  const dir = await mkdtemp(join(tmpdir(), "agentos-recovery-"));
  process.env.AGENTOS_RUNTIME_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.AGENTOS_RUNTIME_DIR;
    else process.env.AGENTOS_RUNTIME_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { calls, adapter } = fixture();
  const recover = () => recoverCurrentConnection(adapter, new AbortController().signal, owner, "worker");
  assert.deepEqual(await Promise.all([recover(), recover()]), ["verified", "cooldown"]);
  assert.equal(await recover(), "cooldown");
  assert.equal(calls.filter(call => call === "restart").length, 1);
  assert.deepEqual(calls.filter(call => call !== "models.authStatus"), ["preflight", "restart", "models.probe"]);

  for (const issue of ["different-profile", "unhealthy"] as const) {
    t.mock.timers.tick(61_000);
    const next = fixture();
    if (issue === "different-profile") next.state.probeId = "staged";
    else next.state.healthy = false;
    assert.equal(await recoverCurrentConnection(next.adapter, new AbortController().signal, owner, "worker"), "unverified");
    assert.equal(next.calls.includes("models.probe"), issue === "different-profile");
  }
});
