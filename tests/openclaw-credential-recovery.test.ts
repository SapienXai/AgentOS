import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { enableInstanceProtection } from "@/lib/security/instance-protection";
import { resolveAgentOsActorContext } from "@/lib/security/agentos-actor";
import { setOpenClawAdapterForTesting, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { normalizeGatewayTurnEvent } from "@/lib/openclaw/client/native-ws-gateway-mappers";
import { readLocalCredentialOwner, recoverChatCredentialAuthority, recoverCurrentConnection } from "@/lib/openclaw/application/credential-recovery-service";

const owner = async () => ({
  key: "fixture", actor: {
    actorId: "owner", authenticated: true, kind: "instance-operator", username: null, displayName: null,
    agentOsRole: "owner", authenticationMethod: "instance-session"
  }
} as const);

async function isolateAudit(t: TestContext) {
  const previous = process.env.AGENTOS_RUNTIME_DIR;
  const dir = await mkdtemp(join(tmpdir(), "agentos-recovery-"));
  process.env.AGENTOS_RUNTIME_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.AGENTOS_RUNTIME_DIR;
    else process.env.AGENTOS_RUNTIME_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
}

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
  await isolateAudit(t);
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


test("only the admitted native chat error can identify an OpenAI credential authority failure", () => {
  const errorMessage = "All models failed (1): openai/test: OAuth token refresh failed for openai: Auth profile credential authority is unavailable; retry after owner recovery. Please try again or re-authenticate. (auth)";
  const marked = (overrides: Record<string, unknown>, event = "chat") =>
    normalizeGatewayTurnEvent({ type: "event", event, payload: {
      state: "error", sessionKey: "session", runId: "turn", errorMessage, ...overrides
    } }, "session", "turn")?.payload.credentialAuthorityUnavailable;
  assert.equal(marked({}), true);
  for (const overrides of [
    { state: "final" }, { runId: "other" }, { sessionKey: undefined }, { runId: undefined },
    { message: { role: "assistant", content: errorMessage } }, { errorMessage: undefined, summary: errorMessage },
    { errorMessage: "Provider openai has auth issue (skipping all models)" },
    { errorMessage: "OAuth token refresh failed for openai: invalid_grant" },
    { errorMessage: "A tool printed " + errorMessage }
  ]) assert.ok(!marked(overrides));
  assert.ok(!marked({}, "agent"));
});

test("chat repair requires a fresh matching profile probe before restarting and verifies recovery without replay", async t => {
  await isolateAudit(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 300_000 });
  for (const status of ["ok", "quota", "timeout", "other-profile", "auth"]) {
    const { adapter, calls } = fixture();
    const original = adapter.call.bind(adapter);
    adapter.call = (async (method, params, options) => {
      const result = await original(method, params, options);
      if (method !== "models.probe" || calls.includes("restart")) return result;
      const probeStatus = status === "other-profile" ? "auth" : status;
      return { provider: "openai", status: probeStatus, results: [
        { profileId: status === "other-profile" ? "other" : "current", status: probeStatus }
      ] };
    }) as OpenClawAdapter["call"];
    const outcome = await recoverCurrentConnection(adapter, new AbortController().signal, owner, "worker", "chat");
    assert.equal(calls.includes("restart"), status === "auth", status);
    assert.equal(outcome, ["ok", "auth"].includes(status) ? "verified" : "unverified");
    assert.equal(calls.filter(name => name === "models.probe").length, status === "auth" ? 2 : 1);
  }
});

test("private chat recovery is bound to the approved owner session and Gateway, leaving onboarding local", async t => {
  await isolateAudit(t);
  const host = "mac.agentos-test.ts.net";
  const origin = "https://" + host;
  const before = { ...process.env };
  t.after(() => {
    setOpenClawAdapterForTesting(null);
    for (const key of ["AGENTOS_DESKTOP", "AGENTOS_TRUSTED_OPERATOR_ORIGINS"]) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  });
  delete process.env.AGENTOS_DESKTOP;
  process.env.AGENTOS_TRUSTED_OPERATOR_ORIGINS = origin;
  const { session } = await enableInstanceProtection({ username: "fixture-owner", password: "fixture password" });
  const request = (extra = {}) => new Request(origin + "/api/agents/worker/chat", {
    method: "POST", headers: { origin, host, "x-forwarded-host": host, "x-forwarded-proto": "https",
      "x-forwarded-for": "100.64.0.10", cookie: "agentos_instance_session=" + session, ...extra }
  });
  const actor = await resolveAgentOsActorContext(request());
  assert.ok(actor);
  const { adapter, calls } = fixture();
  setOpenClawAdapterForTesting(adapter);
  const connection = adapter.getConnectionIdentity!();
  const recover = (changes = {}) => recoverChatCredentialAuthority(request(changes), actor.actorId, "worker", connection);
  assert.equal((await readLocalCredentialOwner(request())).reason, "local-required");
  for (const changes of [{ cookie: "" }, { origin: "https://cross.example" }, { "tailscale-funnel-request": "1" },
    { "x-forwarded-for": "203.0.113.1" }]) assert.notEqual(await recover(changes), "verified");
  assert.equal(await recoverChatCredentialAuthority(request(), actor.actorId, "worker", { ...connection, connectionId: "old" }), "unverified");
  assert.equal(calls.length, 0);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 600_000 });
  assert.equal(await recover(), "verified");
  assert.equal(calls.filter(call => call === "models.probe").length, 1);
  assert.ok(!calls.includes("restart"));
});
