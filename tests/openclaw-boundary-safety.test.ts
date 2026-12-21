import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const rootDir = process.cwd();

function toProjectPath(filePath: string) {
  return path.relative(rootDir, filePath).split(path.sep).join("/");
}

function walkFiles(dir: string, predicate: (filePath: string) => boolean) {
  const files: string[] = [];

  for (const entry of readdirSync(dir)) {
    const filePath = path.join(dir, entry);
    const stat = statSync(filePath);

    if (stat.isDirectory()) {
      files.push(...walkFiles(filePath, predicate));
      continue;
    }

    if (stat.isFile() && predicate(filePath)) {
      files.push(filePath);
    }
  }

  return files;
}

function readProjectSourceFiles(dirs: string[]) {
  return dirs.flatMap((dir) =>
    walkFiles(path.join(rootDir, dir), (filePath) => /\.(ts|tsx)$/.test(filePath))
  );
}

test("OpenClaw production code does not import the legacy service entrypoint", () => {
  const productionFiles = readProjectSourceFiles(["app", "components", "hooks", "lib"]).filter(
    (filePath) => toProjectPath(filePath) !== "lib/openclaw/service.ts"
  );
  const offenders = productionFiles
    .filter((filePath) => {
      const source = readFileSync(filePath, "utf8");
      return /from\s+["'][^"']*openclaw\/service["']/.test(source);
    })
    .map(toProjectPath);

  assert.deepEqual(offenders, []);
});

test("app, components, and hooks do not import low-level OpenClaw clients directly", () => {
  const allowedTransitionalApiRoutes = new Set([
    "app/api/models/providers/route.ts",
    "app/api/onboarding/models/route.ts",
    "app/api/onboarding/route.ts",
    "app/api/settings/openclaw-binary/route.ts",
    "app/api/update/route.ts"
  ]);
  const forbidden = [
    "@/lib/openclaw/cli",
    "@/lib/openclaw/client/cli-gateway-client",
    "@/lib/openclaw/client/native-ws-gateway-client",
    "@/lib/openclaw/client/gateway-client-factory"
  ];
  const offenders = readProjectSourceFiles(["app", "components", "hooks"])
    .filter((filePath) => !allowedTransitionalApiRoutes.has(toProjectPath(filePath)))
    .flatMap((filePath) => {
      const source = readFileSync(filePath, "utf8");
      return forbidden
        .filter((specifier) => source.includes(`from "${specifier}"`) || source.includes(`from '${specifier}'`))
        .map((specifier) => `${toProjectPath(filePath)} -> ${specifier}`);
    })
    .sort();

  assert.deepEqual(offenders, []);
});

test("OpenClaw direct CLI JSON usage remains in documented fallback/discovery files", () => {
  const allowed = new Set([
    "lib/openclaw/cli.ts",
    "lib/openclaw/client/cli-gateway-client.ts",
    // Package update.run cannot bind a reviewed npm target; the owner service uses exact-tag CLI.
    "lib/openclaw/application/owner-runtime-review.ts",
    "lib/openclaw/application/channel-connect-service.ts",
    // The extension installer and local host inspection have no Gateway RPC.
    "lib/openclaw/application/browser-profile-service.ts",
    "lib/openclaw/application/chatgpt-provider-auth-service.ts",
    "lib/openclaw/application/mobile-pairing-service.ts",
    "lib/openclaw/application/task-health-service.ts",
    "lib/openclaw/application/channel-directory-service.ts"
  ]);
  const offenders = readProjectSourceFiles(["lib/openclaw"])
    .filter((filePath) => readFileSync(filePath, "utf8").includes("runOpenClawJson"))
    .map(toProjectPath)
    .filter((filePath) => !allowed.has(filePath));

  assert.deepEqual(offenders, []);
});

test("OpenClaw direct CLI command usage remains in documented fallback/provisioning files", () => {
  const allowed = new Set([
    "lib/openclaw/application/channel-connect-service.ts",
    "lib/openclaw/application/chatgpt-provider-auth-service.ts",
    "lib/openclaw/application/gateway-service.ts",
    "lib/openclaw/application/mobile-pairing-service.ts",
    "lib/openclaw/application/mission-control/diagnostics.ts",
    "lib/openclaw/client/cli-gateway-client.ts",
    "lib/openclaw/reset.ts"
  ]);
  const offenders = readProjectSourceFiles(["lib/openclaw"])
    .filter((filePath) => toProjectPath(filePath) !== "lib/openclaw/cli.ts")
    .filter((filePath) => {
      const source = readFileSync(filePath, "utf8");
      return /import\s+\{[^}]*\brunOpenClaw\b[^}]*\}\s+from\s+["']@\/lib\/openclaw\/cli["']/.test(source);
    })
    .map(toProjectPath)
    .filter((filePath) => !allowed.has(filePath));

  assert.deepEqual(offenders, []);
});

test("workspace native knowledge service keeps runtime locality and CLI execution behind the adapter", () => {
  const source = readFileSync(
    path.join(rootDir, "lib/agentos/application/workspace-native-knowledge-service.ts"),
    "utf8"
  );

  assert.doesNotMatch(source, /CliOpenClawGatewayClient|runOpenClaw(?:Json)?/);
  assert.match(source, /adapter\.getMemoryIndexStatus/);
  assert.match(source, /adapter\.rebuildMemoryIndex/);
});

