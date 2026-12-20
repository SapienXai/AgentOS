import { mergeOllamaCatalogModels } from "@/lib/openclaw/domains/model-provider-catalog";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setOpenClawAdapterForTesting, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import {
  readModelManagementState as read,
  addModelManagementCatalogEntries as add
} from "@/lib/openclaw/application/model-management-service";
import { buildIntegrationStates, providerRefreshStatus } from "@/lib/agentos/integrations/state";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import {
  providerEvidence,
  modelManagementModelToCatalogModel,
  isSelectableModel
} from "@/lib/openclaw/domains/model-management";
import * as catalog from "@/hooks/use-model-catalog";
import {
  buildModelsPayloadFromFallbackSources,
  mergeConfiguredModelsIntoModelsPayload,
  buildModelRecords
} from "@/lib/openclaw/adapter/model-adapter";
import { isReadyModelRecord } from "@/lib/openclaw/domains/control-plane-normalization";
import { isOpenClawAgentModelReady } from "@/lib/openclaw/application/model-provider-state-service";
import { mergeCatalogWithConfiguredModels } from "@/lib/openclaw/domains/model-catalog-projection";
import {
  beginCatalogRead,
  clearModelCatalogCache,
  readModelCatalogCache,
  writeModelCatalogCache
} from "@/lib/openclaw/application/model-catalog-cache-service";
import {
  resolveAgentModelAssignmentReadinessErrorWithNativeAgentEvidence as checkAssignment,
  resolveEmployeeWorkReadiness,
  resolveOpenClawModelReadinessIssue
} from "@/lib/openclaw/readiness";
import { normalizeModelStatusPayload } from "@/lib/openclaw/client/native-ws-gateway-payloads";

afterEach(() => {
  setOpenClawAdapterForTesting(null);
  catalog.invalidateModelCatalogCache();
});

const key = "openrouter/a";
function fixture(
  facts: Record<string, unknown>,
  options: {
    provider?: string;
    supplement?: boolean;
    fail?: string;
    outcomes?: string[];
    empty?: boolean;
  } = {}
) {
  const provider = options.provider ?? "openrouter";
  const id = provider + "/a";
  const model = { primary: id, fallbacks: options.supplement ? [provider + "/b"] : [] };
  const calls: string[] = [];
  const writes: Record<string, unknown>[] = [];
  setOpenClawAdapterForTesting({
    listModels: async ({ view, agentId }: { view: string; agentId?: string }) => {
      calls.push(view + "-" + agentId);
      if (options.fail === view) throw Error("catalog");
      return {
        models: [
          {
            key: id,
            tags: [],
            available: true,
            ...((view === "all" && options.supplement) || agentId === "healthy" ? {} : facts)
          },
          ...(view === "all" && options.supplement
            ? [{ key: provider + "/b", tags: [], available: agentId !== "worker" }]
            : [])
        ],
        providerOutcomes: options.outcomes?.map((status) => ({ provider, status, profileId: status }))
      };
    },
    call: async () => ({
      providers: [
        {
          provider,
          status: "ok",
          profiles: options.outcomes?.map((profileId) => ({ profileId, status: "ok" }))
        }
      ]
    }),
    listAgents: async () => {
      if (options.fail === "agents") throw Error();
      return { agents: ["worker", "healthy"].map((id) => ({ id, model })) };
    },
    getConfig: async (path: string) => {
      if (options.fail === path) throw Error();
      if (path === "agents.defaults") return options.empty ? {} : { model };
      return options.provider
        ? { [provider]: { baseUrl: "http://127.0.0.1:11434", models: [{ id: "a" }] } }
        : {};
    },
    setConfig: async (_path: string, config: Record<string, unknown>) => {
      writes.push(config);
    }
  } as unknown as OpenClawAdapter);
  return { calls, writes };
}

