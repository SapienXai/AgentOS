import assert from "node:assert/strict";
import { test } from "node:test";

import {
  compareOpenClawCoreMethodSpecs,
  getOpenClawServerMethodContractDiff,
  parseOpenClawCoreMethodSpecs,
  resetOpenClawServerMethodContractDiffCache
} from "@/lib/openclaw/application/update-contract-diff-service";
import {
  adaptOpenClawServerMethodContractDiff,
  getOpenClawReleaseContractDiff
} from "@/lib/openclaw/upstream/contract-diff";
import { OPENCLAW_2026_9_7_CORE_DESCRIPTOR_FIXTURE } from "./fixtures/openclaw-2026.9.7-core-descriptors";

const currentDescriptor = `
export const CORE_GATEWAY_METHOD_SPECS = [
  { name: "health", scope: "operator.read" },
  { name: "models.list", scope: "operator.read" },
  { name: "agents.update", scope: "operator.write", controlPlaneWrite: true },
] as const;
`;

const targetDescriptor = `
export const CORE_GATEWAY_METHOD_SPECS = [
  { name: "models.list", scope: "operator.admin" },
  { name: "agents.update", scope: "operator.write", controlPlaneWrite: true },
  { name: "gateway.identity.get", scope: "operator.read" },
] as const;
`;

const tupleDescriptor = `
const CORE_GATEWAY_METHOD_SPECS = [
  ["health", "health", "operator.read", "<=2026.7"],
  [
    "device.pair.setupCode",
    "device-pair-setup",
    "operator.admin",
    "2026.8",
    { advertise: false, compatibilityRestored: true, description: "setup code" },
  ],
  ["sessions.create", "sessions-create", "dynamic", "<=2026.7", { startup: true }],
  ["question.request", "questions", "operator.questions", "2026.8"],
] as const satisfies readonly CoreGatewayMethodSpecRow[];
`;

const upstreamSharedPolicyDescriptor = `
const CONTROL_PLANE_WRITE = { controlPlaneWrite: true };
const CORE_GATEWAY_METHOD_SPECS = [
  ["config.apply", "config", "operator.admin", "<=2026.7", CONTROL_PLANE_WRITE],
] as const;
`;

test("core Gateway descriptors are parsed without executing OpenClaw source", () => {
  const methods = parseOpenClawCoreMethodSpecs(currentDescriptor);

  assert.deepEqual(methods.map((method) => method.name), ["health", "models.list", "agents.update"]);
  assert.equal(methods[2]?.controlPlaneWrite, true);
  assert.equal(methods[0]?.advertise, true);
});

test("v8 tuple descriptors preserve scopes and policy metadata", () => {
  const methods = parseOpenClawCoreMethodSpecs(tupleDescriptor);

  assert.deepEqual(methods.map((method) => method.name), [
    "health",
    "device.pair.setupCode",
    "sessions.create",
    "question.request"
  ]);
  assert.equal(methods[1]?.family, "device-pair-setup");
  assert.equal(methods[1]?.since, "2026.8");
  assert.equal(methods[1]?.advertise, false);
  assert.equal(methods[1]?.compatibilityRestored, true);
  assert.equal(methods[2]?.scope, "dynamic");
  assert.equal(methods[3]?.scope, "operator.questions");
});

test("tuple descriptors accept the pinned OpenClaw shared mutation policy constant", () => {
  const methods = parseOpenClawCoreMethodSpecs(upstreamSharedPolicyDescriptor);

  assert.equal(methods[0]?.name, "config.apply");
  assert.equal(methods[0]?.controlPlaneWrite, true);
});

