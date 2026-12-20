// NODE_ENV=test node --expose-gc -r ./tests/register-paths.cjs -r jiti/register.js scripts/catalog-load.cjs 30
// Controlled hook + application + Gateway policy workload. No live gateway or credentials.
const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");
const React = require("react");
const { AgentOsGatewayRequestPolicy } = require("@/lib/openclaw/client/gateway-request-policy");
const { setOpenClawAdapterForTesting } = require("@/lib/openclaw/adapter/openclaw-adapter");
const { readModelManagementState } = require("@/lib/openclaw/application/model-management-service");
const clients = Array.from({ length: 20 }, () => {
  delete require.cache[require.resolve("@/hooks/use-model-catalog")];
  return require("@/hooks/use-model-catalog");
});
assert.equal(new Set(clients.map(client => client.loadModelCatalog)).size, 20);
function invalidateModelCatalogCache() {
  clients.forEach(client => client.invalidateModelCatalogCache());
}

const minutes = Number(process.argv[2] ?? 0);
assert(process.env.NODE_ENV === "test" && global.gc && Number.isInteger(minutes) && minutes >= 0);
const originalNow = Date.now;
let now = Date.now();
Date.now = () => now;
const policy = new AgentOsGatewayRequestPolicy({ now: Date.now });
const connection = { lifecycleState: "connected", generation: 1, getCurrentState: () => connection };
let effects = [];
Object.assign(React, {
  useEffect: fn => effects.push(fn()),
  useEffectEvent: fn => fn, useRef: current => ({ current }), useMemo: fn => fn(),
  useState: () => [null, () => {}], useSyncExternalStore: () => null
});
const providers = ["openai", "ollama", "openrouter", "anthropic"];
async function scenario(round, size, tabs, hidden) {
  const agents = Array.from({ length: size }, (_, i) => ({ id: "worker-" + i }));
  const models = Array.from({ length: size * 10 }, (_, i) => ({
    key: providers[i % providers.length] + "/m" + i, available: true, tags: []
  }));
  const trace = [];
  const pending = [];
  let active;
  function request(method, params, value) {
    const span = active;
    span.logical++;
    return policy.request(method, params, {}, { safety: "read" }, async () => {
      span.rpc.push(method);
      return value;
    }, connection);
  }
  setOpenClawAdapterForTesting({
    listModels: params => request("models.list", params, { models }),
    listAgents: () => request("agents.list", {}, { agents }),
    getConfig: () => request("config.get", {}, {}),
    call: (method, params) => request(method, params, { providers: providers.map(provider => ({ provider, status: "ok" })) })
  });
  const id = [round, size, tabs, hidden ? "hidden" : "visible"].join("-");
  global.fetch = url => {
    const start = performance.now();
    const agentId = new URL(url, "http://localhost").searchParams.get("agentId");
    const span = active = { id: id + "-" + trace.length, agentId, logical: 0, rpc: [] };
    trace.push(span);
    const result = readModelManagementState({ view: "all", agentId }).then(state => {
      assert.equal(state.models.length, models.length);
      // Align server timestamps with the synthetic browser clock.
      const json = JSON.stringify({ ...state, checkedAt: new Date(now).toISOString() });
      span.bytes = Buffer.byteLength(json);
      span.ms = performance.now() - start;
      return { ok: true, json: async () => JSON.parse(json) };
    });
    pending.push(result);
    return result;
  };
  const page = global.document = Object.assign(new EventTarget(), { hidden: false });
  require("node:events").setMaxListeners(0, page);
  const intervals = new Set();
  global.window = {
    setInterval(fn) { intervals.add(fn); return fn; },
    clearInterval(fn) { intervals.delete(fn); }
  };
  const flush = async () => {
    await Promise.all(pending.splice(0));
    await new Promise(resolve => setImmediate(resolve));
  };
  invalidateModelCatalogCache();
  now += 61000;
  // Two consumers per simulated tab, separate agent scopes where possible.
  for (let i = 0; i < tabs; i++) {
    for (let j = 0; j < 2; j++) clients[i].useModelCatalog({
      enabled: true, view: "all", agentId: agents[i % size].id,
      snapshot: { diagnostics: { modelReadiness: {} } }
    });
  }
  await flush();
  trace.length = 0;
  if (hidden) {
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
  }
  now += 60000;
  const timers = [...intervals];
  for (let j = 0; j < 2; j++) {
    for (let i = j; i < timers.length; i += 2) timers[i]();
    await flush();
    now += 500;
  }
  if (!hidden) assert(trace.length >= Math.min(tabs, size));
  effects.splice(0).forEach(fn => fn());
  if (round >= 0) console.log(JSON.stringify({ id, size, tabs, hidden, trace }));
}
async function run() {
  let start;
  for (let round = -3; round <= minutes; round++) {
    if (!round) start = performance.now();
    if (round > 0) await sleep(Math.max(0, start + round * 60000 - performance.now()));
    const cpu = process.cpuUsage();
    for (const size of [10, 100, 500]) for (const tabs of [1, 5, 20]) {
      for (const hidden of [false, true]) await scenario(round, size, tabs, hidden);
    }
    invalidateModelCatalogCache();
    global.gc();
    console.log(JSON.stringify({ round, time: originalNow(), rss: process.memoryUsage().rss, cpu: process.cpuUsage(cpu) }));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
