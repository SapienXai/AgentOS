import assert from "node:assert/strict";
import { test } from "node:test";

import type { OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";
import { createEmployeeTemplateService, employeeTemplateRequest } from "@/lib/openclaw/application/employee-template-service";

const scope = { actorId: "owner", connectionId: "gateway-connection" };
const source = { kind: "clawhub", packageName: "@operator/employee", version: "1.2.3" } as const;
const input = { intent: "review", source } as const;

function fixture({ uncertain = false, mismatchedVersion = false } = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown>; safety: string }> = [];
  let agentId = "";
  let context = "";
  let installed = false;
  const adapter: Pick<OpenClawAdapter, "callNativeGateway"> = {
    async callNativeGateway<T>(
      method: string, params: Record<string, unknown>, _options: OpenClawCommandOptions,
      safety: "read" | "mutation"
    ) {
      calls.push({ method, params, safety });
      let response: unknown;
      if (method === "templates.add.plan") {
        agentId = String(params.agentId);
        response = {
          operation: "add", planIntegrity: "bound-plan",
          target: { agentId, workspace: "/native/workspace", name: source.packageName, targetVersion: mismatchedVersion ? "2.0.0" : source.version },
          actions: [{ kind: "agent", id: agentId, action: "create" }],
          blockers: [],
          pluginReviews: [{
            actionId: "install-plugin", pluginId: "plugin", ownerAction: "install",
            capabilityGrants: {}, capabilityGrantsByPluginId: { plugin: {} }, reviewToken: "native-review"
          }],
          skillReviews: [], riskAcknowledgementRequired: true, trustWarning: "Review the source"
        };
      } else if (method === "agents.list") {
        response = { agents: installed ? [{ id: agentId, workspace: "/native/workspace" }] : [] };
      } else if (method === "templates.add.apply") {
        installed = true;
        if (uncertain) throw Error("Native response lost");
        response = { agentId, status: "complete", workspace: "/native/workspace", sessionKey: `agent:${agentId}:main` };
      } else if (method === "agents.files.get") {
        response = { file: { content: context } };
      } else if (method === "agents.files.set") {
        context = String(params.content);
        response = {};
      } else if (method === "tools.effective") {
        response = { groups: [{ tools: [{ id: "web_fetch" }, { id: "write" }] }] };
      } else {
        throw Error(`Unexpected test RPC ${method}`);
      }
      return response as T;
    }
  };
  return { calls, service: createEmployeeTemplateService(() => adapter as OpenClawAdapter) };
}

test("native template approval stays actor- and connection-bound and is consumed once", async () => {
  const { calls, service } = fixture();
  const review = await service.review(input, scope);
  assert.ok(review.reviewId);
  assert.equal(review.needsDependencyConsent, true);
  assert.doesNotMatch(JSON.stringify(review), /bound-plan|native-review|\/native\/workspace/);

  await assert.rejects(service.apply(review.reviewId, { ...scope, actorId: "other" }, true, {}), /expired or the Gateway connection changed/);
  await assert.rejects(service.apply(review.reviewId, { ...scope, connectionId: "new" }, true, {}), /expired or the Gateway connection changed/);
  await assert.rejects(service.apply(review.reviewId, scope, false, {}), /acknowledge/);
  assert.equal(calls.some(({ method }) => method === "templates.add.apply"), false);

  const [first, duplicate] = await Promise.all([
    service.apply(review.reviewId, scope, true, {}),
    service.apply(review.reviewId, scope, true, {})
  ]);
  assert.equal(first.state, "complete");
  assert.equal(duplicate.state, "installing");
  assert.deepEqual(await service.apply(review.reviewId, scope, true, {}), first);

  const nativeApplies = calls.filter(({ method }) => method === "templates.add.apply");
  assert.equal(nativeApplies.length, 1);
  assert.equal(nativeApplies[0].safety, "mutation");
  assert.deepEqual(nativeApplies[0].params, {
    source: { packageName: source.packageName, version: source.version },
    agentId: review.agentId, planIntegrity: "bound-plan", acknowledgeClawHubRisk: true,
    acknowledgeCapabilities: [{ actionId: "install-plugin", pluginId: "plugin", capabilityGrants: {}, capabilityGrantsByPluginId: { plugin: {} }, reviewToken: "native-review" }],
    acknowledgeSkillWarnings: []
  });
});

test("lost apply response reconciles native inventory without resending Add", async () => {
  const { calls, service } = fixture({ uncertain: true });
  const review = await service.review(input, scope);
  assert.ok(review.reviewId);
  assert.deepEqual(await service.apply(review.reviewId, scope, true, {}), {
    state: "partial", agentId: review.agentId, visible: true,
    messages: ["OpenClaw retained the employee and its workspace. Check its files and automations before continuing."]
  });
  const refreshed = await service.status(review.reviewId, scope);
  assert.equal(refreshed.visible, true);
  assert.equal(calls.filter(({ method }) => method === "templates.add.apply").length, 1);
});

test("rejects version drift, unreviewed paths, and server-side field bypasses", async () => {
  const { calls, service } = fixture({ mismatchedVersion: true });
  await assert.rejects(service.review(input, scope), /different employee or release/);
  assert.equal(calls.length, 1);
  assert.equal(employeeTemplateRequest.safeParse({ intent: "review", source: { kind: "local", path: "/tmp/project" } }).success, false);
  assert.equal(employeeTemplateRequest.safeParse({ intent: "review", source: { ...source, version: "latest" } }).success, false);
  await assert.rejects(service.review({
    intent: "review", source: { kind: "bundled", id: "system-monitor" },
    fields: { services: "https://user:password@example.com", expected: "HTTP 200" }
  }, scope), /without credentials/);
  await assert.rejects(service.review({
    intent: "review", source: { kind: "bundled", id: "growth-manager" },
    fields: { product: "Example", apiKey: "unrecognized field" }
  }, scope), /Unexpected employee configuration field/);
  assert.equal(calls.length, 1);
});