test("OpenClaw 2026.10 descriptor constants and read-sharing metadata remain structured evidence", () => {
  const methods = parseOpenClawCoreMethodSpecs(`
    const OBSERVATION = { lifetime: "observation" } as const;
    const SESSION_WRITE = { sessionAccess: { mode: "write" } } as const;
    const PORTAL_SESSION_WRITE = {
      sessionAccess: { mode: "write", allowOwnSessionScope: true, requiredTool: "portal" },
    } as const;
    const SHARED_READ = { shareMaxAgeMs: 1_000, shareInvalidationEvents: ["sessions.changed"] } as const;
    const CORE_GATEWAY_METHOD_SPECS = [
      ["sessions.describe", "sessions", "operator.read", "<=2026.7", OBSERVATION],
      ["sessions.create", "sessions", "operator.write", "<=2026.7", SESSION_WRITE],
      ["portal.session.open", "portals", "operator.write", "2026.9", PORTAL_SESSION_WRITE],
      ["models.list", "models", "operator.read", "<=2026.7", { ...SHARED_READ, shareKey: modelsListShareKey }],
    ] as const;
  `);

  assert.equal(methods.find((method) => method.name === "sessions.describe")?.lifetime, "observation");
  assert.deepEqual(methods.find((method) => method.name === "sessions.create")?.sessionAccess, { mode: "write" });
  assert.deepEqual(methods.find((method) => method.name === "portal.session.open")?.sessionAccess, {
    mode: "write",
    allowOwnSessionScope: true,
    requiredTool: "portal"
  });
  assert.deepEqual(methods.find((method) => method.name === "models.list")?.readSharing, {
    shareKey: "modelsListShareKey",
    shareMaxAgeMs: 1_000,
    shareInvalidationEvents: ["sessions.changed"]
  });
  assert.throws(
    () => parseOpenClawCoreMethodSpecs(`const CORE_GATEWAY_METHOD_SPECS = [
      ["models.list", "models", "operator.read", "<=2026.7", UNKNOWN_READ_POLICY],
    ] as const;`),
    /unsupported shared policy constant/
  );
});

test("candidate descriptor imports preserve observation and session policy metadata", () => {
  const descriptors = `
    import { OBSERVATION, UNADVERTISED, UNADVERTISED_OBSERVATION } from "./core-descriptor-options.js";
    const CORE_GATEWAY_METHOD_SPECS = [
      ["agent.wait", "agent", "operator.read", "<=2026.7", OBSERVATION],
      ["device.scopes.waitUpgrade", null, "operator.read", "2026.9", UNADVERTISED_OBSERVATION],
    ] as const;
  `;
  const options = `
    export const UNADVERTISED = { advertise: false } as const;
    export const OBSERVATION = { lifetime: "observation" } as const;
    export const UNADVERTISED_OBSERVATION = { ...UNADVERTISED, ...OBSERVATION } as const;
  `;
  const methods = parseOpenClawCoreMethodSpecs(descriptors, options);
  assert.deepEqual(methods.map(({ name, advertise, lifetime }) => ({ name, advertise, lifetime })), [
    { name: "agent.wait", advertise: true, lifetime: "observation" },
    { name: "device.scopes.waitUpgrade", advertise: false, lifetime: "observation" }
  ]);
  assert.throws(() => parseOpenClawCoreMethodSpecs(descriptors), /unsupported shared policy constant/);
});

test("changing read-sharing keys is runtime-required evidence, not silently accepted", () => {
  const current = parseOpenClawCoreMethodSpecs(`const CORE_GATEWAY_METHOD_SPECS = [
    ["models.list", "models", "operator.read", "<=2026.7"],
  ] as const;`);
  const target = parseOpenClawCoreMethodSpecs(`const CORE_GATEWAY_METHOD_SPECS = [
    ["models.list", "models", "operator.read", "<=2026.7", {
      shareKey: modelsListShareKey,
      shareMaxAgeMs: 1_000,
      shareInvalidationEvents: ["models.changed"],
    }],
  ] as const;`);
  const change = compareOpenClawCoreMethodSpecs(current, target).find((entry) => entry.method === "models.list");

  assert.equal(change?.status, "unknown");
  assert.equal(change?.authorizationEvidence, "runtime-required");
  assert.equal(change?.targetReadSharing?.shareKey, "modelsListShareKey");
  assert.match(change?.message ?? "", /live runtime verification/i);
});

test("OpenClaw 2026.9.7 observation lifetimes are preserved in compatibility evidence", () => {
  const current = parseOpenClawCoreMethodSpecs(`const CORE_GATEWAY_METHOD_SPECS = [
    ["agent.wait", "agent", "operator.write", "<=2026.7", { startup: true }],
  ] as const;`);
  const target = parseOpenClawCoreMethodSpecs(OPENCLAW_2026_9_7_CORE_DESCRIPTOR_FIXTURE);
  const wait = target.find((method) => method.name === "agent.wait");

  assert.equal(wait?.lifetime, "observation");
  assert.equal(target.filter((method) => method.lifetime === "observation").length, 5);
  assert.deepEqual(target.find((method) => method.name === "portal.session.list")?.sessionAccess, {
    mode: "write",
    allowOwnSessionScope: true,
    requiredTool: "portal"
  });

  const change = compareOpenClawCoreMethodSpecs(current, target).find(
    (entry) => entry.method === "agent.wait" && entry.message.includes("lifetime")
  );
  assert.equal(change?.status, "warning");
  assert.equal(change?.currentLifetime, null);
  assert.equal(change?.targetLifetime, "observation");
  assert.match(change?.message ?? "", /requester disconnects or restart drain/);
});

