import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

const rootDir = process.cwd();

test("account menu keeps lock and sign out as separate compact actions", async () => {
  const source = await readFile(path.join(rootDir, "components/mission-control/sidebar.tsx"), "utf8");
  const menu = source.match(/function SidebarUserMenu\([\s\S]*?\n}\n\nfunction UserAvatar/)?.[0] ?? "";

  assert.match(menu, /label="Profile"/);
  assert.match(menu, /label="Team"/);
  assert.match(menu, /label="Settings"/);
  assert.match(menu, /label="Lock AgentOS"/);
  assert.match(menu, /label="Sign out"/);
  assert.doesNotMatch(menu, /Login & Protection|Appearance|Help center|label="Connect"/);
});

test("account menu renders above the sidebar in a viewport-layer portal", async () => {
  const source = await readFile(path.join(rootDir, "components/mission-control/sidebar.tsx"), "utf8");
  const menu = source.match(/function SidebarUserMenu\([\s\S]*?\n}\n\nfunction UserAvatar/)?.[0] ?? "";

  assert.match(menu, /createPortal\([\s\S]*?document\.body/);
  assert.match(menu, /className="fixed z-\[60\][^"]*overflow-y-auto/);
  assert.match(menu, /data-sidebar-portal/);
});

test("profile remains a human identity surface", async () => {
  const source = await readFile(path.join(rootDir, "components/mission-control/user-profile-dialog.tsx"), "utf8");

  assert.match(source, /Manage the human identity/);
  assert.match(source, /Username.*Managed in Settings/);
  assert.doesNotMatch(source, /USER\.md|OperationsSnapshot|Managed Agents|Active Tasks|Live Operations|Textarea/);
});

test("security is a first-class settings section and lock uses a distinct route", async () => {
  const navigation = await readFile(path.join(rootDir, "components/settings/settings-navigation.tsx"), "utf8");
  const settings = await readFile(path.join(rootDir, "components/settings/security-settings.tsx"), "utf8");
  const protectionDialog = await readFile(path.join(rootDir, "components/auth/instance-protection-dialog.tsx"), "utf8");
  const provider = await readFile(path.join(rootDir, "components/auth/instance-protection-provider.tsx"), "utf8");

  assert.match(navigation, /id: "security", label: "Security"/);
  assert.match(settings, /AgentOS account security/);
  assert.match(settings, /remove additional accounts from Team before disabling protection/);
  assert.match(protectionDialog, /remove the additional accounts from Team first/);
  assert.match(provider, /fetch\("\/api\/auth\/lock"/);
  assert.match(provider, /fetch\("\/api\/auth\/logout"/);
});

test("team management exposes a safe AgentOS-only account deletion path", async () => {
  const dialog = await readFile(path.join(rootDir, "components/mission-control/user-management-dialog.tsx"), "utf8");
  const route = await readFile(path.join(rootDir, "app/api/users/route.ts"), "utf8");
  const accountService = await readFile(path.join(rootDir, "lib/agentos/application/agentos-account-service.ts"), "utf8");

  assert.match(dialog, /method: "DELETE"/);
  assert.match(dialog, /Delete AgentOS account\?/);
  assert.match(dialog, /OpenClaw identities, workspaces, agents, and runtime data remain unchanged/);
  assert.match(route, /export async function DELETE/);
  assert.match(route, /users\.delete/);
  assert.match(accountService, /protected AgentOS owner account cannot be deleted/);
});

test("multi-account protection errors include the recovery path", async () => {
  const source = await readFile(path.join(rootDir, "lib/security/instance-protection.ts"), "utf8");

  assert.match(source, /Remove additional accounts from Team, then disable protection/);
});

test("uninstall needs one explicit confirmation and opens setup only after verified cleanup", async () => {
  const dialog = await readFile(path.join(rootDir, "components/mission-control/reset-dialog.tsx"), "utf8");
  const shell = await readFile(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");
  const scene = await readFile(path.join(rootDir, "components/mission-control/full-uninstall-scene.tsx"), "utf8");

  assert.match(dialog, /<MissionControlDialogShell/);
  assert.match(dialog, /if \(isFullUninstall\) \{/);
  assert.match(dialog, /will be permanently deleted/);
  assert.match(dialog, /<FullUninstallScene state=\{state\} phase=\{phase\}/);
  assert.match(scene, /Object\.hasOwn\(phaseScenes, phase\).*phaseScenes\.planning/);
  assert.match(dialog, /!onboardingReady \|\| recovery\) return/);
  assert.match(shell, /setResetOnboardingReady\(event\.onboardingReady === true\)/);
  assert.match(shell, /setOnboardingStage\("system"\)/);
  assert.match(dialog, /<Disclosure title="View removal list">/);
  assert.match(dialog, /const expectedConfirmation = "RESET"/);
  assert.match(dialog, /confirmText\.trim\(\) === expectedConfirmation/);
  assert.match(dialog, /nativePlanReady && !expired/);
  assert.match(dialog, /<Disclosure title="Operation log">/);
  assert.match(dialog, /showCloseButton=\{!isExecuting\}/);
  assert.match(shell, /isExpectedRuntimeShutdownError/);
  assert.match(dialog, /Uninstall recovery/);
  assert.match(dialog, /Review cleanup/);
  assert.match(shell, /writeUninstallRecovery\(recovery\)/);
  assert.match(shell, /readUninstallRecovery\(\)/);
  assert.match(shell, /OpenClaw could not be found\./);
  assert.match(shell, /OpenClaw blocked removal of its local state/);
});