test("AgentOS contracts expose explicit runtime aliases instead of wildcard OpenClaw exports", () => {
  const source = readFileSync(path.join(rootDir, "lib/agentos/contracts.ts"), "utf8");

  assert.doesNotMatch(source, /export\s+type\s+\*\s+from\s+["']@\/lib\/openclaw\/types["']/);
  assert.match(source, /export type ControlPlaneSnapshot = MissionControlSnapshot;/);
  assert.match(source, /export type ControlPlaneDiagnostics = GatewayDiagnostics;/);
  assert.match(source, /export type AgentRecord = OpenClawAgent;/);
  assert.match(source, /export type RuntimeActivityRecord = RuntimeRecord;/);
  assert.match(source, /export type WorkItemRecord = TaskRecord;/);
  assert.match(source, /export type RuntimeEventFrame = \{/);
  assert.match(source, /export type RuntimeEventSubscriptionRequest = \{/);
  assert.match(source, /export type RuntimeSnapshotRecord = \{/);
});

test("app, components, and hooks use AgentOS aliases for core runtime records", () => {
  const forbiddenCoreContractTypes = [
    "GatewayDiagnostics",
    "OpenClawAgent",
    "RuntimeRecord",
    "TaskRecord",
    "WorkspaceProject"
  ];
  const offenders = readProjectSourceFiles(["app", "components", "hooks"])
    .flatMap((filePath) => {
      const source = readFileSync(filePath, "utf8");
      const matches = source.matchAll(
        /import\s+type\s+\{([\s\S]*?)\}\s+from\s+["']@\/lib\/agentos\/contracts["']/g
      );

      return Array.from(matches).flatMap((match) =>
        forbiddenCoreContractTypes
          .filter((typeName) => new RegExp(`\\b${typeName}\\b`).test(match[1]))
          .map((typeName) => `${toProjectPath(filePath)} -> ${typeName}`)
      );
    })
    .sort();

  assert.deepEqual(offenders, []);
});

test("provider reads never consult local credentials or clear runtime smoke evidence", () => {
  const routeSource = readFileSync(path.join(rootDir, "app/api/models/providers/route.ts"), "utf8");
  const serviceSource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/model-provider-state-service.ts"),
    "utf8"
  );

  assert.match(routeSource, /model-provider-state-service/);
  assert.doesNotMatch(routeSource, /node:fs\/promises|node:os|auth-profiles\.json|openclaw\.json|getOpenClawAdapter/);
  assert.equal(/openclaw\.json|auth-profiles\.json|node:fs|os\.homedir/.test(serviceSource), false);
  assert.equal(/FileBasedProvider|clearOpenAiAuthRuntimeSmokeFailures|getLatestOpenAiAuthRuntimeSmokeFailure/.test(routeSource), false);
});

test("model provider API route keeps ChatGPT OAuth behind the application service", () => {
  const routeSource = readFileSync(path.join(rootDir, "app/api/models/providers/route.ts"), "utf8");
  const serviceSource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/chatgpt-provider-auth-service.ts"),
    "utf8"
  );

  assert.match(routeSource, /connectOpenClawChatGptProvider/);
  assert.match(routeSource, /statusContext\.connection\.connected/);
  assert.doesNotMatch(routeSource, /resolveOpenAiAuthHandoff|manualCommand:\s*authHandoff\.command/);
  assert.match(serviceSource, /readOpenClawCodexPluginReady/);
  assert.match(serviceSource, /resolveExactOpenClawPluginSpec\("@openclaw\/codex", runtimeVersion\)/);
  assert.match(serviceSource, /\["plugins",\s*"install",\s*"--force",\s*"--accept-capabilities",\s*pluginSpec\]/);
  assert.match(serviceSource, /"models",\s*"auth",\s*"login"/);
  assert.match(serviceSource, /"openai"/);
  assert.match(serviceSource, /openclaw-cli-interactive/);
  assert.match(serviceSource, /"\/usr\/bin\/script"/);
  assert.match(routeSource, /authMethod:\s*z\.enum\(\["api-key",\s*"chatgpt-oauth"\]\)/);
  assert.match(routeSource, /input\.provider === "openai" && input\.authMethod === "chatgpt-oauth"/);
  assert.match(routeSource, /requireAgentOsProductPermission\(request, "secrets\.manage"\)/);
  assert.doesNotMatch(routeSource, /input\.(scopes|actor|profileId)/);
  assert.doesNotMatch(routeSource, /models\s+auth\s+login\s+--provider\s+openai-codex\s+--set-default/);
});

test("the Models catalog keeps its own results while providers refresh", () => {
  const source = readFileSync(path.join(rootDir, "components/operations/models/models-page-content.tsx"), "utf8");
  const management = source.slice(source.indexOf("const loadManagement"), source.indexOf("const loadCatalog"));
  assert.doesNotMatch(management, /setCatalog\(/);
  assert.match(source, /readManagement\(\{ view: "all", force, agentId: scopedAgentId \}\)/);
  assert.match(source, /action: "add-models", provider, modelIds, agentId: scopedAgentId/);
  assert.match(source, /setCatalog\(payload\.models\)/);
});

test("Model Library catalog requests are bounded and retain real OpenClaw fallback data", () => {
  const source = readFileSync(path.join(rootDir, "app/api/models/catalog/route.ts"), "utf8");

  assert.match(source, /listOpenClawModels\(\{ all: true \}, \{ timeoutMs: OPENCLAW_CATALOG_TIMEOUT_MS \}\)/);
  assert.match(source, /readModelCatalogCache/);
  assert.match(source, /writeModelCatalogCache/);
  assert.match(source, /resolveModelCatalogCacheAgeMs/);
  assert.match(source, /source: "openclaw-cache"/);
  assert.match(source, /age:/);
  assert.match(source, /getMissionControlSnapshot\(\{ loadProfile: "system" \}\)/);
  assert.match(source, /readOpenClawConfiguredModelIds\(\)/);
  assert.match(source, /markConfiguredCatalogModels\(result\.models, configuredModelIds\)/);
});

test("model onboarding route installs the Codex plugin before provider login when needed", () => {
  const routeSource = readFileSync(path.join(rootDir, "app/api/onboarding/models/route.ts"), "utf8");

  assert.match(routeSource, /readOpenClawCodexPluginReady/);
  assert.match(routeSource, /resolveOpenAiAuthHandoff/);
  assert.match(routeSource, /codexPluginReady/);
  assert.match(routeSource, /force:\s*input\.intent === "login-provider"\s*\?\s*input\.force === true\s*:\s*false/);
  assert.match(routeSource, /normalizeAddModelsProviderId/);
  assert.match(routeSource, /isBuiltInAddModelsProviderId/);
  assert.match(routeSource, /requireAgentOsProductPermission\(request, "secrets\.manage"\)/);
  assert.doesNotMatch(routeSource, /input\.(scopes|actor|profileId)/);
  assert.doesNotMatch(routeSource, /readOpenClawCodexPluginReady\(\)\.catch\(\(\) => true\)/);
});

test("agent chat recovery opens the scoped Models connection flow", () => {
  const shell = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");
  const chat = readFileSync(path.join(rootDir, "components/workforce/chat-page.tsx"), "utf8");
  const route = readFileSync(path.join(rootDir, "app/api/agents/[agentId]/chat/route.ts"), "utf8");
  assert.match(shell, /onConnectModelProvider=\{openAgentModelProvider\}/);
  assert.match(chat, /modelsHref\(provider, employee\.id\)/);
  assert.match(route, /recoverSilentOpenAiChatFailure/);
});

test("local Gateway port probes do not claim authenticated RPC readiness", () => {
  const probeSource = readFileSync(path.join(rootDir, "lib/openclaw/client/local-gateway-probe.ts"), "utf8");
  const snapshotLoaderSource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/mission-control/snapshot-loader.ts"),
    "utf8"
  );
  const systemReadinessSource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/mission-control/system-readiness-snapshot.ts"),
    "utf8"
  );

  assert.doesNotMatch(probeSource, /rpc:\s*\{\s*ok:\s*true\s*\}/);
  assert.match(snapshotLoaderSource, /\[localGatewayStatus, openclawCliInstalled\] = await Promise\.all\(\[\s*probeLocalGatewayStatus\(\),\s*detectOpenClaw\(\)/);
  assert.match(snapshotLoaderSource, /const openclawInstalled = openclawCliInstalled \|\| Boolean\(localGatewayStatus\?\.rpc\?\.ok\);/);
  assert.match(snapshotLoaderSource, /const shouldHydrateGatewayStatus = gatewayStatusCacheNeedsRefresh;/);
  assert.doesNotMatch(snapshotLoaderSource, /const shouldHydrateGatewayStatus = !localGatewayStatus/);
  assert.match(snapshotLoaderSource, /let resolvedGatewayStatus = gatewayStatusCache\.resolve\(gatewayStatusResult\);/);
  assert.match(systemReadinessSource, /const gatewayStatusResult = await settleGatewayStatusPayloadFromOpenClaw\(3_000\);/);
});

test("runtime state reuses the Gateway inventory and uses adapter event subscriptions", () => {
  const snapshotLoaderSource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/mission-control/snapshot-loader.ts"),
    "utf8"
  );
  const runtimeReconciliationSource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/mission-control/runtime-reconciliation.ts"),
    "utf8"
  );
  const eventBridgeSource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/event-bridge-service.ts"),
    "utf8"
  );
  assert.match(snapshotLoaderSource, /settleSessionsPayloadFromOpenClaw\(agentConfig\)/);
  assert.match(snapshotLoaderSource, /settleTaskListPayloadFromOpenClaw\(/);
  assert.match(snapshotLoaderSource, /projectMissionControlRuntimeInventory\(resolvedSessions\.value, resolvedTaskList\.value\)/);
  assert.doesNotMatch(snapshotLoaderSource, /getRuntimeSnapshot|settleRuntimeSnapshotPayloadFromOpenClaw/);
  assert.match(runtimeReconciliationSource, /mapOpenClawRuntimeSnapshotToRuntimes/);
  assert.match(eventBridgeSource, /getOpenClawAdapter\(\)\.subscribeRuntimeEvents/);
  assert.doesNotMatch(eventBridgeSource, /new NativeWsOpenClawGatewayClient/);
});

test("model auth preflight and planner runtime turns stay behind the OpenClaw adapter", () => {
  const modelAuthSource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/model-auth-service.ts"),
    "utf8"
  );
  const plannerSource = readFileSync(path.join(rootDir, "lib/openclaw/planner.ts"), "utf8");

  assert.match(modelAuthSource, /getOpenClawAdapter\(\)\.listModels/);
  assert.match(modelAuthSource, /view: "configured", agentId/);
  assert.match(modelAuthSource, /allowCliFallback: false/);
  assert.doesNotMatch(modelAuthSource, /unusableProfiles|buildOpenAiAuthLoginCommand/);
  assert.doesNotMatch(modelAuthSource, /setModelAuthOrder/);
  assert.doesNotMatch(modelAuthSource, /runOpenClaw(Json)?/);
  assert.match(plannerSource, /getOpenClawAdapter\(\)\.runAgentTurn/);
  assert.doesNotMatch(plannerSource, /runOpenClaw(Json)?/);
});

test("read-only agent config and channel discovery use the OpenClaw adapter", () => {
  const agentConfigSource = readFileSync(
    path.join(rootDir, "lib/openclaw/domains/agent-config.ts"),
    "utf8"
  );
  const channelsSource = readFileSync(path.join(rootDir, "lib/openclaw/domains/channels.ts"), "utf8");
  const directorySource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/channel-directory-service.ts"),
    "utf8"
  );

  assert.match(agentConfigSource, /const OPENCLAW_AGENT_CONFIG_PATH = "agents\.entries"/);
  assert.match(agentConfigSource, /getOpenClawAdapter\(\)\.getConfig<unknown>\(OPENCLAW_AGENT_CONFIG_PATH, options\)/);
  assert.match(channelsSource, /listChannelGroups/);
  assert.match(channelsSource, /serializeRouteToOpenClawBindingMatch/);
  assert.doesNotMatch(channelsSource, /getChannelLogs/);
  assert.doesNotMatch(channelsSource, /DiscordGuildConfig/);
  assert.match(directorySource, /getOpenClawAdapter\(\)\.getConfig<Record<string, unknown>>\("channels\.telegram"/);
  assert.doesNotMatch(agentConfigSource, /runOpenClawJson/);
  assert.doesNotMatch(channelsSource, /runOpenClawJson/);
});

test("agent config writes stay behind the OpenClaw adapter without workspace identity sync", () => {
  const source = readFileSync(path.join(rootDir, "lib/openclaw/domains/agent-config.ts"), "utf8");

  assert.doesNotMatch(source, /from\s+["']@\/lib\/openclaw\/cli["']/);
  assert.doesNotMatch(source, /runOpenClaw/);
  assert.match(source, /getOpenClawAdapter\(\)\.setConfig\(OPENCLAW_AGENT_CONFIG_PATH, entries, \{ \.\.\.options, strictJson: true \}\)/);
  assert.doesNotMatch(source, /getOpenClawAdapter\(\)\.setAgentIdentity/);
  assert.match(source, /writeFile\(identityFilePath, identityMarkdown, "utf8"\)/);
});

test("channel provisioning writes stay behind the OpenClaw adapter", () => {
  const source = readFileSync(path.join(rootDir, "lib/openclaw/application/channel-service.ts"), "utf8");

  assert.doesNotMatch(source, /from\s+["']@\/lib\/openclaw\/cli["']/);
  assert.doesNotMatch(source, /runOpenClaw/);
  assert.match(source, /getOpenClawAdapter\(\)\.provisionChannelAccount/);
  assert.match(source, /getOpenClawAdapter\(\)\.removeChannelAccount/);
  assert.match(source, /getOpenClawAdapter\(\)\.setupGmailWebhook/);
});

test("surface reconcile dry-run skips OpenClaw config writes and provider side effects", () => {
  const source = readFileSync(path.join(rootDir, "lib/openclaw/application/channel-service.ts"), "utf8");
  const surfaceRuntime = readFileSync(path.join(rootDir, "lib/openclaw/surface-runtime.ts"), "utf8");
  const route = readFileSync(path.join(rootDir, "app/api/workspaces/[workspaceId]/surfaces/reconcile/route.ts"), "utf8");
  const dialog = readFileSync(path.join(rootDir, "components/mission-control/workspace-accounts-dialog.tsx"), "utf8");

  assert.match(source, /const dryRun = input\.dryRun === true/);
  assert.match(source, /readSurfaceReconcilePreviewAudit\(confirmedPreviewAuditId\)/);
  assert.match(source, /validateSurfaceReconcilePreviewForApply/);
  assert.match(source, /surfaceReconcilePreviewMaxAgeMs = 15 \* 60 \* 1000/);
  assert.match(source, /approvedSurfaceRepairConfigPaths = new Set/);
  assert.match(source, /assertApprovedSurfaceRepairConfigPaths\(plannedConfigPaths\)/);
  assert.match(surfaceRuntime, /Current OpenClaw bindings changed since preview/);
  assert.match(source, /writeSurfaceReconcileBackup/);
  assert.match(source, /surface-reconcile\.backup-read/);
  assert.match(source, /surface-reconcile\.backup-write/);
  assert.match(source, /previousConfigValues/);
  assert.match(source, /const backup = redactSecrets/);
  assert.match(source, /const audit = redactSecrets/);
  assert.match(source, /const configMutations = dryRun\s+\?\s+undefined\s+:\s+await measureTiming\([\s\S]*?applySurfaceConfigRepairPatch/);
  assert.doesNotMatch(source, /surface-reconcile\.telegram-settings-side-effects/);
  assert.match(source, /if \(!dryRun\) \{\s+invalidateSnapshotCache\(\);/);
  assert.match(source, /writeSurfaceReconcileAudit/);
  assert.match(route, /surfaceReconcileApplyConfirmation = "apply-surface-reconcile"/);
  assert.match(route, /Integration repair apply requires explicit confirmation/);
  assert.match(route, /Integration repair apply requires a dry-run preview audit id/);
  assert.doesNotMatch(dialog, /window\.confirm/);
  assert.match(dialog, /OpenClaw binding diagnostics/);
  assert.match(dialog, /Apply OpenClaw binding repair/);
  assert.match(dialog, /handleApplySurfaceRepairPreview/);
});

test("settings device access repair stays behind the OpenClaw adapter", () => {
  const source = readFileSync(path.join(rootDir, "lib/openclaw/application/settings-service.ts"), "utf8");

  assert.doesNotMatch(source, /from\s+["']@\/lib\/openclaw\/cli["']/);
  assert.doesNotMatch(source, /runOpenClawJson/);
  assert.match(source, /getOpenClawAdapter\(\)\.approveDeviceAccess/);
});

test("dashboard gateway permission issues route to Settings repair flow", () => {
  const source = readFileSync(path.join(rootDir, "components/operations/dashboard/dashboard-page-content.tsx"), "utf8");
  const projection = readFileSync(path.join(rootDir, "lib/agentos/ui/operator-runtime-projection.ts"), "utf8");

  assert.match(source, /OperatorRecoveryLink/);
  assert.match(projection, /operator-scope approval\|device access\|pairing-pending\|scope upgrade/);
  assert.match(projection, /Review Gateway permissions/);
  assert.match(projection, /href: "\/settings#gateway"/);
  assert.doesNotMatch(source, /fetch\(["']\/api\/settings\/gateway/);
});

test("system onboarding repairs Gateway auth before runtime state verification", () => {
  const source = readFileSync(path.join(rootDir, "app/api/onboarding/route.ts"), "utf8");
  const repairIndex = source.indexOf("const repairedGatewayAuth = await repairGatewayAuthForSystemSetup");
  const runtimeStateIndex = source.indexOf("await touchOpenClawRuntimeStateAccess");

  assert.notEqual(repairIndex, -1);
  assert.notEqual(runtimeStateIndex, -1);
  assert.equal(repairIndex < runtimeStateIndex, true);
  assert.match(source, /const readyTimeoutMs = 180_000/);
  assert.match(source, /const postAuthRepairReadyTimeoutMs = 180_000/);
  assert.match(source, /const readyStatusIntervalMs = 5_000/);
  assert.match(source, /waitForReadySnapshotAfterGatewayAuthRepair/);
  assert.match(source, /clearMissionControlCaches\(\);/);
  assert.match(source, /\["gateway", "restart", "--force", "--json"\]/);
  assert.match(source, /repairGatewayAuthForSystemSetup\(\s*latestSnapshot,\s*send,\s*gatewayStatusRetry,\s*openClawBin\s*\)/);
  assert.match(source, /resolveGatewayAuthSetupIssueFromGatewayStatus/);
  assert.match(source, /syncGatewayAuthTokenBeforeFirstStart/);
  assert.match(source, /gatewayInstallNeedsAgentOsTokenSync/);
  assert.match(source, /saveGatewayNativeAuthCredential/);
  assert.match(source, /Preparing Gateway auth for AgentOS before first start/);
  assert.match(source, /needsGatewayBootstrapConfigRepair/);
  assert.match(source, /\["config", "set", "gateway\.mode", "local"\]/);
  assert.match(source, /writeLocalGatewayBootstrapConfig\(token, async/);
  assert.match(source, /runCommand\(openClawBin, args, send, \{ streamOutput: false \}\)/);
  assert.doesNotMatch(source, /\["config", "set", "gateway\.auth\.token", token\]/);
  assert.match(source, /Rotating the local Gateway token before system setup readiness/);
  assert.doesNotMatch(source, /generateGatewayNativeAuthToken/);
  assert.match(source, /AgentOS repaired local Gateway token auth during system setup verification/);
});

test("system onboarding prepares local Gateway config before waiting on native readiness", () => {
  const source = readFileSync(path.join(rootDir, "app/api/onboarding/route.ts"), "utf8");
  const preStartRepairIndex = source.indexOf("if (needsGatewayBootstrapConfigRepair(gatewayStatus))");
  const startIndex = source.indexOf('message: "Starting the local gateway service..."');
  const postStartRepairIndex = source.indexOf("Gateway service started without usable local config");
  const waitIndex = source.indexOf('message: "Waiting for AgentOS to detect a live OpenClaw gateway..."');

  assert.notEqual(preStartRepairIndex, -1);
  assert.notEqual(startIndex, -1);
  assert.notEqual(postStartRepairIndex, -1);
  assert.notEqual(waitIndex, -1);
  assert.equal(preStartRepairIndex < startIndex, true);
  assert.equal(postStartRepairIndex < waitIndex, true);
  assert.match(source, /AgentOS prepared Gateway local mode and token auth before first Gateway start/);
  assert.match(source, /AgentOS repaired missing Gateway local config after the first start attempt/);
});

test("planner provisioning writes stay behind the OpenClaw adapter", () => {
  const source = readFileSync(path.join(rootDir, "lib/openclaw/planner.ts"), "utf8");

  assert.doesNotMatch(source, /from\s+["']@\/lib\/openclaw\/cli["']/);
  assert.doesNotMatch(source, /runOpenClaw/);
  assert.match(source, /getOpenClawAdapter\(\)\.provisionChannelAccount/);
  assert.match(source, /getOpenClawAdapter\(\)\.provisionAutomation/);
});

test("Gateway compatibility aliases stay centralized outside application services", () => {
  const compatibilitySource = readFileSync(
    path.join(rootDir, "lib/openclaw/client/gateway-compatibility.ts"),
    "utf8"
  );
  const capabilitySource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/capability-matrix-service.ts"),
    "utf8"
  );
  const nativeClientSource = readFileSync(
    path.join(rootDir, "lib/openclaw/client/native-ws-gateway-client.ts"),
    "utf8"
  );

  assert.match(compatibilitySource, /models\.authOrder\.set/);
  assert.match(compatibilitySource, /models\.auth\.order\.set/);
  assert.match(compatibilitySource, /agentIdentity/);
  assert.match(compatibilitySource, /deviceApproval/);
  assert.match(compatibilitySource, /channelProvisioning/);
  assert.match(compatibilitySource, /channelRemoval/);
  assert.match(compatibilitySource, /gmailProvisioning/);
  assert.match(compatibilitySource, /automationProvisioning/);
  assert.match(compatibilitySource, /label: "Model auth order"/);
  assert.match(compatibilitySource, /getOpenClawGatewayOperationLabel/);
  assert.doesNotMatch(capabilitySource, /const knownGatewayFirstMethods = \[/);
  assert.match(capabilitySource, /OPENCLAW_GATEWAY_COMPATIBILITY_OPERATIONS/);
  assert.match(capabilitySource, /buildGatewayMethodContractAudit/);
  assert.match(capabilitySource, /getOpenClawGatewayOperationLabel\(entry\.operation\)/);
  assert.match(nativeClientSource, /gatewayFirstCompatible/);
  assert.match(nativeClientSource, /getOpenClawGatewayMethodCandidates/);
});

test("settings gateway card keeps contract and fallback evidence in historical diagnostics", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/settings-control-center.tsx"), "utf8");

  assert.match(source, /Historical evidence/);
  assert.match(source, /Show saved technical report/);
  assert.match(source, /visibleContractIssues/);
  assert.match(source, /formatContractStatus\(check\.status\)/);
  assert.match(source, /check\.suggestedRecovery/);
  assert.match(source, /Gateway fallback diagnostics/);
  assert.match(source, /diagnostic\.operationLabel/);
});

test("CLI runtime event subscriptions fail closed instead of pretending to stream", () => {
  const source = readFileSync(path.join(rootDir, "lib/openclaw/client/cli-gateway-client.ts"), "utf8");

  assert.match(source, /subscribeRuntimeEvents/);
  assert.match(source, /require the native Gateway transport/);
  assert.doesNotMatch(source, /subscribeRuntimeEvents[\s\S]*return\s+\{\s*close\(\)/);
});

test("CLI mission dispatch fallback bounds OpenClaw agent execution", () => {
  const runnerSource = readFileSync(path.join(rootDir, "scripts/openclaw-mission-dispatch-runner.mjs"), "utf8");
  const lifecycleSource = readFileSync(path.join(rootDir, "lib/openclaw/domains/mission-dispatch-lifecycle.ts"), "utf8");

  assert.match(lifecycleSource, /OPENCLAW_AGENT_TIMEOUT_SECONDS/);
  assert.match(runnerSource, /process\.env\.OPENCLAW_BIN \|\| "openclaw"/);
  assert.match(runnerSource, /"--timeout",\s*String\(timeoutSeconds\)/);
  assert.match(runnerSource, /OpenClaw mission timed out after/);
  assert.match(runnerSource, /SIGKILL/);
});

test("generated Telegram delegation helper uses configured OpenClaw binary and timeout", () => {
  const source = readFileSync(path.join(rootDir, "lib/openclaw/domains/agent-provisioning.ts"), "utf8");

  assert.match(source, /process\.env\.OPENCLAW_BIN \|\| "openclaw"/);
  assert.match(source, /"--timeout",\s*String\(timeoutSeconds\)/);
  assert.match(source, /timeout: timeoutSeconds \* 1000 \+ 15000/);
  assert.doesNotMatch(source, /execFileAsync\("openclaw", args/);
});

test("full uninstall reset is OpenClaw-first and fail-closed", () => {
  const source = readFileSync(path.join(rootDir, "lib/openclaw/reset.ts"), "utf8");

  assert.match(source, /const openClawNativeUninstallArgs = \[/);
  assert.match(source, /"--service"/);
  assert.match(source, /"--state"/);
  assert.match(source, /runOpenClawNativeTeardown/);
  assert.match(source, /preview\.nativeOpenClaw/);
  assert.doesNotMatch(source, /removeOpenClawLocalState/);
  assert.doesNotMatch(source, /continue with local state cleanup/);
  assert.doesNotMatch(source, /"--all"/);

  const nativeIndex = source.indexOf("runOpenClawNativeTeardown");
  const agentOsIndex = source.indexOf("await (dependencies.runAgentOsCleanup", nativeIndex);
  assert.equal(nativeIndex >= 0 && agentOsIndex > nativeIndex, true);
});

test("AgentOS does not seed legacy openai-codex model refs in production code", () => {
  const offenders = [
    path.join(rootDir, "app/api/models/providers/route.ts"),
    path.join(rootDir, "lib/openclaw/fallback.ts")
  ]
    .filter((filePath) => readFileSync(filePath, "utf8").includes("openai-codex/gpt-"))
    .map(toProjectPath);

  assert.deepEqual(offenders, []);
});

test("OpenClaw local module imports do not introduce cycles", () => {
  const files = readProjectSourceFiles(["lib/openclaw"]);
  const fileSet = new Set(files.map(toProjectPath));
  const graph = new Map<string, string[]>();

  for (const filePath of files) {
    const source = readFileSync(filePath, "utf8");
    const imports: string[] = [];
    const importPattern =
      /import(?:[\s\S]*?from\s*)?["']([^"']+)["']|export\s+\{[\s\S]*?\}\s+from\s*["']([^"']+)["']/g;
    let match: RegExpExecArray | null;

    while ((match = importPattern.exec(source))) {
      const specifier = match[1] ?? match[2];
      const resolved = resolveLocalOpenClawImport(filePath, specifier);

      if (resolved && fileSet.has(resolved)) {
        imports.push(resolved);
      }
    }

    graph.set(toProjectPath(filePath), imports);
  }

  const cycles = findCycles(graph);

  assert.deepEqual(cycles, []);
});

test("sidebar exposes config-driven mission and admin navigation routes", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/sidebar.tsx"), "utf8");
  const navigationSource = readFileSync(path.join(rootDir, "components/mission-control/navigation-config.ts"), "utf8");

  assert.match(source, /navigation-config/);
  assert.match(navigationSource, /NavigationSectionId = "operate" \| "system"/);
  assert.match(source, /type SidebarItem = NavigationItem/);
  assert.match(source, /const sidebarItems = navigationItems;/);
  assert.match(navigationSource, /href: "\/", aliases: \["\/mission-control", "\/dashboard"\]/);
  assert.match(navigationSource, /href: "\/team", aliases: \["\/agents", "\/chat"\]/);
  assert.match(navigationSource, /href: "\/knowledge", aliases: \["\/files", "\/integrations", "\/accounts", "\/channels"\]/);
  assert.match(navigationSource, /label: "Automations", href: "\/operations", icon: CalendarClock, section: "operate"/);
  assert.match(navigationSource, /href: "\/settings", aliases: \["\/models", "\/updates", "\/operator-access"\]/);
  assert.match(source, /onOpenWorkspaceCreate: \(\) => void;/);
  assert.match(source, /<span className="block truncate text-\[0\.82rem\] font-medium">New workspace<\/span>/);
  assert.match(source, /onOpenWorkspaceCreate\(\);[\s\S]*?setOpen\(false\);/);
  assert.doesNotMatch(source, /label: "Diagnostics"/);
  assert.doesNotMatch(source, /label: "Sessions"/);
  assert.doesNotMatch(source, /label: "Billing"/);
  assert.doesNotMatch(source, /label: "Audit Logs"/);
});

test("desktop and mobile navigation mark the current destination", () => {
  const desktop = readFileSync(path.join(rootDir, "components/mission-control/sidebar.tsx"), "utf8");
  const mobile = readFileSync(path.join(rootDir, "components/mission-control/workforce-mobile-navigation.tsx"), "utf8");
  assert.match(desktop, /isNavigationItemActive\(displayedItem, pathname\)/);
  assert.match(mobile, /isNavigationItemActive\(item, pathname\)/);
  assert.match(desktop, /aria-current=\{active \? "page" : undefined\}/);
  assert.match(mobile, /aria-current=\{current \? "page" : undefined\}/);
});

test("sidebar keeps its header and user footer fixed around scrollable navigation", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/sidebar.tsx"), "utf8");

  assert.match(source, /<div className="shrink-0">[\s\S]*?<SidebarBrand[\s\S]*?<WorkspaceSwitcher[\s\S]*?<SidebarCreateAgentAction/);
  assert.match(source, /<nav aria-label="Primary" className="sidebar-scroll mt-6 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">/);
  assert.match(source, /<SidebarUserMenu[\s\S]*?operatorProfile=\{operatorProfile\}/);
  assert.match(source, /function SidebarUserMenu\(\{/);
  assert.match(source, /aria-haspopup="menu"/);
  assert.match(source, /aria-label="User menu"/);
  assert.match(source, /aria-label="Expand sidebar to user menu"/);
  assert.match(source, /fetch\("\/api\/profile", \{ cache: "no-store", signal: controller\.signal \}\)/);
  assert.match(source, /<RailTooltip label=\{resolveOperatorDisplayName\(operatorProfile\)\}[\s\S]*?<UserAvatar profile=\{operatorProfile\} \/>/);
  assert.match(source, /profile\.avatarDataUrl \? \([\s\S]*?src=\{profile\.avatarDataUrl\}/);
  assert.match(source, /label=\{pinned \? "Close sidebar" : "Keep sidebar open"\}/);
  assert.match(source, /aria-pressed=\{pinned\}/);
  assert.match(source, /<SidebarPanelToggleIcon filled=\{pinned\} \/>/);
  assert.match(source, /filled \? "fill-slate-950 dark:fill-slate-100" : "fill-transparent"/);
  assert.match(source, /const collapsedSidebarItemsWithUpdates = collapsedNavigationItems;/);
  assert.match(source, /\{collapsedSidebarItemsWithUpdates[\s\S]*?\.filter\(\(item\) => item\.section === section\.id\)/);
  assert.match(source, /profile\.email\.trim\(\) \|\| \(profile\.username\.trim\(\) \? `@\$\{profile\.username\.trim\(\)\}` : "Personal account"\)/);
  assert.match(source, /<UserProfileDialog[\s\S]*?open=\{profileOpen\}/);
  assert.match(source, /onProfileSaved=\{onProfileSaved\}/);
  assert.match(source, /label="Team"/);
  assert.match(source, /label="Lock AgentOS"/);
  assert.match(source, /label="Sign out"/);
  assert.doesNotMatch(source, /label="Login & Protection"/);
  assert.doesNotMatch(source, /function SidebarThemeMenuAction/);
});

test("settings shell no longer hardcodes a light-only wrapper", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");

  assert.match(
    source,
    /className=\{cn\([\s\S]*?"mission-shell relative min-h-screen overflow-hidden"[\s\S]*?surfaceTheme === "light" && "mission-shell--light"/
  );
  assert.match(source, /<SettingsControlCenter \{\.\.\.settingsPanelProps\} sidebarOpen=\{isSidebarOpen\}/);
  assert.match(source, /collapsed=\{!isSidebarOpen\}[\s\S]*?settingsMode/);
  assert.match(source, /isSidebarOpen \? "lg:left-\[316px\]" : "lg:left-\[80px\]"/);
});

test("workspace creation provides a compact mobile-first basic flow", () => {
  const source = readFileSync(
    path.join(rootDir, "components/mission-control/workspace-wizard/workspace-wizard-dialog.tsx"),
    "utf8"
  );

  assert.match(source, /contentClassName="[^"]*h-\[100dvh\][^"]*max-h-\[100dvh\][^"]*w-screen[^"]*rounded-none/);
  assert.match(source, /<MobileWorkspaceCreateForm/);
  assert.match(source, /id="mobile-workspace-name"/);
  assert.match(source, /id="mobile-workspace-goal"/);
  assert.match(source, /id="mobile-workspace-source"/);
  assert.match(source, /id="mobile-workspace-template"/);
  assert.match(source, /Core team · Balanced model · Standard setup/);
  assert.match(source, /className="flex w-full items-center gap-2 md:hidden"/);
  assert.match(source, /onClick=\{\(\) => void onCreateWorkspace\(\)\}/);
});

test("mission shell supports hover and pinned sidebar modes", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");
  const mobileSettingsHeaderStart = source.indexOf('"fixed inset-x-0 top-0 z-');
  const mobileSettingsHeaderEnd = source.indexOf("<MobileNavigationDrawer", mobileSettingsHeaderStart);

  assert.match(source, /const \[isSidebarOpenState, setIsSidebarOpen\] = useState\(false\);/);
  assert.match(source, /const \[isCompactViewport, setIsCompactViewport\] = useState\(false\);/);
  assert.match(source, /const isSidebarOpen = isSidebarOpenState \|\| \(isSidebarPinned && !isCompactViewport\);/);
  assert.match(source, /const \{ isSidebarPinned, setIsSidebarPinned \} = useSidebarPinning\(\);/);
  assert.match(source, /function shouldKeepSidebarOpenForPortal\(target: EventTarget \| null\)/);
  assert.match(source, /target\.closest\('\[role="dialog"\], \[data-radix-popper-content-wrapper\], \[data-sidebar-portal\]'\)/);
  assert.match(source, /document\.querySelector\('\[role="dialog"\]'\)/);
  assert.match(source, /const handleSidebarPinToggle = useCallback\(\(\) => \{/);
  assert.match(source, /window\.matchMedia\("\(max-width: 1023px\)"\)\.matches/);
  assert.match(source, /setIsSidebarPinned\(\(current\) => \{[\s\S]*?setIsSidebarOpen\(nextPinned\);/);
  assert.match(source, /const isSidebarHoverLocked =\s*isSidebarPinned \|\| isSidebarCreateAgentDialogOpen \|\| isSidebarAgentActionModalOpen;/);
  assert.match(source, /onMouseEnter=\{\(\) => \{\s*if \(!isSidebarHoverLocked\) \{\s*setIsSidebarOpen\(true\);/);
  assert.match(
    source,
    /onMouseLeave=\{\(event\) => \{\s*if \(isSidebarPinned \|\| shouldKeepSidebarOpenForPortal\(event\.relatedTarget\)\) \{\s*return;\s*\}\s*setIsSidebarOpen\(false\);/
  );
  assert.match(source, /onFocusCapture=\{\(\) => \{\s*if \(!isSidebarPinned\) \{\s*setIsSidebarOpen\(true\);/);
  assert.match(
    source,
    /onBlurCapture=\{\(event\) => \{\s*if \(isSidebarPinned \|\| shouldKeepSidebarOpenForPortal\(event\.relatedTarget\)\) \{\s*return;\s*\}\s*if \(!event\.currentTarget\.contains\(event\.relatedTarget as Node \| null\)\) \{\s*setIsSidebarOpen\(false\);/
  );
  assert.match(source, /sidebarPinned=\{isSidebarPinned\}[\s\S]*?onToggleCollapsed=\{handleSidebarPinToggle\}/);
  const drawer = readFileSync(path.join(rootDir, "components/mission-control/mobile-navigation-drawer.tsx"), "utf8");
  assert.match(drawer, /Dialog\.Close[\s\S]*aria-label="Close navigation"/);
  assert.match(source, /aria-label="Open navigation"/);
  assert.match(source, /onClick=\{\(\) => setIsSidebarOpen\(true\)\}/);
  assert.match(drawer, /onOpenChange=\{onOpenChange\}/);
  assert.match(source, /MobileNavigationDrawer open=\{isCompactViewport && isSidebarOpen\} onOpenChange=\{setIsSidebarOpen\}/);
  assert.match(source, /aria-label=\{isInspectorOpen \? "Close inspector" : "Open inspector"\}/);
  assert.equal(source.match(/<MissionControlCanvasTitlePill surfaceTheme=\{surfaceTheme\} \/>/g)?.length, 1);
  assert.ok(mobileSettingsHeaderStart >= 0 && mobileSettingsHeaderEnd > mobileSettingsHeaderStart);
  assert.doesNotMatch(source.slice(mobileSettingsHeaderStart, mobileSettingsHeaderEnd), /connectionState/);
  assert.doesNotMatch(source, /sidebarOpenStorageKey/);
});

test("operations shell shares the persistent pinned sidebar behavior", () => {
  const source = readFileSync(path.join(rootDir, "components/operations/operations-shell.tsx"), "utf8");
  const operationsUiSource = readFileSync(path.join(rootDir, "components/operations/operations-ui.tsx"), "utf8");
  const pinningSource = readFileSync(
    path.join(rootDir, "components/mission-control/use-sidebar-pinning.ts"),
    "utf8"
  );

  assert.match(source, /const \{ isSidebarPinned, setIsSidebarPinned \} = useSidebarPinning\(true\);/);
  assert.match(source, /sidebarPinned=\{isSidebarPinned\}/);
  assert.match(source, /onToggleCollapsed=\{handleSidebarPinToggle\}/);
  assert.match(source, /if \(!isSidebarPinned\) setSidebarExpanded\(false\);/);
  assert.match(pinningSource, /agentos\.sidebar\.pinned/);
  assert.match(pinningSource, /window\.localStorage\.setItem\(sidebarPinnedStorageKey, String\(nextPinned\)\)/);
  assert.match(operationsUiSource, /<RuntimeIssueIndicator/);
  assert.match(operationsUiSource, /connectionState === "retrying"/);
  assert.doesNotMatch(operationsUiSource, /compact \? "h-11 px-3"/);
});

test("command bar collapses when empty on mobile and desktop", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/command-bar.tsx"), "utf8");

  assert.match(source, /const isComposerEmpty =\s*!isComposerActive[\s\S]*?composeSuggestion === null;/);
  assert.match(source, /const isDesktopCollapsed =[\s\S]*?isDesktopLayout[\s\S]*?isComposerEmpty;/);
  assert.match(source, /const isMobileCollapsed =[\s\S]*?!isDesktopLayout[\s\S]*?!isDockHovered[\s\S]*?isComposerEmpty;/);
  assert.match(source, /shouldForceCollapsedComposer \|\| isDesktopCollapsed \|\| isMobileCollapsed/);
  assert.match(source, /shouldRenderCollapsedComposer && "max-w-\[360px\]"/);
});

test("settings control center exposes hash navigation for subpages", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/settings-control-center.tsx"), "utf8");

  assert.match(source, /type SettingsSectionId =[\s\S]*?\| "diagnostics"/);
  assert.match(source, /type SettingsSectionId =[\s\S]*?\| "advanced"/);
  assert.match(source, /const settingsSections: SettingsSection\[] = \[/);
  assert.match(source, /const legacySettingsSections: SettingsSection\[] = \[/);
  assert.match(source, /\{ id: "gateway", label: "Gateway & auth", icon: ShieldCheck, group: "OpenClaw" \}/);
  assert.match(source, /\{ id: "capabilities", label: "Capabilities & contracts", icon: ListChecks, group: "OpenClaw" \}/);
  assert.match(source, /\{ id: "diagnostics", label: "Diagnostics & recovery", icon: TerminalSquare, group: "System" \}/);
  assert.match(source, /const settingsSectionGroups = \["Core", "OpenClaw", "Workspace", "System"\] as const;/);
  assert.match(source, /function SettingsSectionNavigation\(/);
  assert.match(source, /"border-t px-2\.5 pb-3 pt-2"/);
  assert.match(source, /"bg-\[#080d16\] text-slate-100"/);
  assert.match(source, /"border border-white\/\[0\.10\] bg-\[#121d2d\] text-slate-100/);
  assert.match(source, /"border-white\/\[0\.08\] bg-\[#0c1522\]"/);
  assert.match(source, /"sticky top-\[92px\] hidden[^"]*lg:block"/);
  assert.doesNotMatch(source, /overflow-x-auto rounded-\[18px\]/);
  assert.match(source, /aria-label="Settings sections"/);
  assert.match(source, /href=\{`\/settings#\$\{section\.id\}`\}/);
  assert.match(source, /onSelect\(section\.id\);/);
  assert.match(source, /event\.currentTarget\.closest\("details"\)\?\.removeAttribute\("open"\);/);
  assert.doesNotMatch(source, /title="Settings Sections"/);
  assert.doesNotMatch(source, /resolveSettingsSectionStatus\(/);
  assert.match(source, /function SettingsToggle\(/);
  assert.match(source, /role="switch"/);
  assert.match(source, /aria-checked=\{checked\}/);
  assert.match(source, /const saveToolSetting = async \(settingId: ToolSettingId, enabled: boolean\)/);
  assert.match(source, /applyToolSettings\(nextSettings\);/);
  assert.match(source, /applyToolSettings\(previousSettings\);/);
  assert.match(source, /Changes save automatically\./);
  assert.match(source, /Saving…/);
  assert.match(source, /Saved/);
  assert.doesNotMatch(source, /Save changes/);
  assert.doesNotMatch(source, />\s*Disabled\s*<\/button>[\s\S]*?>\s*Enabled\s*<\/button>/);
  assert.match(source, /case "capabilities":\s*return "capabilities";/);
  assert.match(source, /case "diagnostics":\s*return "diagnostics";/);
  assert.doesNotMatch(source, /id: "billing"/);
  assert.doesNotMatch(source, /id: "audit-logs"/);
});

test("sidebar keeps diagnostics out of the premium navigation surface", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/sidebar.tsx"), "utf8");

  assert.match(source, /function resolveOperatorStatusTone\(/);
  assert.match(source, /presentOperatorRuntime/);
  assert.doesNotMatch(source, /snapshot\.diagnostics\.issues/);
  assert.doesNotMatch(source, /resolveSidebarDiagnosticIssue/);
  assert.doesNotMatch(source, /Gateway-first request fell back to CLI/);
  assert.doesNotMatch(source, /visibleDiagnosticIssue/);
});

test("mission control snapshot does not call Gateway config.get for remote url", () => {
  const source = readFileSync(
    path.join(rootDir, "lib/openclaw/application/mission-control/payload-loader.ts"),
    "utf8"
  );

  assert.match(source, /const stateRoot = getOpenClawStateRootPath\(\);[\s\S]*readFile\(path\.join\(stateRoot, "openclaw\.json"\), "utf8"\)/);
  assert.match(source, /readNestedConfigValue\(config, gatewayRemoteUrlConfigKey\)/);
  assert.doesNotMatch(source, /call<unknown>\("config\.get", \{\}, \{ timeoutMs: 5_000 \}\)/);
});

test("settings control center renders a single hash-selected section", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/settings-control-center.tsx"), "utf8");

  assert.match(source, /type SettingsSectionId =[\s\S]*?"danger-zone";/);
  assert.match(source, /const \[activeSection, setActiveSection\] = useState<SettingsSectionId>\(\(\) => resolveInitialSettingsSection\(\)\)/);
  assert.match(source, /window\.addEventListener\("hashchange", syncActiveSectionFromHash\)/);
  assert.match(source, /\{ id: "general", label: "General", icon: Wrench, group: "Core" \}/);
  assert.match(source, /case "general":\s*return "general"/);
  assert.match(source, /case "tools":\s*case "ai-tools":\s*return "ai-tools"/);
});

test("update check treats loading registry status as loading instead of up to date", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");

  assert.match(source, /const isUpdateRegistryLoading =/);
  assert.match(source, /toast\.message\("Update registry is still loading\."/,);
  assert.match(source, /if \(isUpdateRegistryLoading\) \{/);
});

test("diagnostics command stats count the visible recent command window", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/settings-control-center.tsx"), "utf8");

  assert.match(source, /snapshot\.diagnostics\.transport/);
  assert.match(source, /<TransportDiagnosticsPanel summary=\{transportSummary\}/);
  assert.match(source, /const latestCommands = commandHistory\.slice\(0, 6\);/);
  assert.match(source, /ok: latestCommands\.filter\(\(command\) => command\.status === "ok"\)\.length/);
  assert.match(source, /failed: latestCommands\.filter\(\(command\) => command\.status !== "ok"\)\.length/);
});

test("settings capability matrix uses diagnostics presenters without direct OpenClaw calls", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/settings-control-center.tsx"), "utf8");

  assert.match(source, /buildOpenClawCapabilityRows\(snapshot\.diagnostics\)/);
  assert.match(source, /summarizeOpenClawCapabilityRows\(snapshot\.diagnostics, capabilityRows\)/);
  assert.match(source, /<CapabilityMatrixPanel[\s\S]*rows=\{capabilityRows\}[\s\S]*summary=\{capabilitySummary\}/);
  assert.doesNotMatch(source, /from "@\/lib\/openclaw\/client/);
  assert.doesNotMatch(source, /openclaw gateway/);
});

test("onboarding provider flow skips discovery when provider models already exist", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding-provider-flow.tsx"), "utf8");

  assert.match(source, /hasVisibleModelsForProvider\(providerId\)/);
  assert.match(source, /result\.connection\.connected &&[\s\S]*autoDiscover &&[\s\S]*!hasVisibleModelsForProvider\(providerId\)/);
  assert.match(source, /shouldDiscover \? "discovering" : "idle"/);
});

test("onboarding provider flow applies discovery snapshots to the setup shell", () => {
  const providerFlowSource = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding-provider-flow.tsx"), "utf8");
  const stagesSource = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding.stages.tsx"), "utf8");
  const onboardingSource = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding.tsx"), "utf8");
  const shellSource = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");

  assert.match(providerFlowSource, /onSnapshotChange\?: \(snapshot: MissionControlSnapshot\) => void/);
  assert.match(providerFlowSource, /function applySnapshotResult\(result: AddModelsProviderActionResult\)/);
  assert.match(providerFlowSource, /if \(result\.snapshot\) \{[\s\S]*onSnapshotChange\?\.\(result\.snapshot\);[\s\S]*\}/);
  assert.match(stagesSource, /onSnapshotChange=\{onSnapshotChange\}/);
  assert.match(onboardingSource, /onSnapshotChange=\{onSnapshotChange\}/);
  assert.match(shellSource, /onSnapshotChange=\{setSnapshot\}/);
});

test("model setup exposes explicit providers and the custom provider creation flow", () => {
  const setupSource = readFileSync(
    path.join(rootDir, "components/mission-control/openclaw-onboarding-provider-flow.tsx"),
    "utf8"
  );
  const librarySource = readFileSync(
    path.join(rootDir, "components/operations/models/connect-provider-dialog.tsx"),
    "utf8"
  );

  assert.match(setupSource, /buildExplicitModelProviderDescriptor\(providerId\)/);
  assert.match(setupSource, /providerDescriptors\.filter\(provider => provider.id !== "ollama"\)\.map\(provider => <option key=\{provider.id\}/);
  assert.match(setupSource, /<label[\s\S]*<span>AI provider<\/span>[\s\S]*<select/);
  assert.match(setupSource, /onOpenAddModels\("custom"\)/);
  assert.match(librarySource, /useState\(initialProviderId === "custom"\)/);
});

test("setup wizard rehydrates the verified default model when reopened", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");

  assert.match(source, /options: \{ force\?: boolean \} = \{\}/);
  assert.match(source, /options\.force \|\|[\s\S]*!normalizedCurrentModelId \|\|[\s\S]*normalizedCurrentModelId === previousHydratedModelId/);
  assert.match(source, /if \(resolvedStage === "models"\) \{[\s\S]*hydrateOnboardingModelSelection\(snapshot, \{ force: true \}\);[\s\S]*\}/);
  assert.match(source, /if \(event\.ok && payload\.intent === "set-default"\) \{[\s\S]*hydrateOnboardingModelSelection\(event\.snapshot, \{ force: true \}\);[\s\S]*\}/);
});

test("onboarding runtime step only shows checking while setup is running", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding.stages.tsx"), "utf8");

  assert.match(source, /const isChecking = step\.state === "current" && run\.runState === "running";/);
  assert.match(source, /isRuntimeStep[\s\S]*\? "Needs verification"/);
  assert.doesNotMatch(source, /run\.runState === "running" \|\| isRuntimeStep/);
});

test("onboarding launchpad does not block canvas entry on runtime smoke alone", () => {
  const onboardingSource = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding.tsx"), "utf8");
  const stagesSource = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding.stages.tsx"), "utf8");

  assert.match(
    onboardingSource,
    /const canEnterAgentOS = hasWorkspaceSetup && onboardingSystemReady && modelSetupConfirmed;/
  );
  assert.match(onboardingSource, /disabled=\{!canEnterAgentOS\}/);
  assert.doesNotMatch(onboardingSource, /disabled=\{!operationalReady\}/);
  assert.match(stagesSource, /A real OpenClaw agent turn could not be verified/);
});

test("onboarding refreshes full model snapshot before entering model setup", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");

  assert.match(source, /const refreshOnboardingModelSnapshot = useCallback/);
  assert.match(source, /const continueToModelSetup = async \(\) => \{/);
  assert.match(source, /await refreshOnboardingModelSnapshot\(snapshot\);/);
  assert.match(source, /onContinueToModels=\{continueToModelSetup\}/);
  assert.doesNotMatch(source, /onContinueToModels=\{\(\) => setOnboardingStage\("models"\)\}/);
});

test("connected ChatGPT onboarding keeps the live model picker visible", () => {
  const stagesSource = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding.stages.tsx"), "utf8");
  const flowSource = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding-provider-flow.tsx"), "utf8");

  assert.match(stagesSource, /const showModelSelection = isReady \|\| needsModelSelection;/);
  assert.match(stagesSource, /showModelSelection \? \([\s\S]*compactSelection/);
  assert.match(flowSource, /sharedCatalogModels\.filter\(\(model\) =>[\s\S]*modelMatchesProvider\(/);
  assert.match(flowSource, /filter\(\(model\) => isSelectableModel\(model\)\)/);
  assert.match(flowSource, /activeProviderId === "openai" && !showLoadingHero && !compactSelection/);
  assert.doesNotMatch(flowSource, /OpenClaw&apos;s current default is preferred/);
});

test("model onboarding verifies delayed default model writes before surfacing Gateway timeout", () => {
  const source = readFileSync(path.join(rootDir, "app/api/onboarding/models/route.ts"), "utf8");
  const timeoutCheckIndex = source.indexOf("Gateway response timed out. Checking whether OpenClaw applied the default model");
  const failIndex = source.indexOf('await fail("configuring-default", gatewayError');

  assert.notEqual(timeoutCheckIndex, -1);
  assert.notEqual(failIndex, -1);
  assert.equal(timeoutCheckIndex < failIndex, true);
  assert.match(source, /waitForDefaultModelAfterGatewaySettle/);
  assert.match(source, /Default model verified after a delayed OpenClaw Gateway response/);
  assert.match(source, /isLikelyDelayedGatewaySettleError/);
});

test("full uninstall reset reopens onboarding at system setup", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");
  const dialog = readFileSync(path.join(rootDir, "components/mission-control/reset-dialog.tsx"), "utf8");

  assert.match(source, /const \[requiresFreshInstallSystemSetup, setRequiresFreshInstallSystemSetup\] = useState\(false\);/);
  assert.match(source, /const effectiveOnboardingStage = resolveEffectiveWizardStage/);
  assert.match(source, /setRequiresFreshInstallSystemSetup\(true\);[\s\S]*setOnboardingStage\("system"\);/);
  assert.match(source, /stage=\{effectiveOnboardingStage\}/);
  assert.match(source, /systemSetupRequired=\{requiresFreshInstallSystemSetup\}/);

  assert.match(source, /setResetOnboardingReady\(event\.onboardingReady === true\);/);
  assert.match(dialog, /if \(!open \|\| target !== "full-uninstall" \|\| !onboardingReady \|\| recovery\) return;/);
  assert.match(dialog, /const enterSetup = useEffectEvent\(onBackToSetup\);/);
  const resetRun = source.slice(source.indexOf("const runReset = async"), source.indexOf("const handleResetBackToSetup"));
  assert.doesNotMatch(resetRun, /setRequiresFreshInstallSystemSetup\(true\)/);
});

test("system setup starts Gateway before requesting a full readiness snapshot", () => {
  const source = readFileSync(path.join(rootDir, "app/api/onboarding/route.ts"), "utf8");
  const statusIndex = source.indexOf("let gatewayStatus = await readGatewayStatus(openClawBin);");
  const startIndex = source.indexOf("let gatewayStartResult = await startGatewayForOnboarding", statusIndex);
  const snapshotIndex = source.indexOf("snapshot = await loadSnapshot(true);", statusIndex);

  assert.equal(statusIndex >= 0 && startIndex > statusIndex, true);
  assert.equal(snapshotIndex === -1 || snapshotIndex > startIndex, true);
  assert.match(source, /async function startGatewayForOnboarding[\s\S]*?getOpenClawLifecycleService\(\)\.start\(\)/);
  assert.match(source, /const gatewayStatusTimeoutMs = 3_000;/);
});

test("system setup verifies the installed CLI before advancing to Gateway setup", () => {
  const source = readFileSync(path.join(rootDir, "app/api/onboarding/route.ts"), "utf8");
  const installFunctionStart = source.indexOf("async function installOpenClawCli(");
  const installFunctionEnd = source.indexOf("async function startRegisteredWindowsGateway", installFunctionStart);
  const installBody = source.slice(installFunctionStart, installFunctionEnd);

  assert.match(installBody, /Finalizing the OpenClaw CLI installation/);
  assert.match(installBody, /await waitForInstalledOpenClawBin\(\)/);
  assert.match(installBody, /parseOpenClawVersion\(installed.stdout \|\| installed.stderr\) !== version/);
  assert.match(source, /const cliPostInstallResolveTimeoutMs = 30_000;/);
  assert.match(source, /await repairOpenClawWindowsNpmShims\(\)\.catch\(\(\) => null\);/);
  assert.match(source, /await delay\(cliPostInstallResolveIntervalMs\);/);
});

test("device bootstrap never selects the latest request or rotates credentials on an approval failure", () => {
  const source = readFileSync(path.join(rootDir, "app/api/onboarding/route.ts"), "utf8");
  assert.doesNotMatch(source, /resolveLatestPendingDeviceRequestId|approveLatest|onFallbackToToken/);
  assert.match(source, /isLocalOpenClawService\(resolveGatewayRuntimeIdentity\(\)\) \? \{/);
});

test("Workspace Manager provisioning includes browser in its native tool allowlist", () => {
  const source = readFileSync(path.join(rootDir, "lib/openclaw/domains/agent-provisioning.ts"), "utf8");
  assert.match(source, /tools: manager\s*\? \{\s*allow: \[[^\]]*"browser"/);
});

test("system setup restarts a stopped Gateway service before readiness polling", () => {
  const source = readFileSync(path.join(rootDir, "app/api/onboarding/route.ts"), "utf8");
  const postStartIndex = source.indexOf("const postStartGatewayStatus = await readGatewayStatus(openClawBin)");
  const stoppedCheckIndex = source.indexOf("isGatewayServiceStopped(gatewayStatus)", postStartIndex);
  const restartIndex = source.indexOf("restartGatewayForOnboarding", stoppedCheckIndex);
  const waitIndex = source.indexOf("snapshot = await waitForReadySnapshotWithGatewayAuthDetection", restartIndex);

  assert.equal(postStartIndex >= 0 && stoppedCheckIndex > postStartIndex, true);
  assert.equal(restartIndex > stoppedCheckIndex, true);
  assert.equal(waitIndex > restartIndex, true);
  assert.match(source, /Gateway service is registered but stopped\. Restarting it before readiness verification/);
  assert.match(source, /Gateway service is registered, but the process stayed stopped after restart/);
});

test("readiness polling does not load full snapshots before Gateway is reachable", () => {
  const source = readFileSync(path.join(rootDir, "app/api/onboarding/route.ts"), "utf8");
  const functionStart = source.indexOf("async function waitForReadySnapshot(");
  const functionEnd = source.indexOf("async function waitForReadySnapshotWithGatewayAuthDetection", functionStart);
  const body = source.slice(functionStart, functionEnd);

  assert.doesNotMatch(body, /const immediateSnapshot = await loadReadinessSnapshot/);
  assert.match(body, /gatewayCanServeReadiness &&/);
  assert.match(body, /if \(localProbe\?\.rpc\?\.ok && latestSnapshot\) \{\s*return latestSnapshot;/);
  assert.match(source, /initialSnapshot: snapshot/);
  assert.match(source, /const readyTimeoutMs = 180_000;/);
  assert.match(source, /const postAuthRepairReadyTimeoutMs = 180_000;/);
  assert.doesNotMatch(source, /exceeded 60 seconds/);
});

test("Windows setup uses the canonical lifecycle service instead of a task-specific Gateway owner", () => {
  const source = readFileSync(path.join(rootDir, "app/api/onboarding/route.ts"), "utf8");
  const lifecycleStart = source.indexOf("getOpenClawLifecycleService().start()", source.indexOf("async function startGatewayForOnboarding"));

  assert.equal(lifecycleStart >= 0, true);
  assert.doesNotMatch(source, /startRegisteredWindowsGateway/);
});

test("system setup action shows a loader until lightweight status resolves", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding.tsx"), "utf8");

  assert.match(source, /const isPrimaryActionResolving =/);
  assert.match(source, /cliInstalled == null \|\| \(systemHasCli && gatewayReachable == null && gatewayRegistered == null\)/);
  assert.match(source, /"Checking\.\.\."/);
});

test("system setup shows Piko while runtime verification is running", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/openclaw-onboarding.tsx"), "utf8");

  assert.match(source, /import \{ PikoLoader \} from "@\/components\/ui\/piko-loader"/);
  assert.match(source, /const isRuntimeVerification = activeStep\?\.id === "runtime"/);
  assert.match(source, /<PikoLoader\s+open=\{isSetupRunning && !reduced\}\s+inline/);
  assert.match(source, /title=\{isRuntimeVerification \? "Verifying OpenClaw runtime" : "Setting up OpenClaw"\}/);
  assert.match(source, /<div className="mx-auto max-w-lg">/);
  assert.doesNotMatch(source, />System Setup<\/h2>/);
  assert.doesNotMatch(source, />Step 1 of 3</);
  assert.match(source, /overflow-y-auto overflow-x-hidden overscroll-contain/);
  assert.match(source, /<summary[^>]*>\s*Setup details/);
  assert.match(source, /border-slate-200 bg-white shadow-\[0_8px_20px_rgba\(15,23,42,0\.05\)\]/);
  assert.match(source, /border-slate-700\/80 bg-slate-950 shadow-\[0_10px_24px_rgba\(0,0,0,0\.2\)\]/);
  assert.match(source, /workforce-setup-card/);
  assert.match(source, /h-dvh w-full min-h-0 max-h-dvh max-w-none flex-col overflow-hidden rounded-none border-0/);
});

test("context file list keeps mobile scrolling single-layered and desktop totals visible", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/context-engine-dialog.tsx"), "utf8");

  assert.match(source, /flex min-h-0 flex-col overflow-hidden rounded-\[10px\].*xl:h-full/);
  assert.match(source, /min-h-0 sm:max-h-\[360px\] sm:overflow-y-auto xl:flex-1 xl:max-h-none/);
  assert.match(source, /shrink-0 flex items-center justify-between border-t border-\[var\(--ce-border-subtle\)\]/);
  assert.doesNotMatch(source, /ScrollArea/);
  assert.match(source, /grid h-dvh max-h-dvh w-screen max-w-none grid-rows/);
  assert.doesNotMatch(source, /lg:w-\[min\(90vw,1060px\)\]/);
  assert.match(source, /lg:h-full lg:overflow-hidden lg:p-0/);
  assert.match(source, /lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain/);
  assert.doesNotMatch(source, /lg:h-full lg:min-h-\[465px\] lg:overflow-visible/);
  assert.match(source, /flex snap-x snap-mandatory gap-2 overflow-x-auto/);
  assert.match(source, /w-\[112px\] shrink-0 snap-start/);
});

test("context engine shows Piko during real loading and saving work", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/context-engine-dialog.tsx"), "utf8");

  assert.match(source, /import \{ PikoLoader \} from "@\/components\/ui\/piko-loader"/);
  assert.match(source, /const isContextEngineBusy = open && \(isSavingContext \|\| isSavingFile \|\| isLoadingSnapshot \|\| isLoadingFile\)/);
  assert.match(source, /: isLoadingFile\s+\? "Loading context file"\s+: "Loading Context Engine"/);
  assert.match(source, /open=\{isContextEngineBusy\}/);
  assert.match(source, /Loading this agent's context configuration and runtime capability state\./);
});

test("context engine skills and tools uses real capability state and shared editing", () => {
  const dialogSource = readFileSync(path.join(rootDir, "components/mission-control/context-engine-dialog.tsx"), "utf8");
  const shellSource = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");

  assert.match(dialogSource, /<SkillsToolsPanel snapshot=\{snapshot\} onConfigureCapabilities=\{onConfigureCapabilities\} \/>/);
  assert.match(dialogSource, /snapshot\?\.policy\.effectiveSkills\.length/);
  assert.match(dialogSource, /snapshot\?\.policy\.observedTools\.length/);
  assert.match(dialogSource, /onConfigureCapabilities\?\.\(snapshot\.agent\.id, "skills"\)/);
  assert.match(dialogSource, /onConfigureCapabilities\?\.\(snapshot\.agent\.id, "tools"\)/);
  assert.match(dialogSource, /formatCapabilityImpact\(skillsBudget\)/);
  assert.match(dialogSource, /capabilitiesRevision = 0/);
  assert.match(dialogSource, /void refreshSnapshot\(\)/);
  assert.match(shellSource, /<ContextEngineDialog[\s\S]*onConfigureCapabilities=\{handleConfigureAgentCapabilities\}/);
  assert.match(shellSource, /onSaved=\{\(\) => setCapabilitiesRevision\(\(current\) => current \+ 1\)\}/);
});

test("context engine overview is an actionable health dashboard backed by live context state", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/context-engine-dialog.tsx"), "utf8");

  assert.match(source, /<ContextOverviewDashboard/);
  assert.match(source, /hideHeadingOnMobile/);
  assert.match(source, /hasContextChanges=\{hasContextChanges\}/);
  assert.match(source, /onNavigate=\{setActiveTab\}/);
  assert.match(source, /problemFiles = files\.filter/);
  assert.match(source, /hasBudgetPressure/);
  assert.match(source, /snapshot\?\.runtimeReport\.status !== "exact"/);
  assert.match(source, /label: "Save context"/);
  assert.match(source, /label: "Review project context"/);
  assert.match(source, /label: "Review effective context"/);
  assert.match(source, /largestBudgetItems/);
  assert.match(source, /projectContextTokens = sumKnownTokens/);
  assert.match(source, /resolveOverviewBudget\(snapshot, projectContextTokens\)/);
  assert.match(source, /Project Context total from enabled files/);
  assert.match(source, /overviewBudget\.usedPercent !== null/);
  assert.match(source, /mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3/);
  assert.match(source, /Context delivery/);
  assert.match(source, /Runtime confidence/);
  assert.match(source, /grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-\[minmax\(0,1fr\)_minmax\(0,1fr\)_minmax\(280px,0\.9fr\)\]/);
  assert.match(source, /<span className="sm:hidden">Context: \{health\.label\}<\/span>/);
});

test("effective context is an actionable runtime truth view", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/context-engine-dialog.tsx"), "utf8");

  assert.match(source, /<EffectiveContextPanel snapshot=\{snapshot\} onNavigate=\{onNavigate\} \/>/);
  assert.match(source, /Exact runtime context/);
  assert.match(source, /Estimated context/);
  assert.match(source, /Context stack/);
  assert.match(source, /Not included or unavailable/);
  assert.match(source, /resolveEffectiveContextAction/);
  assert.match(source, /Open project context/);
  assert.match(source, /Review memory & history/);
  assert.match(source, /Review capabilities/);
  assert.match(source, /grid grid-cols-2 gap-2 rounded-\[9px\]/);
  assert.match(source, /grid grid-cols-2 gap-2 xl:grid-cols-3/);
  assert.match(source, /resolveEffectiveContextVisual/);
  assert.match(source, /group relative min-w-0 overflow-hidden rounded-\[10px\].*bg-\[var\(--ce-card\)\]/);
  assert.match(source, /--ce-panel": "#faf9f7"/);
  assert.match(source, /--ce-card": "#fffdfa"/);
  assert.match(source, /mobileLabel: "Project files"/);
  assert.match(source, /hidden h-8 w-8 shrink-0 items-center justify-center.*sm:flex/);
  assert.match(source, /const \[itemsExpanded, setItemsExpanded\] = useState\(false\)/);
  assert.match(source, /itemsExpanded \? section\.items : section\.items\.slice\(0, 2\)/);
  assert.match(source, /aria-expanded=\{itemsExpanded\}/);
  assert.match(source, /Show fewer context items/);
});

test("context engine memory uses real file reading and editing flows", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/context-engine-dialog.tsx"), "utf8");

  assert.match(source, /<MemoryHistoryPanel/);
  assert.match(source, /onOpenMemoryFile=\{\(file, mode\)/);
  assert.match(source, /setActiveTab\("project"\)/);
  assert.match(source, /onOpenFile\(file, "preview"\)/);
  assert.match(source, /onOpenFile\(file, "edit"\)/);
  assert.match(source, /Session transcript editing is not exposed by the current OpenClaw context API\./);
});

test("model dialogs use mobile fullscreen layouts with reachable actions", () => {
  const pickerSource = readFileSync(path.join(rootDir, "components/mission-control/agent-model-picker-dialog.tsx"), "utf8");
  const librarySource = readFileSync(path.join(rootDir, "components/operations/models/connect-provider-dialog.tsx"), "utf8");

  assert.match(pickerSource, /h-dvh max-h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-0/);
  assert.match(pickerSource, /hidden min-h-0 overflow-y-auto rounded-\[18px\] border p-2\.5 lg:block/);
  assert.match(pickerSource, /<span className="ml-1\.5 text-\[0\.72rem\] lg:hidden">Catalog<\/span>/);
  assert.match(pickerSource, /const \[mobileFiltersOpen, setMobileFiltersOpen\] = useState\(false\)/);
  assert.match(pickerSource, /Filters\{activeFilterCount > 0/);
  assert.match(pickerSource, /radial-gradient\(circle_at_10%_0%,rgba\(124,58,237,0\.20\)/);
  assert.match(pickerSource, /bg-\[linear-gradient\(135deg,#8b5cf6,#6d28d9\)\]/);
  assert.match(pickerSource, /<PikoLoader[\s\S]*open=\{saving \|\| Boolean\(removingModelId\) \|\| deleteImpactLoading \|\| \(open && catalogLoading\)\}/);
  assert.match(librarySource, /<MissionControlDialogShell/);
});

test("agent capability and connection dialogs use mobile fullscreen layouts", () => {
  const capabilityDialogSource = readFileSync(
    path.join(rootDir, "components/mission-control/agent-capability-editor-dialog.tsx"),
    "utf8"
  );
  const capabilityColumnSource = readFileSync(
    path.join(rootDir, "components/mission-control/agent-capability-editor-column.tsx"),
    "utf8"
  );
  const channelsDialogSource = readFileSync(
    path.join(rootDir, "components/mission-control/workspace-accounts-dialog.tsx"),
    "utf8"
  );
  const agentConnectionsSource = readFileSync(
    path.join(rootDir, "components/mission-control/agent-connections-dialog.tsx"),
    "utf8"
  );
  const dialogShellSource = readFileSync(
    path.join(rootDir, "components/mission-control/mission-control-dialog-shell.tsx"),
    "utf8"
  );
  const accountsSource = readFileSync(
    path.join(rootDir, "components/operations/accounts/accounts-page-content.tsx"),
    "utf8"
  );

  assert.match(capabilityDialogSource, /h-dvh max-h-dvh w-screen max-w-none flex-col overflow-hidden rounded-none border-0/);
  assert.match(capabilityDialogSource, /safe-area-inset-bottom/);
  assert.match(capabilityDialogSource, /!flex-row border-t border-\[var\(--cap-border-subtle\)\]/);
  assert.match(capabilityDialogSource, /h-10 flex-1 rounded-\[8px\]/);
  assert.match(capabilityDialogSource, /const capabilityThemeStyles: Record<"dark" \| "light", CapabilityThemeStyle>/);
  assert.match(capabilityDialogSource, /bg-\[image:var\(--cap-surface\)\]/);
  assert.match(capabilityDialogSource, /border-violet-200\/35 bg-\[linear-gradient/);
  assert.match(capabilityDialogSource, /import \{ PikoLoader \} from "@\/components\/ui\/piko-loader"/);
  assert.match(capabilityDialogSource, /open=\{open && saving\}/);
  assert.match(capabilityDialogSource, /title=\{isSkillsEditor \? "Saving skills" : "Saving tools"\}/);
  assert.match(capabilityDialogSource, /setDraftSkills\(\(current\) => normalizeCapabilityValues\(\[value, \.\.\.current\]\)\)/);
  assert.match(capabilityDialogSource, /setDraftTools\(\(current\) => normalizeCapabilityValues\(\[value, \.\.\.current\]\)\)/);
  assert.match(capabilityColumnSource, /const \[showAllSelected, setShowAllSelected\] = useState\(false\)/);
  assert.match(capabilityColumnSource, /<div className="space-y-3">/);
  assert.doesNotMatch(capabilityColumnSource, /max-h-\[min\(38dvh,360px\)\]/);
  assert.match(capabilityColumnSource, /bg-\[var\(--cap-accent-soft\)\]/);
  assert.match(dialogShellSource, /h-dvh max-h-dvh w-screen max-w-none/);
  assert.match(dialogShellSource, /safe-area-inset-top/);
  assert.match(agentConnectionsSource, /<AgentChannelsSection/);
  assert.doesNotMatch(agentConnectionsSource, /<ChannelCenterAddAccountDialog/);
  assert.match(agentConnectionsSource, /workspacePath/);
  assert.match(agentConnectionsSource, /Open Channel Center/);
  assert.match(channelsDialogSource, /OpenClaw binding diagnostics/);
  assert.match(channelsDialogSource, /Apply OpenClaw binding repair/);
  assert.match(channelsDialogSource, /overflow-hidden rounded-none border-0/);
  assert.match(accountsSource, /const connectAccountThemeStyles: Record<"dark" \| "light", ConnectAccountThemeStyle>/);
  assert.match(accountsSource, /bg-\[image:var\(--ca-surface\)\]/);
  assert.match(accountsSource, /h-dvh max-h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-0/);
  assert.match(accountsSource, /min-h-0 flex-1 overflow-y-auto px-4 py-4/);
  assert.match(accountsSource, /!flex-row border-t border-\[var\(--ca-border-subtle\)\]/);
  assert.match(accountsSource, /const \[securityTipOpen, setSecurityTipOpen\] = useState\(false\)/);
  assert.match(accountsSource, /aria-label="Account login security information"/);
  assert.match(accountsSource, /AgentOS does not store raw passwords\. Complete login manually/);
});

test("the Models catalog keeps batch actions and errors visible", () => {
  const catalog = readFileSync(path.join(rootDir, "components/operations/models/model-catalog-panel.tsx"), "utf8");
  assert.match(catalog, /sticky bottom-0 z-10/);
  assert.match(catalog, /Add selected/);
  assert.match(catalog, /role="alert"/);
});

test("Models keeps credential and custom provider removal in one confirmation surface", () => {
  const dialog = readFileSync(path.join(rootDir, "components/operations/models/connect-provider-dialog.tsx"), "utf8");
  const api = readFileSync(path.join(rootDir, "app/api/models/management/route.ts"), "utf8");
  assert.equal(dialog.match(/<MissionControlDialogShell\b/g)?.length, 1);
  assert.match(dialog, /action: "inspect-custom-provider-removal"/);
  assert.match(dialog, /action: "remove-custom-provider", confirmed: true/);
  assert.match(api, /z\.literal\("remove-custom-provider"\)[^\n]*confirmed: z\.literal\(true\)/);
  assert.match(api, /await requireCustomConnection\(input\.provider\)/);
});

test("ChatGPT provider connection stays in-app and clears legacy terminal handoff state", () => {
  const dialogSource = readFileSync(
    path.join(rootDir, "components/operations/models/connect-provider-dialog.tsx"),
    "utf8"
  );
  const setupSource = readFileSync(
    path.join(rootDir, "components/mission-control/openclaw-onboarding-provider-flow.tsx"),
    "utf8"
  );
  const stageSource = readFileSync(
    path.join(rootDir, "components/mission-control/openclaw-onboarding.stages.tsx"),
    "utf8"
  );
  const onboardingSource = readFileSync(
    path.join(rootDir, "components/mission-control/openclaw-onboarding.tsx"),
    "utf8"
  );
  const shellSource = readFileSync(
    path.join(rootDir, "components/mission-control/mission-control-shell.tsx"),
    "utf8"
  );
  const routeSource = readFileSync(path.join(rootDir, "app/api/models/providers/route.ts"), "utf8");

  assert.match(dialogSource, /action: "start-auth"/);
  assert.match(dialogSource, /Open provider sign-in/);
  assert.match(setupSource, /<PikoLoader/);
  assert.match(setupSource, /manualCommand: null,[\s\S]*Opening ChatGPT authorization/);
  assert.match(setupSource, /agentId\?: string \| null/);
  assert.match(setupSource, /getConnectionStatus\(\{ agentId \}\)/);
  assert.match(setupSource, /force: options\?\.force,\s*agentId/);
  assert.match(setupSource, /discoverModels\(\{ agentId \}\)/);
  assert.match(stageSource, /agentId=\{selectedAgentId\}/);
  assert.match(onboardingSource, /selectedAgentId\?: string \| null/);
  assert.match(shellSource, /selectedAgentId=\{resolveChatGptAuthAgentId\(selectedAgent\?\.id\)\}/);
  assert.match(routeSource, /connectOpenClawChatGptProvider/);
  assert.match(routeSource, /manualCommand: null/);
  assert.doesNotMatch(routeSource, /manualCommand:\s*authHandoff\.command/);
});

test("phase three model surfaces separate setup, assignment, and session scope", () => {
  const pickerSource = readFileSync(
    path.join(rootDir, "components/mission-control/agent-model-picker-dialog.tsx"),
    "utf8"
  );
  const catalogSource = readFileSync(
    path.join(rootDir, "components/operations/models/model-catalog-panel.tsx"),
    "utf8"
  );
  const inspectorSource = readFileSync(
    path.join(rootDir, "components/mission-control/inspector-panel.tsx"),
    "utf8"
  );
  const routeSource = readFileSync(path.join(rootDir, "app/api/sessions/model/route.ts"), "utf8");

  assert.match(pickerSource, /Global default/);
  assert.match(pickerSource, /Agent model/);
  assert.match(pickerSource, /Session overrides/);
  assert.match(pickerSource, /pendingSetupModelIdRef/);
  assert.match(pickerSource, /Show setup needed/);
  assert.doesNotMatch(pickerSource, /Model Settings/);
  assert.doesNotMatch(pickerSource, /Sort: Recent/);
  assert.match(catalogSource, /onAdd: \(provider: string, ids: string\[\]\)/);
  assert.match(inspectorSource, /Use agent model/);
  assert.match(routeSource, /action: z\.literal\("inherit"\)/);
});

test("global Models surface stays separate from session overrides", () => {
  const hookSource = readFileSync(path.join(rootDir, "hooks/use-model-catalog.ts"), "utf8");
  const dialogSource = readFileSync(
    path.join(rootDir, "components/operations/models/connect-provider-dialog.tsx"),
    "utf8"
  );
  const modelsSource = readFileSync(
    path.join(rootDir, "components/operations/models/models-page-content.tsx"),
    "utf8"
  );
  const routeSource = readFileSync(path.join(rootDir, "app/api/sessions/model/route.ts"), "utf8");
  const serviceSource = readFileSync(
    path.join(rootDir, "lib/openclaw/application/session-model-service.ts"),
    "utf8"
  );

  assert.match(hookSource, /MODEL_CATALOG_RECONCILE_INTERVAL_MS = 60_000/);
  assert.match(dialogSource, /<MissionControlDialogShell/);
  assert.match(hookSource, /view = "default"/);
  assert.match(modelsSource, /action: "set-default"/);
  assert.match(modelsSource, /action: "set-fallbacks"/);
  assert.match(modelsSource, /Model access policy/);
  assert.doesNotMatch(modelsSource, /Session Model Overrides/);
  assert.doesNotMatch(modelsSource, /Reset all/);
  assert.match(routeSource, /action: z\.literal\("inherit-many"\)/);
  assert.match(serviceSource, /buildSessionModelOverrides\(currentSnapshot\)/);
  assert.match(serviceSource, /for \(const target of targets\)/);
});

function resolveLocalOpenClawImport(filePath: string, specifier: string) {
  if (specifier.startsWith("@/")) {
    return `${specifier.slice(2)}.ts`;
  }

  if (!specifier.startsWith(".")) {
    return null;
  }

  return `${toProjectPath(path.resolve(path.dirname(filePath), specifier))}.ts`;
}

function findCycles(graph: Map<string, string[]>) {
  const cycles: string[][] = [];
  const seen = new Set<string>();
  const active = new Set<string>();
  const stack: string[] = [];

  function visit(node: string) {
    seen.add(node);
    active.add(node);
    stack.push(node);

    for (const next of graph.get(node) ?? []) {
      if (!seen.has(next)) {
        visit(next);
        continue;
      }

      if (active.has(next)) {
        cycles.push([...stack.slice(stack.indexOf(next)), next]);
      }
    }

    stack.pop();
    active.delete(node);
  }

  for (const node of graph.keys()) {
    if (!seen.has(node)) {
      visit(node);
    }
  }

  return cycles.map((cycle) => cycle.join(" -> ")).sort();
}

test("Telegram reconciliation leaves historical session delivery and origin to OpenClaw", () => {
  const source = readFileSync(path.join(rootDir, "lib/openclaw/application/channel-service.ts"), "utf8");
  assert.equal(/sessions\.json|reconcileManagedTelegramSessionStores|\.lastAccountId\s*=/.test(source), false);
  assert.match(source, /telegramPatch\.defaultAccount/);
});

test("application services cannot copy pairing credentials or rewrite tool configuration files", () => {
  for (const name of ["settings-service", "tool-settings-service"]) {
    const source = readFileSync(path.join(rootDir, "lib/openclaw/application", name + ".ts"), "utf8");
    assert.equal(/paired\.json|device-auth\.json|resolveLocalGatewayConfigPath/.test(source), false, name);
    if (name === "tool-settings-service") assert.doesNotMatch(source, /node:fs/);
  }
});

test("runtime smoke tests do not reorder provider credentials", () => {
  for (const name of ["runtime-service", "model-auth-service"]) {
    const source = readFileSync(path.join(rootDir, "lib/openclaw/application", name + ".ts"), "utf8");
    assert.equal(/ensureOpenAiAuthOrderForAgent|setModelAuthOrder|models\.authOrderSet/.test(source), false, name);
  }
});

test("OpenClaw store paths and filesystem mutations stay separated outside reviewed lifecycle paths", () => {
  const exceptions = new Set([
    "lib/openclaw/client/official-gateway-host.ts",
    "lib/openclaw/migration-engine/snapshot.ts",
    "lib/openclaw/reset.ts",
    "lib/openclaw/update-rollback.ts"
  ]);
  const offenders = readProjectSourceFiles(["app/api", "lib"]).filter(file => {
    const source = readFileSync(file, "utf8");
    const store = /["'`/](?:paired|device-auth|sessions|openclaw|auth-profiles)\.json["'`]|resolve(?:LocalGatewayConfigPath|OpenClawConfigPath)\s*\(/;
    const write = /\b(?:writeFile|rename|appendFile|unlink|rm|writeTextFileEnsured|writeJsonFile)(?:Sync)?\s*\(/;
    return store.test(source) && write.test(source) && !exceptions.has(toProjectPath(file));
  });
  assert.deepEqual(offenders.map(toProjectPath), []);
});