test("session-scoped Gateway access policy remains structured compatibility evidence", () => {
  const target = parseOpenClawCoreMethodSpecs(OPENCLAW_2026_9_7_CORE_DESCRIPTOR_FIXTURE);
  const added = compareOpenClawCoreMethodSpecs([], target).find((entry) => entry.method === "portal.session.open");

  assert.equal(added?.targetSessionAccess?.mode, "write");
  assert.equal(added?.targetSessionAccess?.allowOwnSessionScope, true);
  assert.equal(added?.targetSessionAccess?.requiredTool, "portal");
  assert.throws(
    () => parseOpenClawCoreMethodSpecs(`const CORE_GATEWAY_METHOD_SPECS = [
      ["portal.session.open", "portals", "operator.write", "2026.9", { sessionAccess: { mode: "write", newFutureRule: true } }],
    ] as const;`),
    /unsupported field newFutureRule/
  );
  assert.throws(
    () => parseOpenClawCoreMethodSpecs(`const CORE_GATEWAY_METHOD_SPECS = [
      ["portal.session.open", "portals", "operator.write", "2026.9", { sessionAccess: { mode: "admin" } }],
    ] as const;`),
    /unsupported sessionAccess mode/
  );
});

test("profile-dependent Gateway access is parsed and requires runtime authorization review", () => {
  const current = parseOpenClawCoreMethodSpecs(
    'const CORE_GATEWAY_METHOD_SPECS = [["models.list", "models", "operator.read", "2026.9"]] as const;'
  );
  const target = parseOpenClawCoreMethodSpecs(
    'const PROFILE_DEPENDENT = { profileAccess: "required" } as const;' +
    'const CORE_GATEWAY_METHOD_SPECS = [["models.list", "models", "operator.read", "2026.9", PROFILE_DEPENDENT]] as const;'
  );
  assert.equal(target[0]?.profileAccess, "required");
  const [change] = compareOpenClawCoreMethodSpecs(current, target);
  assert.equal(change?.status, "unknown");
  assert.equal(change?.authorizationEvidence, "runtime-required");
  assert.match(change?.message ?? "", /profile access changes/);
});

test("unknown descriptor lifetime values remain visible as unknown evidence", () => {
  const unknownTarget = parseOpenClawCoreMethodSpecs(`const CORE_GATEWAY_METHOD_SPECS = [
    ["agent.wait", "agent", "operator.write", "<=2026.7", { lifetime: "durable-observation" }],
  ] as const;`);
  const change = compareOpenClawCoreMethodSpecs(
    [{
      name: "agent.wait",
      family: "agent",
      scope: "operator.write",
      since: "<=2026.7",
      advertise: true,
      startup: true,
      controlPlaneWrite: false,
      compatibilityRestored: false,
      description: null,
      lifetime: null
    }],
    unknownTarget
  ).find((entry) => entry.method === "agent.wait" && entry.targetLifetime === "durable-observation");

  assert.equal(unknownTarget[0]?.lifetime, "durable-observation");
  assert.equal(change?.status, "unknown");
  assert.equal(change?.targetLifetime, "durable-observation");
  assert.throws(
    () => parseOpenClawCoreMethodSpecs(`const CORE_GATEWAY_METHOD_SPECS = [
      ["agent.wait", "agent", "operator.write", "<=2026.7", { lifetime: { kind: "observation" } }],
    ] as const;`),
    /invalid lifetime string/
  );
});