for (const [name, facts] of Object.entries({
  disabled: { disabled: true },
  deprecated: { deprecated: true },
  missing: { missing: true },
  cooldown: { unavailableReason: "cooldown" },
  rejected: { unavailableReason: "auth-failed" },
  missingAuth: { unavailableReason: "missing-auth" },
  unknown: { available: null },
  unavailable: { available: false }
})) {
  for (const provider of [undefined, "ollama", "custom-local"]) {
    test(`${provider ?? "remote"} cannot promote ${name} to ready`, async () => {
      const { calls } = fixture(facts, { provider, supplement: true });
      const [s, healthy] = await Promise.all([read({ agentId: "worker" }), read({ agentId: "healthy" })]);
      assert.equal(healthy.models[0].availability, "ready");
      assert.ok(calls.includes("all-worker") && calls.includes("all-healthy"));
      assert.equal(s.selection?.agentId, "worker");
      assert.equal(isSelectableModel(modelManagementModelToCatalogModel(s.models[0])), false);
      assert.notEqual(s.models[0].availability, "ready");
      assert.equal(isSelectableModel(s.models[0]), false);
      assert.equal(s.providers[0].availableModelCount, 0);
      assert.notEqual(s.providers[0].status, "connected");
    });
  }
  test("Integrations excludes " + name, () => {
    const snapshot = {
      generatedAt: new Date().toISOString(),
      workspaces: [],
      agents: [],
      channelRegistry: { channels: [] },
      channelAccounts: [],
      diagnostics: { installed: true, rpcOk: true, modelReadiness: {} },
      models: [{ id: key, provider: "openrouter", available: true, ...facts }]
    } as unknown as MissionControlSnapshot;
    const entry = buildIntegrationStates(snapshot).find((x) => x.modelProvider === "openrouter");
    assert.ok(entry);
    assert.notEqual(entry.status, "connected");
  });
}
test("supplement cannot replace an agent result or lose scope", async () => {
  const { calls } = fixture({ available: false }, { supplement: true });
  const [bad, good] = await Promise.all(["worker", "healthy"].map((agentId) => read({ agentId })));
  assert.deepEqual([bad.models[0].available, good.models[0].available], [false, true]);
  assert.deepEqual(calls.sort(), ["all-healthy", "all-worker", "default-healthy", "default-worker"]);
  assert.equal(bad.models.length, 2);
});
test("partial defaults stay intact", async () => {
  fixture({}, { fail: "models.providers" });
  assert.equal((await read()).defaultModel, key);
});
test("failed agent lookup is unknown", async () => {
  fixture({}, { fail: "agents" });
  assert.equal((await read({ agentId: "worker" })).selection?.configuredStatus, "unknown");
});
test("failed supplement stays unknown", async () => {
  fixture({}, { supplement: true, fail: "all" });
  const s = await read();
  assert.ok(s.diagnostics.catalogWarning);
  assert.equal(s.models[1].availability, "unknown");
});
test("mixed profile verdicts survive either order", async () => {
  for (const outcomes of [
    ["ready", "auth-rejected"],
    ["auth-rejected", "ready"]
  ]) {
    fixture({}, { outcomes });
    const s = await read();
    assert.equal(s.providers[0].status, "needs-attention");
    assert.equal(s.models[0].available, true);
    assert.equal(s.providers[0].profiles.find((p) => p.id === "auth-rejected")?.status, "auth-rejected");
  }
});
test("credential storage cannot mask a rejected route", async () => {
  fixture({}, { outcomes: ["auth-rejected"] });
  assert.equal((await read()).models[0].available, false);
});
test("adding a model does not implicitly choose a primary", async () => {
  const { writes } = fixture({}, { empty: true });
  await add("openrouter", [key]);
  assert.deepEqual(writes.at(-1)?.models, { [key]: {} });
  assert.equal(writes.at(-1)?.model, undefined);
});
test("late successful catalog refresh cannot replace newer negative evidence", async (t) => {
  const load = catalog.loadModelCatalog;
  const first = Promise.withResolvers<Response>();
  const reply = (available: boolean) =>
    Response.json({ models: [{ available }], source: "openclaw", checkedAt: new Date().toISOString() });
  t.mock
    .method(globalThis, "fetch", async () => reply(false))
    .mock.mockImplementationOnce(() => first.promise);
  const old = load("all", true);
  await load("all", true);
  first.resolve(reply(true));
  await old;
  assert.equal((await load("all", false))?.models[0].available, false);
});

test("snapshot fallback and configured-only rows have no positive evidence", () => {
  assert.equal(buildModelsPayloadFromFallbackSources([], undefined, [key]).models[0].available, null);
  assert.equal(mergeConfiguredModelsIntoModelsPayload([], [key])[0].available, null);
});
test("snapshot rejects contradictory native flags", () => {
  const models = buildModelsPayloadFromFallbackSources([], undefined, [key]).models;
  assert.equal(
    buildModelRecords([{ ...models[0], available: true, disabled: true }], [])[0].available,
    false
  );
});
test("stored credentials are not a verified route", () => {
  const resolve = providerRefreshStatus;
  assert.equal(resolve({ connected: true, verification: "credential-stored" }, "connected"), "configured");
  assert.equal(resolve({ connected: true, verification: "verified" }, "failed"), "failed");
  assert.equal(resolve({ connected: true, verification: "verified", stale: true }, "connected"), "unknown");
  assert.equal(resolve({ connected: true, verification: "verified" }, "connected"), "connected");
});

