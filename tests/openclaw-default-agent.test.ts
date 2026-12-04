import assert from "node:assert/strict";
import { test } from "node:test";

import { buildAgentPayloadsFromGatewayList } from "@/lib/openclaw/adapter/agent-adapter";
import { buildDefaultAgentPatch } from "@/lib/openclaw/application/default-agent-service";

test("explicit ownership selects the native system agent without editing agent entries", () => {
  const config = { agents: {
    ownership: "explicit",
    defaults: { systemAgent: { agentId: "main", tools: [] } },
    entries: { main: { model: "test/old" }, project: { model: "test/new" } }
  } };
  assert.deepEqual(buildDefaultAgentPatch(config, "project"), {
    agents: { defaults: { systemAgent: { agentId: "project" } } }
  });
  assert.equal(config.agents.defaults.systemAgent.agentId, "main");
  assert.throws(() => buildDefaultAgentPatch(config, "missing"), /no configured entry/);
});

test("legacy ownership replaces only the default flag and preserves the other settings", () => {
  const current = { id: "main", default: true, model: "test/old" };
  const next = { id: "project", model: "test/new" };
  const other = { id: "other", name: "Other" };
  assert.deepEqual(buildDefaultAgentPatch({ agents: { list: [current, next, other] } }, "project"), {
    agents: { list: [{ id: "main", model: "test/old" }, { ...next, default: true }, other] }
  });
  assert.deepEqual(buildDefaultAgentPatch({ agents: { entries: { main: current, project: next, other } } }, "project"), {
    agents: { entries: { main: { default: null }, project: { default: true } } }
  });
});

test("the live Gateway default supersedes an older default flag in configuration", () => {
  const agents = buildAgentPayloadsFromGatewayList(
    { defaultId: "project", agents: [{ id: "main" }, { id: "project" }] },
    [{ id: "main", workspace: "/tmp/agentos-default-agent-contract/main", default: true }],
    "/tmp/agentos-default-agent-contract"
  );
  assert.deepEqual(agents.filter((agent) => agent.isDefault).map((agent) => agent.id), ["project"]);
});

test("an explicit Gateway roster can require selection even when it returns a compatibility id", () => {
  const agents = buildAgentPayloadsFromGatewayList(
    { defaultId: "main", selectionRequired: true, agents: [{ id: "main" }, { id: "project" }] },
    [{ id: "main", workspace: "/tmp/agentos-default-agent-contract/main", default: true }],
    "/tmp/agentos-default-agent-contract"
  );
  assert.equal(agents.some((agent) => agent.isDefault), false);
});