test("malformed or unsupported descriptor rows fail closed", () => {
  assert.throws(
    () => parseOpenClawCoreMethodSpecs("const CORE_GATEWAY_METHOD_SPECS = [{ name: \"health\", scope: \"operator.read\" }, { nope: true }] as const;"),
    /unsupported field/
  );
  assert.throws(
    () => parseOpenClawCoreMethodSpecs("const CORE_GATEWAY_METHOD_SPECS = [[\"health\", \"health\", \"operator.read\"]] as const;"),
    /invalid tuple length/
  );
  assert.throws(
    () => parseOpenClawCoreMethodSpecs("const CORE_GATEWAY_METHOD_SPECS = [{ name: \"health\", scope: \"operator.read\" }, { name: \"health\", scope: \"operator.read\" }] as const;"),
    /duplicate method/
  );
});

// Reduced from OpenClaw d2bdde99bd3e4ff2907e70c001901982f83492ce,
// src/gateway/methods/core-descriptors{,.appended}.ts. The upstream spread is row 560.
const coreWithAppendix = `
  import { CORE_GATEWAY_METHOD_SPECS_APPENDED } from "./core-descriptors.appended.js";
  export const CORE_GATEWAY_METHOD_SPECS = [
    ["health", "health", "operator.read", "<=2026.7"],
    ...CORE_GATEWAY_METHOD_SPECS_APPENDED,
  ] as const satisfies readonly CoreGatewayMethodSpecRow[];
`;
const appendedDescriptors = `
  import { OWN_SESSION_WRITE } from "./core-descriptor-options.js";
  export const CORE_GATEWAY_METHOD_SPECS_APPENDED = [
    ["chat.steerNow", "chat", "operator.write", "2026.11", OWN_SESSION_WRITE],
    ["mcp.authStatus", "mcp-auth-status", "operator.read", "2026.11"],
  ] as const satisfies readonly CoreGatewayMethodSpecRow[];
`;
const appendedPolicies = `
  export const OWN_SESSION_WRITE = { sessionAccess: { mode: "write", allowOwnSessionScope: true } } as const;
`;

test("the 2026.12.6 manifest expands the imported tail with independently scoped policies", () => {
  const specs = parseOpenClawCoreMethodSpecs(coreWithAppendix, appendedPolicies, appendedDescriptors);
  assert.deepEqual(specs.map((spec) => [spec.name, spec.scope]), [
    ["health", "operator.read"], ["chat.steerNow", "operator.write"], ["mcp.authStatus", "operator.read"]
  ]);
  assert.ok(specs[1]?.sessionAccess);
});

test("descriptor tail discovery rejects missing, ambiguous and unsupported inputs", () => {
  const parse = (core: string, appendix?: string) => parseOpenClawCoreMethodSpecs(core, appendedPolicies, appendix);
  assert.throws(() => parse(coreWithAppendix), /one final spread/);
  assert.throws(() => parse(coreWithAppendix.replace('from "./core-descriptors.appended.js"', 'from "./unknown.js"'), appendedDescriptors), /exact import/);
  assert.throws(() => parse(coreWithAppendix.replace("...CORE_GATEWAY_METHOD_SPECS_APPENDED,", "...CORE_GATEWAY_METHOD_SPECS_APPENDED, ...CORE_GATEWAY_METHOD_SPECS_APPENDED,"), appendedDescriptors), /one final spread/);
  assert.throws(() => parse(coreWithAppendix, appendedDescriptors.replace('["mcp.authStatus", "mcp-auth-status", "operator.read", "2026.11"]', '["health", "health", "operator.read", "2026.11"]')), /duplicate method health/);
  assert.throws(() => parse(coreWithAppendix, appendedDescriptors.replace('["mcp.authStatus", "mcp-auth-status", "operator.read", "2026.11"]', "...UNRESOLVED")), /unsupported shape/);
  assert.throws(() => parse(coreWithAppendix, appendedDescriptors + appendedDescriptors), /ambiguous/);
  assert.throws(() => parse(coreWithAppendix, appendedDescriptors.replace("] as const", "].concat(otherRows) as const")), /unsupported array suffix/);
});

test("required method removal and privilege escalation block update preflight evidence", async () => {
  resetOpenClawServerMethodContractDiffCache();
  const report = await getOpenClawServerMethodContractDiff(
    { currentVersion: "2026.6.8", targetVersion: "2026.7.1" },
    {
      bypassCache: true,
      now: () => new Date("2026-07-01T10:00:00.000Z"),
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/compare/")) {
          return jsonResponse({
            files: [
              { filename: "src/gateway/server-methods/models.ts" },
              { filename: "packages/gateway-protocol/src/schema/models.ts" }
            ]
          });
        }

        return new Response(url.includes("v2026.6.8") ? currentDescriptor : targetDescriptor);
      }
    }
  );

  assert.equal(report.status, "blocker");
  assert.equal(report.source, "github-static");
  assert.equal(report.currentMethodCount, 3);
  assert.equal(report.targetMethodCount, 3);
  assert.equal(report.changedServerMethodFiles.length, 1);
  assert.equal(report.changedProtocolFiles.length, 1);
  assert.equal(report.changes.some((change) => change.method === "health" && change.status === "blocker"), true);
  assert.equal(report.changes.some((change) => change.method === "models.list" && change.kind === "scope-changed"), true);
});

