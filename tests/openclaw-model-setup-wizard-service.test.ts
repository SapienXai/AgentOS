import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  advanceModelSetupWizardSession,
  cancelModelSetupWizardSession,
  resetModelSetupWizardSessionsForTesting,
  startModelSetupWizard,
  startSavedChatGptSignIn
} from "@/lib/openclaw/application/model-setup-wizard-service";
import { setOpenClawAdapterForTesting, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";

afterEach(async () => {
  await resetModelSetupWizardSessionsForTesting();
  setOpenClawAdapterForTesting(null);
});

function createAdapter(options: {
  getConnectionIdentity?: () => { client: object; connectionId: string | null };
  onCall?: (method: string, params: Record<string, unknown>) => unknown;
}) {
  return {
    getConnectionIdentity: options.getConnectionIdentity,
    call: async <T>(method: string, params: Record<string, unknown>) => options.onCall?.(method, params) as T
  } as OpenClawAdapter;
}

test("server-owned setup sessions reject arbitrary follow-up session ids", async () => {
  const adapter = createAdapter({
    onCall: (method, params) => {
      if (method.endsWith(".start")) {
        return {
          sessionId: params.sessionId,
          done: false,
          status: "running",
          step: { id: "account", type: "select", options: [{ value: "personal", label: "Personal" }] }
        };
      }
      if (method === "wizard.cancel") return { status: "cancelled" };
      throw new Error(`Unexpected method ${method}`);
    }
  });
  setOpenClawAdapterForTesting(adapter);

  const started = await startModelSetupWizard({ method: "openclaw.setup.auth.start", authChoice: "provider-oauth" });
  assert.match(started.sessionId, /^[0-9a-f-]{36}$/);
  await assert.rejects(
    () => advanceModelSetupWizardSession("not-created-by-agentos", { stepId: "account", value: "personal" }),
    /no longer active/
  );
  await cancelModelSetupWizardSession(started.sessionId);
});

test("setup sessions are bound to the AgentOS actor that started them", async () => {
  const adapter = createAdapter({
    onCall: (method, params) => {
      if (method === "openclaw.setup.auth.start") {
        return {
          sessionId: params.sessionId,
          done: false,
          status: "running",
          step: { id: "account", type: "select", options: [{ value: "personal", label: "Personal" }] }
        };
      }
      if (method === "wizard.cancel") return { status: "cancelled" };
      throw new Error(`Unexpected method ${method}`);
    }
  });
  setOpenClawAdapterForTesting(adapter);

  const started = await startModelSetupWizard({
    actorId: "actor-a",
    method: "openclaw.setup.auth.start",
    authChoice: "provider-oauth"
  });
  await assert.rejects(
    () => advanceModelSetupWizardSession(started.sessionId, undefined, undefined, "actor-b"),
    /not owned by this AgentOS actor/
  );
  await cancelModelSetupWizardSession(started.sessionId, "actor-a");
});

test("interactive sign-in presents the native device code before waiting for authorization", async () => {
  const codeStep = {
    id: "show-device-code",
    type: "progress",
    executor: "gateway",
    externalUrl: "https://auth.openai.com/codex/device",
    deviceCode: { code: "TEST-CODE", expiresInMinutes: 10 }
  };
  const results = [
    { done: false, status: "running", step: codeStep },
    { done: false, status: "running", step: { ...codeStep, id: "waiting-for-authorization" } },
    { done: true, status: "done", modelActivation: { modelRef: "openai/gpt-test" } }
  ];
  let nextCalls = 0;
  setOpenClawAdapterForTesting(createAdapter({
    onCall(method, params) {
      if (method === "openclaw.setup.auth.start") {
        return {
          sessionId: params.sessionId,
          done: false,
          status: "running",
          step: { id: "preparing", type: "progress", executor: "gateway" }
        };
      }
      assert.equal(method, "wizard.next");
      assert.equal(params.answer, undefined);
      nextCalls += 1;
      return results.shift();
    }
  }));

  const started = await startModelSetupWizard({
    method: "openclaw.setup.auth.start",
    authChoice: "openai",
    presentDeviceCodes: true
  });
  assert.deepEqual(started.wizard.step, codeStep);
  assert.equal(nextCalls, 1);

  const finished = await advanceModelSetupWizardSession(started.sessionId);
  assert.equal(finished.status, "done");
  assert.equal(finished.modelActivation?.modelRef, "openai/gpt-test");
  assert.equal(nextCalls, 3);
});

test("saved ChatGPT sign-in resumes with the Gateway model and keeps its activation confirmation", async () => {
  const profileId = "openai:setup-eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
  const kind = `saved-auth:${encodeURIComponent(profileId)}`;
  const confirmStep = { id: "activate", type: "confirm", message: "Connection verified. Activate this saved sign-in?" };
  const adapter = createAdapter({
    onCall(method, params) {
      if (method === "openclaw.setup.activate.start") {
        assert.equal(params.kind, kind);
        assert.equal(params.modelRef, "openai/test-model");
        assert.equal(params.agentId, "employee");
        return { sessionId: params.sessionId, done: false, status: "running", step: confirmStep };
      }
      if (method === "wizard.cancel") return { status: "cancelled" };
      throw new Error(`Unexpected method ${method}`);
    }
  });
  setOpenClawAdapterForTesting({
    ...adapter,
    getGatewaySurfacePort: () => ({
      canProbeNativeGateway: () => true,
      probeNativeGateway: async (method: string, params: unknown) => {
        assert.equal(method, "openclaw.setup.detect");
        assert.deepEqual(params, { agentId: "employee" });
        return { candidates: [{ kind, label: "Saved Sign in with ChatGPT sign-in", modelRef: "openai/test-model" }] };
      }
    })
  } as unknown as OpenClawAdapter);

  await assert.rejects(() => startSavedChatGptSignIn({ profileId: "openai:someone", actorId: "owner", agentId: "employee" }), /staged ChatGPT sign-in/);
  const started = await startSavedChatGptSignIn({ profileId, actorId: "owner", agentId: "employee" });
  assert.deepEqual(started.wizard.step, confirmStep);
  await cancelModelSetupWizardSession(started.sessionId, "owner");
});

test("connection changes stop the old wizard before an answer crosses Gateway identities", async () => {
  let client: object = {};
  let nextCalls = 0;
  const adapter = createAdapter({
    getConnectionIdentity: () => ({ client, connectionId: "gateway-a" }),
    onCall: (method, params) => {
      if (method === "openclaw.setup.auth.start") {
        return {
          sessionId: params.sessionId,
          done: false,
          status: "running",
          step: { id: "account", type: "select", options: [{ value: "personal", label: "Personal" }] }
        };
      }
      if (method === "wizard.next") {
        nextCalls += 1;
        return { done: true, status: "done", modelActivation: { modelRef: "provider/model" } };
      }
      if (method === "wizard.cancel") return { status: "cancelled" };
      throw new Error(`Unexpected method ${method}`);
    }
  });
  setOpenClawAdapterForTesting(adapter);

  const started = await startModelSetupWizard({ method: "openclaw.setup.auth.start", authChoice: "provider-oauth" });
  client = {};
  await assert.rejects(
    () => advanceModelSetupWizardSession(started.sessionId, { stepId: "account", value: "personal" }),
    /reconnected while provider setup was in progress/
  );
  assert.equal(nextCalls, 0);
});

const authorityFailure = "Your sign-in is saved. OAuth token refresh failed for openai: Auth profile credential authority is unavailable; retry after owner recovery. Please try again or re-authenticate.";

test("the Models wizard diagnoses a saved grant and invokes recovery once for its original agent", async () => {
  const calls: string[] = [];
  setOpenClawAdapterForTesting(createAdapter({
    onCall(method, params) {
      calls.push(method);
      if (method === "openclaw.setup.auth.start") return { sessionId: params.sessionId,
        done: false, status: "running", step: { id: "activate", type: "confirm", message: "Activate?" } };
      if (method === "wizard.next") return { done: true, status: "error", error: authorityFailure };
      throw new Error("Unexpected call");
    }
  }));
  const { sessionId } = await startModelSetupWizard({
    method: "openclaw.setup.auth.start", authChoice: "openai-token-sharing", agentId: "worker", actorId: "owner"
  });
  const recover = async (agent?: string) => { calls.push("recover:" + agent); return "verified" as const; };
  await assert.rejects(advanceModelSetupWizardSession(sessionId, undefined, undefined, "other", recover), /not owned/);
  const result = await advanceModelSetupWizardSession(sessionId, { stepId: "activate", value: true }, undefined, "owner", recover);
  assert.deepEqual(calls, ["openclaw.setup.auth.start", "wizard.next", "recover:worker"]);
  assert.equal(result.credentialRecovery, "verified");
  assert.equal(result.modelActivation, undefined, "checking the existing route never promotes the new grant");
  assert.doesNotMatch(result.error ?? "", /credential authority|token refresh/i);
  await assert.rejects(advanceModelSetupWizardSession(sessionId, undefined, undefined, "owner", recover), /no longer active/);
});

test("only a native saved activation may omit the saved-grant prefix", async () => {
  const error = authorityFailure.replace("Your sign-in is saved. ", "");
  const profileId = "openai:setup-00000000-0000-0000-0000-000000000001";
  const kind = "saved-auth:" + encodeURIComponent(profileId);
  let failure = error;
  const calls: Array<string | undefined> = [];
  const recoverCredentials = async (agentId?: string) => { calls.push(agentId); return "busy" as const; };
  setOpenClawAdapterForTesting({
    ...createAdapter({ onCall: (_, params) => ({ sessionId: params.sessionId, status: "error", done: true, error: failure }) }),
    getGatewaySurfacePort: () => ({
      canProbeNativeGateway: () => true,
      probeNativeGateway: async () => ({ candidates: [{ kind, label: "Saved Sign in with ChatGPT sign-in", modelRef: "openai/test" }] })
    })
  } as unknown as OpenClawAdapter);
  const input = { actorId: "owner", agentId: "worker", recoverCredentials };
  for (const [authChoice, message] of [
    ["openai-token-sharing", error], ["openai-token-sharing", "OAuth token refresh failed for openai: 401"],
    ["other-provider", authorityFailure]
  ]) {
    failure = message;
    await startModelSetupWizard({ ...input, method: "openclaw.setup.auth.start", authChoice });
  }
  assert.deepEqual(calls, []);
  failure = error;
  const result = await startSavedChatGptSignIn({ ...input, profileId });
  assert.deepEqual(calls, ["worker"]);
  assert.equal(result.wizard.credentialRecovery, "busy");
  assert.match(result.wizard.error ?? "", /Wait for active work/);
});

test("ChatGPT callback must match this wizard, state, port and exact client prompt", async () => {
  const redirect = "http://localhost:41213/auth/callback";
  const externalUrl = "https://auth.openai.com/api/accounts/authorize?" + new URLSearchParams({
    redirect_uri: redirect, client_id: "fixture", state: "one", nonce: "nonce",
    code_challenge: "challenge", code_challenge_method: "S256", response_type: "code"
  });
  const answers: unknown[] = [];
  setOpenClawAdapterForTesting(createAdapter({ onCall(method, params) {
    if (method.endsWith(".start")) return { sessionId: params.sessionId, done: false, status: "running",
      step: { id: "callback", type: "text", externalUrl } };
    if (method === "wizard.next") answers.push(params.answer);
    return { status: "done", done: true };
  } }));
  const { sessionId } = await startModelSetupWizard({ method: "openclaw.setup.auth.start",
    authChoice: "openai-token-sharing", actorId: "owner" });
  const send = (value: string, stepId = "callback") =>
    advanceModelSetupWizardSession(sessionId, { stepId, value }, undefined, "owner");
  const valid = redirect + "?code=value&state=one";
  for (const value of [valid.replace("41213", "41500"), valid.replace("localhost", "example.org"),
    valid.replace("one", "old"), valid + "&state=one", valid + "&code=other", valid + "#fragment", "value"]) {
    const response = await send(value);
    assert.equal(response.done, false);
    assert.match(response.error ?? "", /callback address/i);
    assert.ok(!response.error?.includes(value));
  }
  assert.equal((await send(valid, "stale")).done, false);
  assert.equal(answers.length, 0);
  assert.equal((await send(valid)).done, true);
  assert.deepEqual(answers, [{ stepId: "callback", value: valid }]);
});