test("default readiness requires positive native availability", () => {
  assert.equal(isReadyModelRecord({ key, available: null }), false);
});
test("local agent verification rejects disabled models", async () => {
  fixture({ disabled: true }, { provider: "ollama" });
  assert.equal(await isOpenClawAgentModelReady({ agentId: "worker", modelId: "ollama/a" }), false);
});
test("snapshot cannot overrule a negative catalog row", async () => {
  fixture({ available: false });
  const model = modelManagementModelToCatalogModel((await read()).models[0]);
  assert.equal(
    mergeCatalogWithConfiguredModels(
      [model],
      [{ ...model, supportsTools: undefined, available: true, usageCount: 0 }]
    )[0].available,
    false
  );
});
test("global catalog fallback expires", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  writeModelCatalogCache([]);
  t.mock.timers.tick(301000);
  assert.equal(readModelCatalogCache(), null);
  clearModelCatalogCache();
});

test("a disabled model with a stale cooldown is not counted as temporarily paused", async () => {
  fixture({ available: false, disabled: true, unavailableReason: "cooldown", unavailableUntil: 1999999999999 });
  const state = await read();
  assert.equal(state.models[0].availability, "unavailable");
  assert.equal(state.models[0].unavailableUntil, undefined);
  assert.equal(state.models[0].unavailableReason, undefined);
  assert.equal(state.providers.find(p => p.id === "openrouter")?.cooldownCount, undefined);
});

test("temporary cooldown does not ask for new credentials or mark the worker ready", () => {
  const model = { id: key, available: false, unavailableReason: "cooldown", disabled: false };
  const snapshot = {
    diagnostics: {
      installed: true, rpcOk: true,
      runtime: { stateWritable: true, sessionStoreWritable: true },
      modelReadiness: { ready: false, issues: [] }
    },
    models: [model],
    agents: []
  } as unknown as MissionControlSnapshot;
  const readiness = resolveEmployeeWorkReadiness(snapshot, key);
  assert.equal(readiness.state, "unknown");
  assert.match(readiness.label, /cooling down/i);
  assert.match(resolveOpenClawModelReadinessIssue(snapshot, key) ?? "", /cooling down/i);
  assert.equal(isSelectableModel(model), false);
  model.disabled = true;
  assert.equal(resolveEmployeeWorkReadiness(snapshot, key).state, "needs-setup");
});

test("global ready cannot authorize assignment to a rejected worker", async () => {
  const snapshot = {
    diagnostics: {
      installed: true,
      rpcOk: true,
      runtime: { stateWritable: true, sessionStoreWritable: true },
      modelReadiness: { ready: true }
    },
    models: [{ id: key, available: true }]
  } as unknown as MissionControlSnapshot;
  const checked: string[] = [];
  const error = await checkAssignment(snapshot, {
    requestedModelId: key,
    candidateAgentIds: ["worker"],
    verifyAgentModel: async ({ agentId }) => {
      checked.push(agentId);
      return false;
    }
  });
  assert.deepEqual(checked, ["worker"]);
  assert.ok(error);
});
test("server cache rejects an invalidated or superseded write", () => {
  const old = beginCatalogRead();
  const current = beginCatalogRead();
  assert.equal(writeModelCatalogCache([], current), true);
  assert.equal(writeModelCatalogCache([], old), false);
  clearModelCatalogCache();
  assert.equal(writeModelCatalogCache([], current), false);
  assert.equal(readModelCatalogCache(), null);
});
test("defaults read failure retains provider configuration without claiming inheritance", async () => {
  fixture({}, { provider: "ollama", fail: "agents.defaults" });
  const state = await read();
  assert.equal(state.selection?.configuredStatus, "unknown");
  assert.ok(state.models[0].tags.includes("configured"));
  assert.ok(state.diagnostics.configWarning);
});
test("an explicit primary survives adding a model", async () => {
  const { writes } = fixture({}, { supplement: true });
  await add("openrouter", ["openrouter/b"]);
  assert.deepEqual(writes.at(-1)?.model, { primary: key, fallbacks: ["openrouter/b"] });
});
test("adding a cooldown model fails before configuration writes", async () => {
  const { writes } = fixture({ unavailableReason: "cooldown" });
  await assert.rejects(add("openrouter", [key]), /could not verify/);
  assert.deepEqual(writes, []);
});