test("scope changes preserve unknown evidence above ordinary warnings without a privilege ladder", async () => {
  const report = await getOpenClawServerMethodContractDiff(
    { currentVersion: "2026.6.8", targetVersion: "2026.7.1" },
    {
      bypassCache: true,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/compare/")) {
          return jsonResponse({ files: [] });
        }
        return new Response(url.includes("v2026.6.8")
          ? `export const CORE_GATEWAY_METHOD_SPECS = [
              { name: "sessions.create", scope: "operator.write" },
              { name: "talk.session.create", scope: "operator.write" },
              { name: "config.schema", scope: "operator.admin" },
            ] as const;`
          : `export const CORE_GATEWAY_METHOD_SPECS = [
              { name: "sessions.create", scope: "dynamic" },
              { name: "talk.session.create", scope: "operator.talk" },
              { name: "config.schema", scope: "operator.read" },
            ] as const;`);
      }
    }
  );

  assert.equal(report.status, "unknown");
  assert.equal(report.unknownCount, 1);
  assert.equal(report.changes.find((change) => change.method === "sessions.create")?.status, "unknown");
  assert.equal(report.changes.find((change) => change.method === "sessions.create")?.authorizationEvidence, "runtime-required");
  assert.match(report.changes.find((change) => change.method === "sessions.create")?.message ?? "", /does not prove|runtime verification/i);
  assert.equal(report.changes.find((change) => change.method === "talk.session.create")?.status, "warning");
  assert.equal(report.changes.find((change) => change.method === "config.schema")?.status, "warning");
  assert.equal(report.changes.some((change) => change.status === "blocker"), false);
});

test("dynamic target descriptors never certify authorization from advertisement alone", () => {
  const methods = ["sessions.create", "sessions.patch", "sessions.delete", "node.invoke", "agent", "talk.config"];
  const changes = compareOpenClawCoreMethodSpecs(
    methods.map((name) => ({
      name,
      family: null,
      scope: "operator.write",
      since: null,
      advertise: true,
      startup: false,
      controlPlaneWrite: false,
      compatibilityRestored: false,
      description: null
    })),
    methods.map((name) => ({
      name,
      family: null,
      scope: "dynamic",
      since: null,
      advertise: true,
      startup: false,
      controlPlaneWrite: false,
      compatibilityRestored: false,
      description: null
    }))
  );

  for (const method of methods) {
    const change = changes.find((candidate) => candidate.method === method);
    assert.equal(change?.status, "unknown");
    assert.equal(change?.authorizationEvidence, "runtime-required");
    assert.match(change?.message ?? "", /runtime verification/i);
  }
});

test("optional loss with a disabled fallback is warning evidence, and operation siblings are not replacements", async () => {
  const report = await getOpenClawServerMethodContractDiff(
    { currentVersion: "2026.6.8", targetVersion: "2026.7.1" },
    {
      bypassCache: true,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/compare/")) {
          return jsonResponse({ files: [] });
        }
        return new Response(url.includes("v2026.6.8")
          ? `export const CORE_GATEWAY_METHOD_SPECS = [
              { name: "tools.catalog", scope: "operator.read" },
              { name: "talk.session.join", scope: "operator.write" },
            ] as const;`
          : `export const CORE_GATEWAY_METHOD_SPECS = [
              { name: "talk.session.create", scope: "operator.talk" },
            ] as const;`);
      }
    }
  );

  assert.equal(report.status, "warning");
  assert.equal(report.changes.find((change) => change.method === "tools.catalog")?.status, "warning");
  assert.equal(report.changes.find((change) => change.method === "talk.session.join")?.kind, "removed");
  assert.equal(report.replacedCount, 0);
});

