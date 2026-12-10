import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

const require = createRequire(import.meta.url);
require("../tests/register-paths.cjs");
require("jiti/register.js");

const { createOfficialBackedOpenClawGatewayClient } = require("../lib/openclaw/client/official-gateway-factory.ts");
const { createOpenClawRuntimeProviderFixture } = require("./openclaw-runtime-provider-fixture.ts");
const { createDisposableOpenClawEnvironment, stopDisposableProcess } = require("./lib/disposable-openclaw-env.ts");
const { enableInstanceProtection, INSTANCE_PROTECTION_COOKIE } = require("../lib/security/instance-protection.ts");
const { createWorkspaceKnowledgeSource } = require("../lib/agentos/domains/workspace-knowledge.ts");
const { ingestKnowledgeSources } = require("../lib/agentos/domains/workspace-knowledge-ingestion.ts");

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const standalone = process.env.AGENTOS_EMPLOYEE_TEMPLATE_STANDALONE;
const { targetVersion: openClawTargetVersion, sourceCommit } = require("../lib/openclaw/runtime-target.json");
const packageRoot = process.env.OPENCLAW_EMPLOYEE_TEMPLATE_PACKAGE;
assert.ok(packageRoot, `Set OPENCLAW_EMPLOYEE_TEMPLATE_PACKAGE to the disposable OpenClaw ${openClawTargetVersion} package root.`);
const metadata = JSON.parse(await readFile(path.resolve(packageRoot, "package.json"), "utf8"));
const build = JSON.parse(await readFile(path.resolve(packageRoot, "dist/build-info.json"), "utf8"));
assert.equal(metadata.version, openClawTargetVersion);
assert.equal(build.commit, sourceCommit);
const runtime = path.resolve(packageRoot, "openclaw.mjs");
const artifacts = process.env.AGENTOS_EMPLOYEE_TEMPLATE_EVIDENCE
  ?? await mkdtemp(path.join(os.tmpdir(), "agentos-employee-template-evidence-"));
const root = await mkdtemp(path.join(os.tmpdir(), "agentos-employee-template-state-"));
const gatewayPort = await reserveLoopbackPort();
const webPort = await reserveLoopbackPort();
const webUrl = `http://127.0.0.1:${webPort}`;
const gatewayUrl = `ws://127.0.0.1:${gatewayPort}`;
const token = randomBytes(32).toString("hex");
await Promise.all([".", "tmp", "state", "workspace"].map(directory => mkdir(path.join(root, directory), { recursive: true, mode: 0o700 })));
await mkdir(artifacts, { recursive: true, mode: 0o700 });

const env = createDisposableOpenClawEnvironment({
  homeDir: root,
  overrides: {
    TMPDIR: path.join(root, "tmp"),
    OPENCLAW_CONFIG_PATH: path.join(root, "openclaw.json"),
    OPENCLAW_STATE_DIR: path.join(root, "state"),
    OPENCLAW_DISABLE_BONJOUR: "1",
    OPENCLAW_GATEWAY_URL: gatewayUrl,
    OPENCLAW_GATEWAY_TOKEN: token,
    AGENTOS_OPENCLAW_GATEWAY_URL: gatewayUrl,
    AGENTOS_OPENCLAW_GATEWAY_TOKEN: token,
    AGENTOS_RUNTIME_DIR: path.join(root, "agentos"),
    AGENTOS_MISSION_CONTROL_ROOT: path.join(root, "mission-control"),
    NEXT_TELEMETRY_DISABLED: "1"
  }
});
const provider = await createOpenClawRuntimeProviderFixture({
  modelId: "employee-template-fixture", resolveResponse: monitorFixtureResponse
});
const { session } = await enableInstanceProtection({
  username: "template-cert-owner", password: randomBytes(32).toString("hex")
}, env);
await writeFile(env.OPENCLAW_CONFIG_PATH, JSON.stringify({
  gateway: {
    mode: "local", port: gatewayPort, bind: "loopback", auth: { mode: "token", token },
    controlUi: { experimental: { templates: true } }
  },
  agents: { defaults: { workspace: path.join(root, "workspace"), model: { primary: `agentos-fixture/${provider.modelId}` } } },
  memory: { search: {
    provider: "openai", model: "text-embedding-3-small", fallback: "none",
    remote: { baseUrl: provider.baseUrl, apiKey: "employee-template-embedding-fixture" }
  } },
  models: { mode: "merge", providers: {
    "agentos-fixture": {
      baseUrl: provider.baseUrl, api: "openai-completions", apiKey: "employee-template-fixture",
      timeoutSeconds: 30, models: [{ id: provider.modelId, name: "Employee template fixture", input: ["text"], contextWindow: 32768, maxTokens: 512 }]
    }
  } },
  cron: { enabled: true },
  plugins: { allow: [] }
}), { mode: 0o600 });