test("native status retains configured readiness without exposing profile identifiers", () => {
  const status = normalizeModelStatusPayload(
    {},
    {
      models: [{ key, name: key, available: true }],
      providerOutcomes: [{ provider: "openrouter", profileId: "private-id", status: "auth-rejected" }]
    }
  );
  assert.equal(status.configuredModels?.[0]?.available, false);
  assert.equal(JSON.stringify(status).includes("private-id"), false);
});
test("older request cannot release a newer request while still pending", async (t) => {
  const first = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  const fetchMock = t.mock.method(globalThis, "fetch", async () => second.promise);
  fetchMock.mock.mockImplementationOnce(() => first.promise);
  const old = catalog.loadModelCatalog("all", true);
  const latest = catalog.loadModelCatalog("all", true);
  const reply = (available: boolean) =>
    Response.json({ models: [{ available }], source: "openclaw", checkedAt: new Date().toISOString() });
  first.resolve(reply(true));
  assert.equal(await old, null);
  const shared = catalog.loadModelCatalog("all");
  second.resolve(reply(false));
  assert.equal((await shared)?.models[0].available, false);
  assert.equal(await latest, await shared);
  assert.equal(fetchMock.mock.callCount(), 2);
});
test("cache invalidation discards a pending success", async (t) => {
  const response = Promise.withResolvers<Response>();
  t.mock.method(globalThis, "fetch", async () => response.promise);
  const pending = catalog.loadModelCatalog("all");
  catalog.invalidateModelCatalogCache();
  response.resolve(Response.json({ models: [], source: "openclaw", checkedAt: new Date().toISOString() }));
  assert.equal(await pending, null);
});

test("local discovery cannot undo a native rejection", async () => {
  fixture({ available: false, missing: true }, { provider: "ollama" });
  const row = modelManagementModelToCatalogModel((await read()).models[0]);
  const [merged] = mergeOllamaCatalogModels([row], [{ ...row, available: true, missing: false }]);
  assert.equal(merged.available, false);
  assert.equal(merged.missing, true);
});

test("an unrecognized native unavailability reason is not positive evidence", () => {
  assert.equal(isSelectableModel({ available: true, unavailableReason: "provider-disabled" }), false);
});

test("the same profile cannot override its own rejection in either order", () => {
  for (const statuses of [
    ["ready", "auth-rejected"],
    ["auth-rejected", "ready"]
  ]) {
    const evidence = providerEvidence(
      statuses.map((status) => ({ provider: "openrouter", profileId: "one", status }))
    );
    assert.equal(evidence("openrouter").blocked, "auth-rejected");
  }
});

test("a worker-only fallback is checked in that worker's catalog", async () => {
  const { calls } = fixture({}, { supplement: true, empty: true });
  const state = await read({ agentId: "worker" });
  assert.deepEqual(calls, ["default-worker", "all-worker"]);
  assert.equal(state.models.find((model) => model.id === "openrouter/b")?.availability, "unavailable");
});

test("a failed refresh cannot be resurrected by an older successful request", async (t) => {
  const pending = Promise.withResolvers<Response>();
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "offline" }, { status: 503 })
  );
  mock.mock.mockImplementationOnce(() => pending.promise);
  const old = catalog.loadModelCatalog("all", true);
  await assert.rejects(catalog.loadModelCatalog("all", true), /offline/);
  pending.resolve(
    Response.json({ source: "openclaw", checkedAt: new Date().toISOString(), models: [{ available: true }] })
  );
  assert.equal(await old, null);
  await assert.rejects(catalog.loadModelCatalog("all"), /offline/);
});

test("a reconnect during a scoped catalog read discards the old generation", async () => {
  let generation = 1;
  setOpenClawAdapterForTesting({
    getNativeConnectionGeneration: () => generation,
    listModels: async () => ({ models: [] }),
    listAgents: async () => ({ agents: [] }),
    getConfig: async () => ({}),
    call: async () => ({ providers: [] })
  } as unknown as OpenClawAdapter);
  const pending = read({ agentId: "worker" });
  generation++;
  await assert.rejects(pending, /connection changed/i);
  assert.deepEqual((await read({ agentId: "worker" })).models, []);
});