test("required loss blocks when an unrelated operation sibling survives", () => {
  const changes = compareOpenClawCoreMethodSpecs(
    [
      { name: "required.primary", family: null, scope: "operator.read", since: null, advertise: true, startup: false, controlPlaneWrite: false, compatibilityRestored: false, description: null },
      { name: "required.sibling", family: null, scope: "operator.read", since: null, advertise: true, startup: false, controlPlaneWrite: false, compatibilityRestored: false, description: null }
    ],
    [
      { name: "required.sibling", family: null, scope: "operator.read", since: null, advertise: true, startup: false, controlPlaneWrite: false, compatibilityRestored: false, description: null }
    ],
    [{ id: "health", label: "Required composite", methods: ["required.primary", "required.sibling"], baseline: "required" }]
  );

  assert.equal(changes.find((change) => change.method === "required.primary")?.kind, "removed");
  assert.equal(changes.find((change) => change.method === "required.primary")?.status, "blocker");
});

test("explicit replacement evidence prevents a required-loss blocker", () => {
  const changes = compareOpenClawCoreMethodSpecs(
    [
      { name: "required.primary", family: null, scope: "operator.read", since: null, advertise: true, startup: false, controlPlaneWrite: false, compatibilityRestored: false, description: null },
      { name: "required.sibling", family: null, scope: "operator.read", since: null, advertise: true, startup: false, controlPlaneWrite: false, compatibilityRestored: false, description: null }
    ],
    [
      { name: "required.sibling", family: null, scope: "operator.read", since: null, advertise: true, startup: false, controlPlaneWrite: false, compatibilityRestored: false, description: null }
    ],
    [{
      id: "health",
      label: "Required composite",
      methods: ["required.primary", "required.sibling"],
      replacementEvidence: [{
        removedMethod: "required.primary",
        replacementMethods: ["required.sibling"],
        rationale: "The contract explicitly declares these two method names as aliases."
      }],
      baseline: "required"
    }]
  );

  assert.equal(changes.find((change) => change.method === "required.primary")?.kind, "replaced");
  assert.equal(changes.find((change) => change.method === "required.primary")?.status, "warning");
});