let app;
let gateway;
let client;
let browser;
const gatewayArgs = [runtime, "gateway", "run", "--port", String(gatewayPort), "--bind", "loopback"];

try {
  gateway = startProcess(gatewayArgs, root, "gateway.log");
  await waitForHttp(`http://127.0.0.1:${gatewayPort}/healthz`, gateway);
  client = createClient();
  assert.equal((await rpc("status")).runtimeVersion, openClawTargetVersion);
  const originalAgents = (await rpc("agents.list")).agents.map(({ id }) => id);

  const { entries } = await rpc("templates.catalog.search", { query: "research", limit: 5 });
  assert.ok(entries.length);
  const { packageName, latestVersion } = entries[0];
  const { detail } = await rpc("templates.catalog.detail", { packageName, version: latestVersion });
  assert.equal(detail.version, latestVersion);

  app = standalone
    ? startProcess([path.resolve(standalone, "server.js")], path.resolve(standalone), "agentos.log", {
        HOSTNAME: "127.0.0.1", PORT: String(webPort)
      })
    : startProcess([
        require.resolve("next/dist/bin/next"), "dev", "--port", String(webPort), "--hostname", "127.0.0.1"
      ], project, "agentos.log");
  await waitForHttp(`${webUrl}/login`, app);
  browser = await chromium.launch({ executablePath: process.env.AGENTOS_EMPLOYEE_TEMPLATE_CHROME });
  const unauthorized = await fetch(`${webUrl}/api/workspaces/templates`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
  });
  assert.equal(unauthorized.status, 401);

  const desktop = await openTeam({ viewport: { width: 1440, height: 960 }, colorScheme: "light" });
  await expect(desktop.getByRole("button", { name: "Ready-made employee", exact: true })).toHaveAccessibleDescription("Start with a reviewed role");
  await capture(desktop, "desktop-hiring-options.png");
  await desktop.getByRole("button", { name: "Ready-made employee", exact: true }).click();
  await expect(desktop.getByRole("heading", { name: "Ready-made employees" })).toBeVisible();
  await expect.poll(() => desktop.getByRole("dialog").locator("img").evaluateAll(images =>
    images.filter(image => image.complete && image.naturalWidth > 0).length
  )).toBe(2);
  await capture(desktop, "desktop-catalog.png");
  await desktop.getByRole("button", { name: /System Monitor Check public/ }).click();
  const monitorPlacement = desktop.getByRole("radio", { name: "Create a dedicated workspace" });
  if (await monitorPlacement.isVisible()) await monitorPlacement.check();
  await desktop.getByLabel("Service URLs").fill("https://example.com/");
  await desktop.getByLabel("Expected behavior").fill("HTTP 200 with the Example Domain title.");
  await desktop.getByLabel("Monitoring interval in minutes").fill("17");
  const monitorReview = await review(desktop);
  await desktop.getByRole("checkbox", { name: /Run one scheduled check/ }).check();
  const monitor = await hire(desktop);
  const monitorAgent = (await rpc("agents.list")).agents.find(({ id }) => id === monitor.agentId);
  assert.ok(monitorAgent?.workspace);
  assert.match(await contextFor(monitor.agentId), /https:\/\/example.com/);
  const [nativeJob] = await jobsFor(monitor.agentId);
  assert.equal(nativeJob.enabled, false);
  assert.equal(nativeJob.payload.timeoutSeconds, 120);
  assert.ok(nativeJob.payload.toolsAllow.includes("web_fetch"));
  assert.equal(nativeJob.schedule.everyMs, 17 * 60_000);

  const first = await terminalRun(nativeJob.id);
  await rpc("cron.update", { id: nativeJob.id, patch: { enabled: true, schedule: { kind: "every", everyMs: 6000 } } });
  const second = await terminalRun(nativeJob.id, first.runId);
  await rpc("cron.update", { id: nativeJob.id, patch: { schedule: nativeJob.schedule } });
  assert.notEqual(first.runId, second.runId);
  const availability = await readFile(path.join(monitorAgent.workspace, "monitor-availability.md"), "utf8");
  assert.equal(availability.split("\n").filter(line => line.startsWith("- Verified ")).length, 2, availability);
  await writeFile(path.join(artifacts, "system-monitor-availability.md"), availability);
  const replay = await desktop.request.post(`${webUrl}/api/workspaces/templates`, {
    data: { intent: "apply", reviewId: monitorReview.reviewId, confirm: true, dependencyConsent: true }
  });
  assert.deepEqual(await replay.json(), monitor);
  assert.equal((await rpc("agents.list")).agents.filter(({ id }) => id === monitor.agentId).length, 1);
  await capture(desktop, "desktop-result.png");
  await desktop.getByRole("link", { name: "Open employee" }).click();
  await expect(desktop.getByText("System Monitor", { exact: true }).first()).toBeVisible({ timeout: 40_000 });
  const snapshot = await (await desktop.request.get(`${webUrl}/api/snapshot?force=true`)).json();
  const projected = snapshot.agents.find(({ id }) => id === monitor.agentId);
  assert.ok(projected?.workspaceId);
  await desktop.evaluate(({ rootPath, workspaceId }) => {
    sessionStorage.setItem(`mission-control-active-workspace-id:${rootPath}`, workspaceId);
  }, { rootPath: snapshot.diagnostics.workspaceRoot, workspaceId: projected.workspaceId });
  await desktop.goto(`${webUrl}/mission-control`, { waitUntil: "domcontentloaded" });
  await expect(desktop.locator(`.react-flow__node[data-id="${monitor.agentId}"]`)).toBeVisible({ timeout: 40_000 });
  await capture(desktop, "mission-control.png");

  const phone = await openTeam({ viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true });
  await capture(phone, "mobile-hiring-options.png");
  await phone.getByRole("button", { name: "Ready-made employee", exact: true }).click();
  await phone.getByRole("button", { name: /Growth Manager Research distribution/ }).click();
  const dedicatedPlacement = phone.getByRole("radio", { name: "Create a dedicated workspace" });
  if (await dedicatedPlacement.isVisible()) await dedicatedPlacement.check();
  await expect(phone.getByText(/Research can start independently/)).toBeVisible();
  await expect(phone.getByLabel("Product documentation or repository")).toBeHidden();
  await phone.getByText("Optional details", { exact: true }).press("Enter");
  await expect(phone.getByLabel("Product documentation or repository")).toBeVisible();
  await phone.getByText("Optional details", { exact: true }).press("Enter");
  assert.equal(await phone.getByRole("dialog").evaluate(element => element.scrollWidth > element.clientWidth + 1), false);
  await capture(phone, "mobile-growth-configuration.png");
  await phone.getByLabel("Product name").fill("Growth certification fixture");
  await phone.getByLabel("Official website").fill("https://example.com/");
  await phone.getByLabel("Marketing objectives").fill("Verify the native hiring contract in disposable state.");
  await review(phone);
  const growth = await hire(phone);
  const growthJobs = await jobsFor(growth.agentId);
  assert.equal(growthJobs.length, 1);
  assert.ok(growthJobs.every(({ enabled }) => !enabled));
  assert.match(await contextFor(growth.agentId), /Growth certification fixture/);
  assert.doesNotMatch(await contextFor(growth.agentId), /HTTP 200/);
  await expect(phone.getByRole("region", { name: "Work readiness" })).toContainText("Account access unverified");
  const growthAgent = (await rpc("agents.list")).agents.find(({ id }) => id === growth.agentId);
  assert.ok(growthAgent?.workspace);
  for (const skill of ["product-intelligence", "growth-distribution", "growth-operations"]) {
    assert.match(await readFile(path.join(growthAgent.workspace, "skills", skill, "SKILL.md"), "utf8"), new RegExp(`name: ${skill}`));
  }

  const source = {
    kind: "upload",
    archiveBase64: (await readFile(path.join(project, "employee-templates/system-monitor.tgz"))).toString("base64")
  };
  const secondPlan = await rpc("templates.add.plan", { source, agentId: "system-monitor-secondary-cert" });
  const other = await rpc("templates.add.apply", { source, agentId: secondPlan.target.agentId, planIntegrity: secondPlan.planIntegrity });
  assert.equal(other.status, "complete");
  assert.notEqual(other.workspace, monitorAgent.workspace);
  await rpc("agents.files.set", { agentId: other.agentId, name: "USER.md", content: "Service URLs\nhttps://www.iana.org/" });
  assert.match(await contextFor(other.agentId), /iana.org/);
  assert.notEqual((await jobsFor(other.agentId))[0].id, nativeJob.id);

  const tablet = await openTeam({ viewport: { width: 820, height: 1100 }, colorScheme: "light" });
  await expect(tablet.getByRole("button", { name: "Custom employee", exact: true })).toHaveAccessibleDescription(/^Join /);
  await tablet.getByRole("button", { name: "Custom employee", exact: true }).click();
  await expect(tablet.getByLabel("Start with a role")).toBeVisible();
  await capture(tablet, "tablet-custom.png");

  await ingestKnowledgeSources({
    sources: [createWorkspaceKnowledgeSource({
      id: "shared-certification-brief", kind: "prompt", label: "Shared certification brief",
      summary: "A shared test fact", locator: { kind: "prompt", text: "The shared test fact is cerulean." },
      createdAt: new Date().toISOString()
    })],
    corpusRoot: path.join(monitorAgent.workspace, "knowledge"),
    stateRoot: path.join(monitorAgent.workspace, ".openclaw", "knowledge")
  });
  const customHire = await tablet.request.post(`${webUrl}/api/agents`, {
    headers: { Origin: webUrl },
    data: {
      id: "shared-context-cert-employee", name: "Shared context employee", workspaceId: projected.workspaceId,
      modelId: `agentos-fixture/${provider.modelId}`
    }
  });
  const custom = await customHire.json();
  assert.equal(custom.nativeConfirmed, true, JSON.stringify(custom));
  assert.equal(custom.workspaceId, projected.workspaceId);
  const customAgent = (await rpc("agents.list")).agents.find(({ id }) => id === custom.agentId);
  assert.equal(customAgent?.workspace, monitorAgent.workspace);
  const upload = await readFile(path.resolve("employee-templates", "system-monitor.tgz"));
  const unsupportedJoin = await desktop.request.post(`${webUrl}/api/workspaces/templates`, {
    data: {
      intent: "review", workspaceId: projected.workspaceId,
      source: { kind: "archive", archiveBase64: upload.toString("base64") }
    }
  });
  assert.equal(unsupportedJoin.status(), 400);
  assert.match((await unsupportedJoin.json()).error, /requires a dedicated workspace/);
  const team = await openTeam({ viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true }, projected.workspaceId);
  await team.getByRole("button", { name: "Ready-made employee", exact: true }).click();
  await team.getByRole("button", { name: /Growth Manager Research distribution/ }).click();
  await expect(team.getByRole("radio", { name: /^Join / })).toBeChecked();
  await expect(team.getByLabel("Product name", { exact: true })).toBeHidden();
  await team.getByLabel("First objective (optional)").fill("Assess the shared certification brief.");
  const sharedReview = await review(team);
  assert.ok(sharedReview.workspaceName);
  await capture(team, "mobile-growth-existing-workspace.png");
  const changedPlacement = await team.request.post(`${webUrl}/api/workspaces/templates`, {
    data: { intent: "apply", reviewId: sharedReview.reviewId, confirm: true, dependencyConsent: true }
  });
  assert.equal(changedPlacement.status(), 409);
  const sharedRole = await hire(team);
  assert.equal(sharedRole.state, "complete", JSON.stringify(sharedRole));
  const replayShared = await team.request.post(`${webUrl}/api/workspaces/templates`, {
    data: { intent: "apply-workspace", reviewId: sharedReview.reviewId, confirm: true, dependencyConsent: true }
  });
  assert.deepEqual(await replayShared.json(), sharedRole);
  const sharedInventory = (await rpc("agents.list")).agents.filter(({ id }) => id === sharedRole.agentId);
  assert.equal(sharedInventory.length, 1);
  assert.equal(sharedInventory[0].workspace, monitorAgent.workspace);
  const sharedRoleJobs = await jobsFor(sharedRole.agentId);
  assert.equal(sharedRoleJobs.length, 1);
  const [sharedJob] = sharedRoleJobs;
  assert.equal(sharedJob.enabled, false);
  assert.equal(sharedJob.sessionTarget, "isolated");
  const nativeConfig = (await rpc("config.get")).config;
  const sharedPaths = [{ path: "knowledge/sources" }];
  const roleConfig = nativeConfig.agents.entries[sharedRole.agentId];
  assert.ok(roleConfig.agentDir.startsWith(path.join(env.OPENCLAW_STATE_DIR, "agents") + path.sep));
  assert.deepEqual(roleConfig.memory.search.extraPaths, sharedPaths);
  assert.equal(roleConfig.tools.fs.workspaceOnly, true);
  assert.ok(roleConfig.tools.deny.includes("exec"));
  for (const skillId of ["product-intelligence", "growth-distribution", "growth-operations"]) {
    assert.ok(roleConfig.skills.includes(skillId));
    assert.equal(await readFile(path.join(monitorAgent.workspace, "skills", skillId, "SKILL.md"), "utf8"),
      await readFile(path.join(growthAgent.workspace, "skills", skillId, "SKILL.md"), "utf8"));
  }
  assert.doesNotMatch(await contextFor(monitor.agentId), /Assess the shared certification brief/);
  await expect.poll(() => canFindSharedFact(sharedRole.agentId), { timeout: 20_000 }).toBe(true);

  const sharedMonitorPage = await openTeam({ viewport: { width: 768, height: 1024 } }, projected.workspaceId);
  await sharedMonitorPage.getByRole("button", { name: "Ready-made employee", exact: true }).click();
  await sharedMonitorPage.getByRole("button", { name: /System Monitor Check public/ }).click();
  await expect(sharedMonitorPage.getByRole("radio", { name: /^Join / })).toBeChecked();
  await sharedMonitorPage.getByLabel("Service URLs").fill("https://example.org/");
  await sharedMonitorPage.getByLabel("Expected behavior").fill("HTTP 200 from the approved service.");
  await sharedMonitorPage.getByLabel("Monitoring interval in minutes").fill("23");
  const sharedMonitorReview = await review(sharedMonitorPage);
  assert.equal(sharedMonitorReview.workspaceName, sharedReview.workspaceName);
  assert.deepEqual(sharedMonitorReview.schedules, [{ id: "check-availability", enabled: false, schedule: "Every 23 minutes" }]);
  await capture(sharedMonitorPage, "tablet-monitor-existing-workspace.png");
  const sharedMonitor = await hire(sharedMonitorPage);
  assert.equal(sharedMonitor.state, "complete", JSON.stringify(sharedMonitor));
  const replaySharedMonitor = await sharedMonitorPage.request.post(`${webUrl}/api/workspaces/templates`, {
    data: { intent: "apply-workspace", reviewId: sharedMonitorReview.reviewId, confirm: true, dependencyConsent: true }
  });
  assert.deepEqual(await replaySharedMonitor.json(), sharedMonitor);
  const [monitorInSharedWorkspace] = (await rpc("agents.list")).agents.filter(({ id }) => id === sharedMonitor.agentId);
  assert.equal(monitorInSharedWorkspace?.workspace, monitorAgent.workspace);
  const sharedMonitorJobs = await jobsFor(sharedMonitor.agentId);
  assert.equal(sharedMonitorJobs.length, 1);
  const [sharedMonitorJob] = sharedMonitorJobs;
  assert.equal(sharedMonitorJob.enabled, false);
  assert.equal(sharedMonitorJob.delivery.mode, "none");
  assert.equal(sharedMonitorJob.payload.timeoutSeconds, 120);
  assert.equal(sharedMonitorJob.schedule.everyMs, 23 * 60_000);
  assert.match(sharedMonitorJob.payload.message, /https:\/\/example.org\//);
  assert.doesNotMatch(await contextFor(monitor.agentId), /example.org/);
  const sharedMonitorConfig = (await rpc("config.get")).config.agents.entries[sharedMonitor.agentId];
  assert.equal(sharedMonitorConfig.agentDir, path.join(env.OPENCLAW_STATE_DIR, "agents", sharedMonitor.agentId, "agent"));
  assert.equal(sharedMonitorConfig.tools.fs.workspaceOnly, true);
  assert.deepEqual([...sharedMonitorConfig.tools.allow].sort(), ["edit", "read", "web_fetch", "write"]);
  assert.deepEqual(sharedMonitorConfig.memory.search.extraPaths, sharedPaths);
  await expect.poll(() => canFindSharedFact(sharedMonitor.agentId), { timeout: 20_000 }).toBe(true);
  assert.deepEqual(nativeConfig.agents.entries[custom.agentId].memory.search.extraPaths, sharedPaths, JSON.stringify(custom.warnings));
  assert.ok(!nativeConfig.agents.entries[growth.agentId].memory?.search?.extraPaths?.some(entry => entry.path === "knowledge/sources"));
  const assignmentEndpoint = `${webUrl}/api/workspaces/${encodeURIComponent(projected.workspaceId)}/knowledge/assignments`;
  const anonymousConnection = await fetch(assignmentEndpoint, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: webUrl },
    body: JSON.stringify({ agentId: monitor.agentId })
  });
  assert.equal(anonymousConnection.status, 401);
  const wrongWorkspace = await desktop.request.post(assignmentEndpoint, {
    headers: { Origin: webUrl }, data: { agentId: growth.agentId }
  });
  assert.equal(wrongWorkspace.status(), 400);
  await desktop.goto(`${webUrl}/knowledge?workspaceId=${encodeURIComponent(projected.workspaceId)}`, { waitUntil: "domcontentloaded" });
  await desktop.getByRole("button", { name: "Employees", exact: true }).click();
  await desktop.getByRole("button", { name: "Connect shared knowledge", exact: true }).click();
  const connectionDialog = desktop.getByRole("dialog", { name: "Connect shared knowledge" });
  await connectionDialog.getByLabel("Employee", { exact: true }).selectOption(monitor.agentId);
  await capture(desktop, "connect-shared-knowledge.png");
  await connectionDialog.getByRole("button", { name: "Connect library" }).click();
  // OpenClaw may require a restart to apply memory search configuration.
  await expect(desktop.getByText(/^(Shared knowledge configured in OpenClaw\.|Awaiting OpenClaw confirmation\. Check the employee profile or try again\.)$/)).toBeVisible();
  await expect.poll(() => canFindSharedFact(monitor.agentId), { timeout: 45_000 }).toBe(true);
  await expect.poll(() => canFindSharedFact(custom.agentId), { timeout: 20_000 }).toBe(true);
  assert.equal(await canFindSharedFact(growth.agentId), false);

  client.close();
  await stopDisposableProcess(gateway);
  gateway = startProcess(gatewayArgs, root, "gateway-restart.log");
  await waitForHttp(`http://127.0.0.1:${gatewayPort}/healthz`, gateway);
  client = createClient();
  const ids = (await rpc("agents.list")).agents.map(({ id }) => id);
  assert.ok([...originalAgents, monitor.agentId, growth.agentId, other.agentId, custom.agentId, sharedRole.agentId, sharedMonitor.agentId].every(id => ids.includes(id)));
  assert.equal(ids.filter(id => id === sharedMonitor.agentId).length, 1);
  assert.equal((await rpc("cron.get", { id: sharedMonitorJob.id })).enabled, false);
  assert.equal((await rpc("cron.get", { id: nativeJob.id })).enabled, true);
  assert.match(await contextFor(monitor.agentId), /example.com/);
  const confirmedConfig = await rpc("config.get");
  assert.deepEqual(confirmedConfig.config.agents.entries[custom.agentId].memory.search.extraPaths, sharedPaths);
  assert.equal(await canFindSharedFact(custom.agentId), true);
  assert.equal(await canFindSharedFact(sharedRole.agentId), true);
  assert.equal(await canFindSharedFact(sharedMonitor.agentId), true);
  await client.setConfig(`agents.entries[${JSON.stringify(custom.agentId)}].memory.search.extraPaths`, [], {
    allowCliFallback: false,
    baseHash: confirmedConfig.hash,
    replacePaths: [`agents.entries.${custom.agentId}.memory.search.extraPaths`]
  });
  await expect.poll(() => canFindSharedFact(custom.agentId), { timeout: 20_000 }).toBe(false);
  assert.equal(await canFindSharedFact(monitor.agentId), true);
  console.log(`OpenClaw ${metadata.version} verified browser hiring, same-workspace knowledge retrieval, native runs, and restart persistence with an isolated model fixture.`);
  console.log(`Evidence: ${artifacts}`);
} catch (error) {
  console.error(String(error.stack ?? error).replaceAll(token, "[redacted]").replaceAll(session, "[redacted]"));
  console.error(`Evidence: ${artifacts}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  client?.close();
  await Promise.all([stopDisposableProcess(app), stopDisposableProcess(gateway), provider.close()]);
  await rm(root, { recursive: true, force: true });
}

function startProcess(args, cwd, logName, overrides) {
  const child = spawn(process.execPath, args, { cwd, env: { ...env, ...overrides }, stdio: ["ignore", "pipe", "pipe"] });
  const log = createWriteStream(path.join(artifacts, logName), { mode: 0o600 });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.once("close", () => log.end());
  return child;
}

function createClient() {
  return createOfficialBackedOpenClawGatewayClient({
    url: gatewayUrl, token, stateDir: env.OPENCLAW_STATE_DIR, configPath: env.OPENCLAW_CONFIG_PATH,
    role: "operator", scopes: ["operator.admin", "operator.read", "operator.write"],
    clientName: "gateway-client", includeDeviceIdentityWithExplicitAuth: true, sharedStateMode: "managed-write"
  });
}

function rpc(method, params = {}) {
  return client.callNative(method, params, { timeoutMs: 60_000, allowCliFallback: false });
}

async function canFindSharedFact(agentId) {
  const result = await client.searchMemory({ agentId, query: "The shared test fact is cerulean", maxResults: 5, minScore: 0 }, {
    timeoutMs: 12_000, allowCliFallback: false
  });
  return result.results.some(({ snippet }) => snippet?.includes("The shared test fact is cerulean"));
}

async function openTeam(options, workspaceId) {
  const context = await browser.newContext(options);
  await context.addCookies([{
    name: INSTANCE_PROTECTION_COOKIE, value: encodeURIComponent(session), url: webUrl,
    httpOnly: true, sameSite: "Strict"
  }]);
  const page = await context.newPage();
  await page.goto(`${webUrl}/agents${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ""}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.getByRole("button", { name: "Add employee", exact: true }).last().click({ timeout: 40_000 });
  return page;
}

async function capture(page, name) {
  await page.screenshot({ path: path.join(artifacts, name), style: "nextjs-portal { display: none; }" });
}

async function review(page) {
  const response = templateResponse(page);
  await page.getByRole("button", { name: "Review permissions" }).click();
  const result = await response;
  const data = await result.json();
  assert.equal(result.status(), 200, data.error);
  await expect(page.getByRole("button", { name: "Hire employee", exact: true })).toBeDisabled();
  await page.getByRole("checkbox", { name: /reviewed the source/ }).check();
  return data;
}

async function hire(page) {
  const response = templateResponse(page);
  await page.getByRole("button", { name: "Hire employee", exact: true }).click();
  const result = await (await response).json();
  assert.equal(result.state, "complete", JSON.stringify(result));
  assert.equal(result.visible, true);
  await expect(page.getByRole("link", { name: "Open employee" })).toBeVisible();
  return result;
}

function templateResponse(page) {
  return page.waitForResponse(response =>
    response.url().endsWith("/api/workspaces/templates") && response.request().method() === "POST",
  { timeout: 130_000 });
}

async function contextFor(agentId) {
  return (await rpc("agents.files.get", { agentId, name: "USER.md" })).file.content;
}

async function jobsFor(agentId) {
  return (await rpc("cron.list", { includeDisabled: true })).jobs.filter(job => job.agentId === agentId);
}

async function terminalRun(id, previousRunId) {
  const latest = async () => {
    const { entries } = await rpc("cron.runs", { id, limit: 10 });
    return entries.find(entry => entry.runId !== previousRunId);
  };
  await expect.poll(async () => {
    return (await latest())?.status;
  }, { timeout: 40_000 }).toBe("ok");
  return latest();
}

function monitorFixtureResponse(prompt, messages, tools) {
  if (!/check the approved service URLs and record availability/i.test(prompt) || !Array.isArray(messages)) return;
  const filename = "monitor-availability.md";
  const endpoint = "https://example.com/";
  const results = new Map(messages.filter(message => message.role === "tool")
    .map(message => [message.tool_call_id, message.content]));
  const toolCall = (id, name, args) => ({ toolCall: { id, name, arguments: args } });
  if (results.has("monitorwrite")) return { content: "The workspace report was updated with the observed availability evidence." };
  if (!results.has("monitorread")) return toolCall("monitorread", "read", { path: filename });
  if (!results.has("monitorfetch")) {
    const args = { url: endpoint, extractMode: "text", maxChars: 2000 };
    return tools?.some(tool => tool.function?.name === "web_fetch")
      ? toolCall("monitorfetch", "web_fetch", args)
      : toolCall("monitorfetch", "dispatch_action", { id: "web_fetch", args });
  }
  const priorRows = String(results.get("monitorread")).split("\n")
    .filter(line => line.startsWith("- Verified ") || line.startsWith("- Unknown "));
  const response = String(results.get("monitorfetch")).replaceAll('\\\"', '"');
  const verified = /"status"\s*:\s*200/.test(response) && response.includes("Example Domain");
  const evidence = verified ? "HTTP 200 with Example Domain" : "expected response could not be verified";
  return toolCall("monitorwrite", "write", {
    path: filename,
    content: ["# System Monitor availability evidence", "", ...priorRows,
      `- ${verified ? "Verified" : "Unknown"} ${new Date().toISOString()} ${endpoint} · ${evidence}`, ""].join("\n")
  });
}

async function waitForHttp(url, child) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    assert.equal(child.exitCode, null, "The disposable process exited during startup.");
    const response = await fetch(url, { signal: AbortSignal.timeout(4_000) }).catch(() => null);
    if (response?.ok) return;
    await wait(500);
  }
  throw new Error("The disposable process did not become ready.");
}

async function reserveLoopbackPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
