import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import type { OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";
import { createEmployeeTemplateService, employeeTemplateRequest } from "@/lib/openclaw/application/employee-template-service";

const scope = { actorId: "owner", connectionId: "gateway-connection" };
const source = { kind: "clawhub", packageName: "@operator/employee", version: "1.2.3" } as const;
const input = { intent: "review", source } as const;

function fixture({ uncertain = false, mismatchedVersion = false, bundled = false, missingTool = "" } = {}) {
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
          skillReviews: [], riskAcknowledgementRequired: true, trustWarning: "Review the source",
          ...(bundled ? {
            manifestDisclosure: { source: { packageName: source.packageName, version: source.version,
              integrity: "sha256:" + createHash("sha256").update(Buffer.from((params.source as { archiveBase64: string }).archiveBase64, "base64")).digest("hex") } },
            configuredAccess: { desired: { tools: { allowed: ["read", "write", "web_fetch"], explicitAllow: ["read", "write", "web_fetch"] } } },
            scheduledJobs: { jobs: [{ id: "distribution-cycle", proposed: { enabled: false, schedule: { everyMs: 60000 } } }] }
          } : {})
        };
      } else if (method === "agents.list") {
        response = { agents: installed ? [{ id: agentId, workspace: "/native/workspace" }] : [] };
      } else if (method === "templates.add.apply") {
        installed = true;
        if (uncertain) throw Error("Native response lost");
        response = { agentId, status: "complete", workspace: "/native/workspace", sessionKey: `agent:${agentId}:main`,
          ...(bundled ? { outcomes: { automations: [{ declarationId: "distribution-cycle", schedulerJobId: "job", status: "complete", enabled: false }] } } : {}) };
      } else if (method === "agents.files.get") {
        response = { file: { content: context } };
      } else if (method === "agents.files.set") {
        context = String(params.content);
        response = {};
      } else if (method === "tools.effective") {
        response = { groups: [{ tools: ["read", "web_fetch", "write"].filter(id => id !== missingTool).map(id => ({ id })) }] };
      } else if (method === "cron.get" || method === "cron.update") {
        const job = { id: "job", agentId, enabled: false, payload: { kind: "agentTurn", message: "Research" }, schedule: { kind: "every", everyMs: 60000 } };
        response = { ...job, ...(params.patch as object | undefined) };
      } else if (method === "cron.run") {
        response = { ok: true, runId: "run" };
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

test("routine verification uses the reviewed bounded policy without enabling recurrence", async () => {
  const growth = { intent: "review", source: { kind: "bundled", id: "growth-manager" }, fields: {
    product: "Example", website: "https://example.com/", objectives: "Research only"
  } } as const;

  const ready = fixture({ bundled: true });
  const review = await ready.service.review(growth, scope);
  assert.ok(review.reviewId);
  assert.equal(review.canVerifyRoutines, true);
  const hired = await ready.service.apply(review.reviewId, scope, true, {}, true);
  assert.equal(hired.state, "complete");
  assert.deepEqual(hired.readiness?.map(({ tools }) => tools), ["available", "missing", "missing", "missing"]);
  const update = ready.calls.find(({ method }) => method === "cron.update");
  assert.deepEqual(update?.params.patch, { payload: {
    kind: "agentTurn", message: "Research", timeoutSeconds: 240, toolsAllow: ["read", "write", "web_fetch"]
  } });
  assert.deepEqual(ready.calls.find(({ method }) => method === "cron.run")?.params, { id: "job", mode: "force" });

  const blocked = fixture({ bundled: true, missingTool: "read" });
  const blockedReview = await blocked.service.review(growth, scope);
  assert.ok(blockedReview.reviewId);
  const partial = await blocked.service.apply(blockedReview.reviewId, scope, true, {}, true);
  assert.equal(partial.state, "partial");
  assert.equal(partial.readiness?.[0].tools, "missing");
  assert.equal(blocked.calls.some(({ method }) => method === "cron.update" || method === "cron.run"), false);
});