test("global fallback stays with the native client and connection that produced it", () => {
  let generation = 0;
  let client = {};
  setOpenClawAdapterForTesting({
    getNativeConnectionGeneration: () => generation,
    getConnectionIdentity: () => ({ client, connectionId: null })
  } as unknown as OpenClawAdapter);
  clearModelCatalogCache();
  const initial = beginCatalogRead();
  generation = 1;
  assert.equal(writeModelCatalogCache([], initial), true);
  assert.ok(readModelCatalogCache());
  const old = beginCatalogRead();
  generation++;
  assert.equal(readModelCatalogCache(), null);
  assert.equal(writeModelCatalogCache([], old), false);
  assert.equal(writeModelCatalogCache([]), true);
  client = {};
  assert.equal(readModelCatalogCache(), null);
});

test("a cached offline result is invalid after the first successful hello", () => {
  let generation = 0;
  setOpenClawAdapterForTesting({ getNativeConnectionGeneration: () => generation } as unknown as OpenClawAdapter);
  clearModelCatalogCache();
  writeModelCatalogCache([]);
  generation = 1;
  assert.equal(readModelCatalogCache(), null);
});

test("native usage windows remain advisory and private while a model cools down", async () => {
  const resetAt = 1_900_000_000_000;
  let cooling = true;
  setOpenClawAdapterForTesting({
    async listModels() {
      return { models: [{ key, tags: [], available: !cooling,
        ...(cooling ? { unavailableReason: "cooldown", unavailableUntil: resetAt } : {}) }] };
    },
    async call() {
      return { providers: [{ provider: "openrouter", status: "ok", profiles: [], usage: {
        accountEmail: "private@example.org", plan: "private-plan", authProfileId: "private-id",
        windows: [
          { label: "Weekly", usedPercent: 100, resetAt, extra: "private-field" },
          { label: "Broken", usedPercent: Number.NaN }, { label: "Negative", usedPercent: -1 },
          { label: "Hourly", usedPercent: 12.5, resetAt: -1 }
        ]
      } }] };
    },
    async listAgents() { return { agents: [] }; },
    async getConfig() { return {}; }
  } as unknown as OpenClawAdapter);
  const state = await read({ agentId: "worker" });
  const provider = state.providers.find(p => p.id === "openrouter");
  assert.deepEqual(provider?.usageWindows, [
    { label: "Weekly", usedPercent: 100, resetAt }, { label: "Hourly", usedPercent: 12.5 }
  ]);
  assert.doesNotMatch(JSON.stringify(state), /private/);
  assert.equal(provider?.status, "unavailable");
  assert.equal(state.models[0].availability, "cooldown");
  assert.equal(state.models[0].unavailableUntil, resetAt);
  assert.equal(provider?.cooldownCount, 1);
  assert.equal(provider?.nextCooldownAt, resetAt);
  cooling = false;
  const recovered = await read({ agentId: "worker", refresh: true });
  assert.equal(recovered.models[0].availability, "ready");
  assert.equal(recovered.models[0].unavailableUntil, undefined);
  assert.equal(recovered.providers.find(p => p.id === "openrouter")?.cooldownCount, undefined);
});

test("editing fallbacks preserves a shorthand primary and takes only one defaults snapshot", async () => {
  const { setModelManagementFallbacks } = await import("@/lib/openclaw/application/model-management-service");
  let reads = 0;
  const writes: unknown[] = [];
  setOpenClawAdapterForTesting({
    async getConfig() { reads++; return { model: "openai/a", unrelated: true }; },
    async setConfig(path: string, value: unknown) { writes.push({ path, value }); }
  } as unknown as OpenClawAdapter);
  await setModelManagementFallbacks(["openai/a", "other/b", "other/b"]);
  assert.deepEqual(writes, [{ path: "agents.defaults", value: {
    unrelated: true, model: { primary: "openai/a", fallbacks: ["other/b"] }
  } }]);
  assert.equal(reads, 1);
});

test("runtime verification requires completion and preserves the run ID without replay", async () => {
  const { runRuntimeSmokeTurn } = await import("@/lib/openclaw/application/runtime-service");
  for (const status of ["timeout", "started", "failed", "error", "cancelled", "ok", "completed"]) {
    let turns = 0;
    setOpenClawAdapterForTesting({
      async runAgentTurn() {
        turns++;
        return { runId: "test-run", status, summary: "Submitted" };
      }
    } as unknown as OpenClawAdapter);
    const result = await runRuntimeSmokeTurn("worker");
    assert.equal(turns, 1);
    assert.equal(result.runId, "test-run");
    assert.equal(result.status, ["ok", "completed"].includes(status) ? "passed" : "failed");
  }
});