test("truncated compare evidence falls back to complete Gateway contract subtrees", async () => {
  resetOpenClawServerMethodContractDiffCache();
  const oldSha = "1".repeat(40);
  const sharedSha = "2".repeat(40);
  const newSha = "3".repeat(40);
  const currentTreeShas = new Map([
    ["src", "s".repeat(40)],
    ["src-gateway", "g".repeat(40)],
    ["src-methods", "m".repeat(40)],
    ["packages", "p".repeat(40)],
    ["packages-protocol", "q".repeat(40)]
  ]);
  const targetTreeShas = new Map([
    ["src", "S".repeat(40)],
    ["src-gateway", "G".repeat(40)],
    ["src-methods", "M".repeat(40)],
    ["packages", "P".repeat(40)],
    ["packages-protocol", "Q".repeat(40)]
  ]);
  const schemaOldSha = "4".repeat(40);
  const schemaNewSha = "5".repeat(40);
  const fileEntry = (path: string, sha: string) => ({ path, type: "blob", sha, mode: "100644" });
  const treeEntry = (path: string, sha: string) => ({ path, type: "tree", sha, mode: "040000" });
  const report = await getOpenClawServerMethodContractDiff(
    { currentVersion: "2026.6.8", targetVersion: "2026.7.1" },
    {
      bypassCache: true,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/compare/")) {
          return jsonResponse({
            status: "ahead",
            total_commits: 10_000,
            files: Array.from({ length: 300 }, (_, index) => ({ filename: `partial/file-${index}` }))
          });
        }
        if (url.includes("/commits/")) {
          const target = url.includes("2026.7.1");
          return jsonResponse({ commit: { tree: { sha: target ? "b".repeat(40) : "a".repeat(40) } } });
        }
        if (url.includes("/git/trees/")) {
          const sha = url.split("/git/trees/")[1]?.split("?")[0] ?? "";
          const target = sha === "b".repeat(40) || [...targetTreeShas.values()].includes(sha);
          if (url.includes("?recursive=1") && (sha === "a".repeat(40) || sha === "b".repeat(40))) {
            return jsonResponse({ tree: [], truncated: true });
          }
          if (sha === "a".repeat(40) || sha === "b".repeat(40)) {
            const trees = target ? targetTreeShas : currentTreeShas;
            return jsonResponse({
              tree: [treeEntry("src", trees.get("src")!), treeEntry("packages", trees.get("packages")!)],
              truncated: false
            });
          }
          if (sha === (target ? targetTreeShas.get("src") : currentTreeShas.get("src"))) {
            return jsonResponse({ tree: [treeEntry("gateway", target ? targetTreeShas.get("src-gateway")! : currentTreeShas.get("src-gateway")!)], truncated: false });
          }
          if (sha === (target ? targetTreeShas.get("src-gateway") : currentTreeShas.get("src-gateway"))) {
            return jsonResponse({ tree: [treeEntry("server-methods", target ? targetTreeShas.get("src-methods")! : currentTreeShas.get("src-methods")!)], truncated: false });
          }
          if (sha === (target ? targetTreeShas.get("src-methods") : currentTreeShas.get("src-methods"))) {
            const entries = target
              ? [fileEntry("shared.ts", sharedSha), fileEntry("new.ts", newSha)]
              : [fileEntry("old.ts", oldSha), fileEntry("shared.ts", sharedSha)];
            return jsonResponse({ tree: entries, truncated: false });
          }
          if (sha === (target ? targetTreeShas.get("packages") : currentTreeShas.get("packages"))) {
            return jsonResponse({ tree: [treeEntry("gateway-protocol", target ? targetTreeShas.get("packages-protocol")! : currentTreeShas.get("packages-protocol")!)], truncated: false });
          }
          if (sha === (target ? targetTreeShas.get("packages-protocol") : currentTreeShas.get("packages-protocol"))) {
            return jsonResponse({
              tree: [fileEntry("schema.ts", target ? schemaNewSha : schemaOldSha)],
              truncated: false
            });
          }
          return jsonResponse({ tree: [], truncated: false });
        }
        if (url.includes("v2026.6.8")) return new Response(currentDescriptor);
        return new Response(currentDescriptor);
      }
    }
  );

  assert.equal(report.status, "warning");
  assert.deepEqual(report.changedFiles, [
    "packages/gateway-protocol/schema.ts",
    "src/gateway/server-methods/new.ts",
    "src/gateway/server-methods/old.ts"
  ]);
  assert.equal(report.fileEvidenceScope, "gateway-contract-paths");
  assert.deepEqual(report.changedServerMethodFiles, [
    "src/gateway/server-methods/new.ts",
    "src/gateway/server-methods/old.ts"
  ]);
  assert.equal(report.changes.some((change) => change.method === "__comparison_truncated__"), false);
  assert.equal(report.unknownCount, 0);
});

test("live release contract evidence keeps its upstream-diff provenance", async () => {
  resetOpenClawServerMethodContractDiffCache();
  const report = await getOpenClawReleaseContractDiff({
    fromVersion: "2026.6.8",
    targetVersion: "2026.7.1",
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes("/compare/")) {
        return jsonResponse({ status: "ahead", total_commits: 1, files: [] });
      }
      return new Response(url.includes("v2026.6.8") ? currentDescriptor : targetDescriptor);
    }
  });

  assert.equal(report.source, "agentos-server-method-diff");
  assert.equal(report.fileEvidenceScope, "complete-repository");
  assert.deepEqual(report.evidenceGaps, []);
});

