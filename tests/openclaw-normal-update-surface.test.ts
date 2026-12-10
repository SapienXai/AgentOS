import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { resolveUpdateDialogTitle, resolveUpdateDialogDescription } from "@/components/mission-control/mission-control-shell.utils";

function read(relativePath: string) {
  return readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

test("the compact Updates card keeps native admission, recovery and event tracking", () => {
  const source = read("components/operations/updates/updates-page-content.tsx");
  const panel = read("components/operations/updates/openclaw-update-progress-panel.tsx");

  assert.match(source, /\/api\/openclaw\/native-doctor/);
  assert.equal((source.match(/action:\s*"update\.run"/g) ?? []).length, 1);
  assert.match(source, /matchesUpdateAttempt/);
  assert.match(source, /isUpdateTargetRunning/);
  assert.match(source, /requiresInformedConfirmation/);
  assert.match(source, /persistAttempt\(next\)/);
  assert.match(source, /useOpenClawUpdateProgress/);
  assert.match(source, /fetch\("\/api\/openclaw\/dashboard"/);
  assert.match(source, /<details ref=\{options\}/);
  assert.match(source, /appOptions && <div className="mt-2"><AgentOsUpdateCard/);
  assert.doesNotMatch(source, /Native update authority|CommunityDisclosure|\/api\/update/);
  assert.match(panel, /aria-current=\{index === stage \? "step"/);
  assert.match(read("app/api/openclaw/update-progress/route.ts"), /frame.event === "update.run.changed"/);
  assert.match(read("hooks/use-openclaw-update-progress.ts"), /new EventSource/);
});

test("native update.run consumes a server-issued confirmation challenge after fresh policy checks", () => {
  const source = read("app/api/openclaw/native-doctor/route.ts");

  assert.match(source, /issueNativeUpdateConfirmation\(confirmation, permission\.actor\.actorId\)/);
  assert.match(source, /consumeNativeUpdateConfirmation\(input\.confirmation, permission\.actor\.actorId, currentConfirmation\)/);
  assert.match(source, /confirmation: confirmationSchema\.extend\(\{ challengeId: z\.string\(\)\.uuid\(\) \}\)/);
});

test("advanced update failures link operators to native OpenClaw diagnostics", () => {
  const source = read("components/mission-control/mission-control-shell.dialogs.tsx");

  assert.match(source, /updateRunState === "error"/);
  assert.match(source, /fetch\("\/api\/openclaw\/dashboard"/);
  assert.match(source, /OpenClaw owns the native updater and its failure details/);
  assert.match(source, /Open OpenClaw Control UI/);
});

test("normal native update endpoint enforces the shared server policy and target confirmation", () => {
  const route = read("app/api/openclaw/native-doctor/route.ts");
  const policyDomain = read("lib/openclaw/domains/normal-update-policy.ts");
  const policyService = read("lib/openclaw/application/normal-update-policy-service.ts");

  assert.match(route, /getNormalOpenClawUpdatePolicy/);
  assert.match(route, /guardNormalOpenClawUpdate/);
  assert.match(route, /requireOwnerProductPermission\(permission\.actor, "updates\.manage"\)/);
  assert.match(route, /unverifiedAcknowledged: input\.unverifiedAcknowledged === true/);
  assert.match(route, /refreshCheckout:\s*true/);
  assert.match(route, /action:\s*z\.literal\("update\.run"\)/);
  assert.match(route, /availableVersion:\s*z\.string\(\)\.nullable\(\)/);
  assert.match(route, /reconcileAgentOsSessionSecurityDefaults/);
  assert.match(route, /AgentOS made session-security defaults explicit/);
  assert.doesNotMatch(route, /override\s*:/);
  assert.match(policyDomain, /resolveOpenClawUpdateDecision/);
  assert.match(policyDomain, /resolveOpenClawProductUpdateState/);
  assert.doesNotMatch(policyService, /readOpenClawCompatibilityManifestOverride/);
});

test("Settings and Native Doctor link to Updates without duplicate normal update actions", () => {
  const settings = read("components/mission-control/mission-control-shell.settings.tsx");
  const controlCenter = read("components/mission-control/settings-control-center.tsx");
  const doctor = read("components/mission-control/native-doctor-panel.tsx");

  assert.match(settings, /href="\/updates"/);
  assert.doesNotMatch(settings, /onCheckForUpdates\(\)/);
  assert.doesNotMatch(settings, /onOpenUpdateDialog\(recommendedVersion/);
  assert.match(controlCenter, /href="\/updates"/);
  assert.match(controlCenter, /Compatibility Lab/);
  assert.match(doctor, /href="\/updates"/);
  assert.doesNotMatch(doctor, /Run native update/);
});

test("legacy update API remains available for advanced exact-version workflows", () => {
  const source = read("app/api/update/route.ts");

  assert.match(source, /buildOpenClawUpdateArgs/);
  assert.match(source, /rollbackPolicy/);
  assert.match(source, /certificationScorecard/);
});


test("advanced update interruption is reconciled without retrying the mutation", () => {
  const source = read("components/mission-control/mission-control-shell.tsx");
  const flow = source.slice(source.indexOf("const runOpenClawUpdate = async"), source.indexOf("const runOpenClawOnboarding"));
  assert.match(flow, /if \(sawDone\) return/);
  assert.match(flow, /isExpectedRuntimeShutdownError\(error\)/);
  assert.match(flow, /await refreshSnapshot\(\{ force: true, signal: AbortSignal.timeout\(10_000\) \}\)/);
  assert.match(flow, /setUpdateRunState\("unknown"\)/);
  assert.equal((flow.match(/fetch\("\/api\/update"/g) ?? []).length, 1);
  const reconciliation = flow.slice(flow.indexOf("// A dropped stream"));
  assert.doesNotMatch(reconciliation, /setUpdateRunState\("success"\)/);
});

test("advanced update dialog keeps technical output optional and verification actionable", () => {
  const source = read("components/mission-control/mission-control-shell.dialogs.tsx");
  assert.match(source, /<MissionControlDialogShell/);
  assert.match(source, /<details/);
  assert.match(source, /Technical details/);
  assert.match(source, /href="\/updates">Check update status/);
  assert.match(source, /Result not yet confirmed/);
  assert.match(source, /updateCertificationScorecard \? <CertificationScorecardPanel/);
  assert.doesNotMatch(source, /snapshot.diagnostics.version \|\| snapshot.diagnostics.latestVersion/);
});


test("update copy distinguishes interrupted verification from native failure", () => {
  assert.equal(resolveUpdateDialogTitle("unknown"), "Check update result");
  assert.match(resolveUpdateDialogDescription("unknown"), /may still have completed/);
  assert.doesNotMatch(resolveUpdateDialogDescription("unknown"), /failed|successful/);
  assert.equal(resolveUpdateDialogTitle("error"), "Update failed");
  assert.equal(resolveUpdateDialogTitle("success"), "Update complete");
  assert.match(resolveUpdateDialogDescription("running"), /disconnect during restart is expected/);
});