test("release evidence retains method policy changes and scopes inference to Gateway contract files", () => {
  const methodChanges = [{
    method: "sessions.list",
    kind: "policy-changed" as const,
    status: "unknown" as const,
    authorizationEvidence: "runtime-required" as const,
    currentScope: "operator.read",
    targetScope: "operator.read",
    currentReadSharing: null,
    targetReadSharing: {
      shareKey: "operatorReadShareKey",
      shareMaxAgeMs: 12_000,
      shareInvalidationEvents: ["sessions.changed"]
    },
    affectedOperations: ["session-list"],
    message: "Read sharing requires caller isolation review."
  }];
  const diff = adaptOpenClawServerMethodContractDiff({
    generatedAt: "fixture",
    source: "github-static",
    currentVersion: "2026.10.4",
    targetVersion: "2026.10.5",
    status: "unknown",
    currentMethodCount: 1,
    targetMethodCount: 1,
    currentRegisteredMethodCount: 1,
    targetRegisteredMethodCount: 1,
    fileEvidenceScope: "complete-repository",
    changedFiles: ["ui/src/pages/sessions/view.ts", "docs/reference/schema-history.md"],
    changedServerMethodFiles: ["src/gateway/server-methods/sessions.ts"],
    changedProtocolFiles: ["packages/gateway-protocol/sessions.schema.ts"],
    changes: methodChanges,
    blockerCount: 0,
    warningCount: 0,
    unknownCount: 1,
    renamedCount: 0,
    replacedCount: 0,
    summary: "1 method contract change, 1 unknown.",
    error: null
  });

  assert.deepEqual(diff.methodChanges, methodChanges);
  assert.deepEqual(diff.changedServerMethodFiles, ["src/gateway/server-methods/sessions.ts"]);
  assert.deepEqual(diff.changedProtocolFiles, ["packages/gateway-protocol/sessions.schema.ts"]);
  assert.deepEqual(diff.requestSchemasChanged, []);
  assert.deepEqual(diff.responseSchemasChanged, []);
  assert.equal(diff.securitySensitiveChanges.some((change) => change.includes("ui/src/pages")), false);
  assert.equal(diff.domainsChanged.includes("security"), true);
  assert.equal(diff.sessionContractChanged, true);
});

test("runtime-required unknown policies outrank ordinary warnings in the aggregate status", async () => {
  resetOpenClawServerMethodContractDiffCache();
  const report = await getOpenClawServerMethodContractDiff(
    { currentVersion: "2026.6.8", targetVersion: "2026.7.1" },
    {
      bypassCache: true,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/compare/")) return jsonResponse({ status: "ahead", total_commits: 1, files: [] });
        if (url.includes("v2026.6.8")) {
          return new Response(`const CORE_GATEWAY_METHOD_SPECS = [
            ["models.list", "models", "operator.read", "<=2026.7"],
          ] as const;`);
        }
        return new Response(`const CORE_GATEWAY_METHOD_SPECS = [
          ["models.list", "models", "operator.read", "<=2026.7", {
            lifetime: "observation",
            shareKey: modelsListShareKey,
            shareMaxAgeMs: 1_000,
          }],
        ] as const;`);
      }
    }
  );

  assert.equal(report.warningCount, 1);
  assert.equal(report.unknownCount, 1);
  assert.equal(report.status, "unknown");
});

test("diverged compare evidence remains incomplete when complete tag trees are unavailable", async () => {
  const comparePages: number[] = [];
  const report = await getOpenClawServerMethodContractDiff(
    { currentVersion: "2026.6.8", targetVersion: "2026.7.1" },
    {
      bypassCache: true,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/compare/")) {
          const page = Number(new URL(url).searchParams.get("page"));
          comparePages.push(page);
          return jsonResponse({
            status: "diverged",
            total_commits: 10_000,
            files: page === 1
              ? Array.from({ length: 300 }, (_, index) => ({ filename: `docs/file-${index}` }))
              : []
          });
        }
        return new Response(url.includes("v2026.6.8") ? currentDescriptor : currentDescriptor);
      }
    }
  );

  assert.deepEqual(comparePages, [1]);
  assert.deepEqual(report.changedServerMethodFiles, []);
  assert.deepEqual(report.changedProtocolFiles, []);
  assert.equal(report.changes.some((change) => change.method === "__comparison_truncated__" && change.status === "unknown"), true);
  assert.equal(report.unknownCount, 1);
});

test("unavailable target source produces bounded unknown evidence instead of throwing", async () => {
  const report = await getOpenClawServerMethodContractDiff(
    { currentVersion: "2026.6.8", targetVersion: "2026.7.2" },
    {
      bypassCache: true,
      fetchImpl: async (input) => {
        const url = String(input);
        return new Response(url.includes("v2026.7.2") ? "Not found" : currentDescriptor, {
          status: url.includes("v2026.7.2") ? 404 : 200
        });
      }
    }
  );

  assert.equal(report.status, "unknown");
  assert.equal(report.source, "unavailable");
  assert.match(report.error ?? "", /HTTP 404/);
});

test("invalid versions never reach the network", async () => {
  let fetchCalls = 0;
  const report = await getOpenClawServerMethodContractDiff(
    { currentVersion: "../../main", targetVersion: "2026.7.1" },
    {
      bypassCache: true,
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response("");
      }
    }
  );

  assert.equal(report.status, "unknown");
  assert.equal(fetchCalls, 0);
});

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json" }
  });
}
