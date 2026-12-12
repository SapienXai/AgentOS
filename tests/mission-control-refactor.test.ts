import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  applyAgentPreset,
  buildAgentDraft,
  buildImportedAgentDraft,
  buildUniqueAgentName,
  buildScopedAgentId,
  buildUniqueAgentId,
  isSnapshotModelUsable,
  resolveSuggestedAgentModelId
} from "@/components/mission-control/create-agent-dialog.utils";
import {
  buildPendingAgentsForWorkspaceResult,
  buildPendingWorkspaceMenuEntries,
  parsePendingAgentProjections
} from "@/components/mission-control/pending-agent-projection";
import {
  parsePendingWorkspaceDeletions,
  pendingWorkspaceDeletionRetentionMs,
  pendingWorkspaceDeletionTimeoutMs,
  serializePendingWorkspaceDeletions
} from "@/components/mission-control/workspace-deletion-projection";
import {
  createOptimisticMissionTaskRecord,
  buildLaunchpadWorkspaceHandoffProgress,
  buildWorkspaceSelectionStorageKey,
  hasCompleteAgentOSWorkspaceSnapshot,
  hasAgentOSWorkspaceSetup,
  mergeSnapshotWithOptimisticTasks,
  resolveGatewayDraft,
  resolveLaunchpadWorkspaceSetupReadiness,
  resolveOpenClawInstallSummary,
  resolveOnboardingAction,
  serializeWorkspaceSelection,
  shouldShowOnboardingLaunchpad,
  resolveWorkspaceSelection,
  resolveDefaultWorkspaceId,
  resolveWorkspaceContextEngineAgent,
  shouldDeferOnboardingUntilLiveSnapshot,
  shouldDeferWorkspaceSelectionHydration
} from "@/components/mission-control/mission-control-shell.utils";
import { shouldPreserveComposerOnBlur } from "@/components/mission-control/command-bar.utils";
import {
  resolveChatGptRecoveryMessage,
  resolveChatGptOnboardingState,
  resolveInitialOnboardingModelId,
  resolveOnboardingModelSelection,
  OPENAI_ONBOARDING_DEFAULT_MODEL_ID,
  ONBOARDING_DEFAULT_THINKING
} from "@/components/mission-control/openclaw-onboarding.utils";
import { preserveMissionControlSnapshotCollections } from "@/hooks/use-mission-control-data";
import type { MissionControlSnapshot, OperationProgressSnapshot } from "@/lib/agentos/contracts";

const rootDir = process.cwd();

test("workspace deletion projections survive refresh until OpenClaw confirms removal", () => {
  const referenceTime = 1_000_000;
  const entries = parsePendingWorkspaceDeletions(
    serializePendingWorkspaceDeletions([
      { id: "workspace-1", name: "Workspace One", requestedAt: referenceTime - 1_000 },
      { id: "workspace-1", name: "Workspace One (new request)", requestedAt: referenceTime - 100 },
      { id: "workspace-expired", name: "Expired", requestedAt: referenceTime - pendingWorkspaceDeletionRetentionMs - 1 },
      { id: "workspace-invalid", name: "", requestedAt: referenceTime - 100 }
    ]),
    referenceTime
  );

  assert.deepEqual(entries, [
    { id: "workspace-1", name: "Workspace One (new request)", requestedAt: referenceTime - 100 }
  ]);
});

test("workspace deletion projection keeps a timed-out request long enough to show recovery", () => {
  const referenceTime = 1_000_000;
  const entry = { id: "workspace-1", name: "Workspace One", requestedAt: referenceTime - pendingWorkspaceDeletionTimeoutMs - 1 };

  assert.deepEqual(
    parsePendingWorkspaceDeletions(serializePendingWorkspaceDeletions([entry]), referenceTime),
    [entry]
  );
});

test("workspace deletion exposes a bounded recovery state", () => {
  const sidebarSource = readFileSync(path.join(rootDir, "components/mission-control/sidebar.tsx"), "utf8");

  assert.match(sidebarSource, /pendingWorkspaceDeletionStorageKey/);
  assert.match(sidebarSource, /onForceRefresh/);
  assert.match(sidebarSource, /Workspace deletion needs attention/);
  assert.match(sidebarSource, /pendingWorkspaceDeletionTimeoutMs/);
  assert.doesNotMatch(sidebarSource, /Workspace deletion is syncing/);
  assert.match(sidebarSource, /animate=\{\{ opacity: 1, y: 0 \}\}/);
  assert.doesNotMatch(sidebarSource, /opacity: \[1, 0\.58, 1\]/);
});

test("onboarding model selection follows live OpenClaw readiness metadata", () => {
  const models = [
    { id: "openai/gpt-5.6-terra" },
    { id: "openai/gpt-5.6-sol" },
    { id: "openai/gpt-5.6-luna" }
  ];

  assert.equal(
    resolveOnboardingModelSelection(
      {
        resolvedDefaultModel: "openai/gpt-5.6-sol",
        recommendedModelId: "openai/gpt-5.6-terra",
        defaultModel: "openai/gpt-5.6-luna"
      },
      models
    ),
    OPENAI_ONBOARDING_DEFAULT_MODEL_ID
  );
  assert.equal(
    resolveOnboardingModelSelection(
      {
        resolvedDefaultModel: "openai/gpt-5.6-unknown",
        recommendedModelId: "openai/gpt-5.6-luna",
        defaultModel: "openai/gpt-5.6-terra"
      },
      models
    ),
    "openai/gpt-5.6-luna"
  );
  assert.equal(
    resolveOnboardingModelSelection(
      {
        resolvedDefaultModel: null,
        recommendedModelId: null,
        defaultModel: null
      },
      models
    ),
    OPENAI_ONBOARDING_DEFAULT_MODEL_ID
  );
  assert.equal(
    resolveOnboardingModelSelection(
      {
        resolvedDefaultModel: "ollama/jonathan-qwen38-q4:latest",
        recommendedModelId: OPENAI_ONBOARDING_DEFAULT_MODEL_ID,
        defaultModel: "ollama/jonathan-qwen38-q4:latest"
      },
      [
        { id: OPENAI_ONBOARDING_DEFAULT_MODEL_ID },
        { id: "ollama/jonathan-qwen38-q4:latest" }
      ]
    ),
    "ollama/jonathan-qwen38-q4:latest"
  );
});

test("ChatGPT onboarding exposes a recoverable Codex plugin setup error", () => {
  assert.match(
    resolveChatGptRecoveryMessage(
      'Plugin "codex" requires capability consent before it can be enabled.'
    ),
    /official Codex plugin enabled with its required capability consent/
  );
});

test("ChatGPT onboarding explains a Codex plugin API mismatch without calling it capability consent", () => {
  assert.match(
    resolveChatGptRecoveryMessage("@openclaw/codex@2026.10.6 requires plugin API >=2026.10.6"),
    /Codex plugin does not match this OpenClaw version/
  );
});

test("ChatGPT onboarding explains when the OpenClaw runtime version cannot be verified", () => {
  assert.match(
    resolveChatGptRecoveryMessage("OpenClaw version could not be verified, so AgentOS will not install an unpinned Codex plugin."),
    /version could not be verified, so Codex setup was stopped/
  );
});

test("ChatGPT onboarding surfaces the failing plugin setup step and safe network guidance", () => {
  assert.match(
    resolveChatGptRecoveryMessage(
      "OpenClaw command failed with exit code 1: ENOTFOUND registry.npmjs.org",
      "OpenClaw could not install the Codex plugin."
    ),
    /could not reach the plugin package source/
  );
  assert.match(
    resolveChatGptRecoveryMessage(
      "OpenClaw command failed with exit code 1",
      "OpenClaw could not enable the Codex plugin."
    ),
    /capability consent and plugin policy/
  );
});

test("ChatGPT onboarding explains a post-auth model refresh failure", () => {
  assert.match(
    resolveChatGptRecoveryMessage(
      "ChatGPT sign-in completed, but OpenClaw is still refreshing the account and model catalog. Try again in a moment."
    ),
    /could not refresh the model catalog yet/
  );
});

test("ChatGPT onboarding explains a missing OpenClaw device scope", () => {
  assert.match(
    resolveChatGptRecoveryMessage("OpenClaw Gateway rejected the request: missing scope: operator.read"),
    /local device access needs operator scope/
  );
});

test("ChatGPT onboarding preserves the browser-auth state machine", () => {
  assert.equal(
    resolveChatGptOnboardingState({
      runState: "running",
      phase: "authenticating",
      modelReady: false
    }),
    "connecting"
  );
  assert.equal(
    resolveChatGptOnboardingState({
      runState: "running",
      phase: "verifying",
      modelReady: false
    }),
    "verifying"
  );
  assert.equal(
    resolveChatGptOnboardingState({
      runState: "success",
      phase: null,
      modelReady: false,
      chatGptConnected: true
    }),
    "needs-model"
  );
  assert.equal(
    resolveChatGptOnboardingState({
      runState: "idle",
      phase: null,
      modelReady: true
    }),
    "ready"
  );
  assert.equal(
    resolveChatGptOnboardingState({
      runState: "error",
      phase: "authenticating",
      modelReady: false
    }),
    "error"
  );
});

test("mission composer keeps internal controls open during blur transitions", () => {
  const commandBarSource = readFileSync(path.join(rootDir, "components/mission-control/command-bar.tsx"), "utf8");

  assert.match(commandBarSource, /onPointerDownCapture=\{\(\) => \{\s*pointerDownInsideRef\.current = true;/);
  assert.doesNotMatch(commandBarSource, /queueMicrotask\(\(\) => \{ pointerDownInsideRef\.current = false;/);
  assert.match(commandBarSource, /window\.addEventListener\("pointerup", resetPointerDownInside\)/);
  assert.match(commandBarSource, /shouldPreserveComposerOnBlur\(\{/);

  assert.equal(
    shouldPreserveComposerOnBlur({
      pointerDownInside: true,
      relatedTargetInside: false,
      activeElementInside: false
    }),
    true
  );
  assert.equal(
    shouldPreserveComposerOnBlur({
      pointerDownInside: false,
      relatedTargetInside: true,
      activeElementInside: false
    }),
    true
  );
  assert.equal(
    shouldPreserveComposerOnBlur({
      pointerDownInside: false,
      relatedTargetInside: false,
      activeElementInside: true
    }),
    true
  );
  assert.equal(
    shouldPreserveComposerOnBlur({
      pointerDownInside: false,
      relatedTargetInside: false,
      activeElementInside: false
    }),
    false
  );
});

test("agent draft helpers keep create flows stable", () => {
  const draft = buildAgentDraft("workspace-1");
  const existingAgents = [{ id: "my-workspace-agent-name" }] as unknown as MissionControlSnapshot["agents"];

  assert.equal(draft.workspaceId, "workspace-1");
  assert.equal("channelIds" in draft, false);
  assert.equal(buildScopedAgentId("My Workspace", "Agent Name"), "my-workspace-agent-name");
  assert.equal(buildUniqueAgentId(existingAgents, "My Workspace", "Agent Name"), "my-workspace-agent-name-2");
  assert.equal(applyAgentPreset(draft, "setup").policy.preset, "setup");
});

test("create agent quick create starts with the General worker baseline", () => {
  const draft = buildAgentDraft("workspace-1");

  assert.equal(draft.policy.preset, "worker");
  assert.equal(draft.role, "Worker");
  assert.equal(draft.policy.fileAccess, "workspace-only");
  assert.equal(draft.heartbeat.enabled, false);
  assert.equal(draft.modelId, "");
});

test("fresh agent names are role-aware and unique within the selected workspace", () => {
  const existingAgents = [
    {
      id: "workspace-1-worker",
      workspaceId: "workspace-1",
      name: "Worker",
      identityName: "Worker"
    },
    {
      id: "workspace-1-builder",
      workspaceId: "workspace-1",
      name: "Builder",
      identityName: "Builder"
    },
    {
      id: "workspace-2-builder",
      workspaceId: "workspace-2",
      name: "Builder",
      identityName: "Builder"
    }
  ] as unknown as MissionControlSnapshot["agents"];

  assert.equal(buildUniqueAgentName(existingAgents, "workspace-1", "worker"), "Operator");
  assert.equal(buildUniqueAgentName(existingAgents, "workspace-1", "browser"), "Research Scout");
  assert.equal(buildUniqueAgentName(existingAgents, "workspace-2", "worker"), "Operator");
  assert.equal(buildUniqueAgentName(existingAgents, "workspace-1", "worker", ["Operator"]), "Coordinator");
});

test("role baseline changes preserve user-entered name and responsibility", () => {
  const draft = buildAgentDraft("workspace-1", {
    name: "Protocol Operator",
    mission: "Own protocol operations and deployment review",
    behaviorInstructions: "Keep reports short and actionable"
  });

  const browserDraft = applyAgentPreset(draft, "browser");

  assert.equal(browserDraft.policy.preset, "browser");
  assert.equal(browserDraft.name, "Protocol Operator");
  assert.equal(browserDraft.mission, "Own protocol operations and deployment review");
  assert.equal(browserDraft.behaviorInstructions, "Keep reports short and actionable");
  assert.deepEqual(browserDraft.skills, ["project-browser", "project-tester", "project-researcher"]);
});

test("role baselines retain the existing preset policy, heartbeat, skills, and tools", () => {
  const expected = {
    worker: { heartbeat: false, fileAccess: "workspace-only" },
    setup: { heartbeat: false, fileAccess: "workspace-only" },
    browser: { heartbeat: false, fileAccess: "workspace-only" },
    monitoring: { heartbeat: true, fileAccess: "workspace-only" }
  } as const;

  for (const preset of ["worker", "setup", "browser", "monitoring"] as const) {
    const draft = applyAgentPreset(buildAgentDraft("workspace-1"), preset);
    assert.equal(draft.policy.preset, preset);
    assert.equal(draft.heartbeat.enabled, expected[preset].heartbeat);
    assert.equal(draft.policy.fileAccess, expected[preset].fileAccess);
    assert.ok(draft.skills.length > 0);
    assert.ok(draft.tools.length > 0);
  }
});

test("cloning seeds supported profile data without credentials or sessions", () => {
  const sourceAgent = {
    id: "source-agent",
    workspaceId: "workspace-source",
    modelId: "unassigned",
    name: "Source Agent",
    identity: {
      displayName: "Source Agent",
      emoji: "🔎",
      theme: "blue",
      avatar: "https://example.com/avatar.png"
    },
    workerProfile: {
      employment: {
        role: "Research Analyst",
        mission: "Own research",
        behaviorInstructions: "Cite evidence"
      },
      operator: {
        labels: ["research"]
      }
    },
    profile: {
      purpose: "Fallback purpose"
    },
    policy: {
      preset: "browser",
      missingToolBehavior: "ask-setup",
      installScope: "none",
      fileAccess: "workspace-only",
      networkAccess: "enabled"
    },
    heartbeat: {
      enabled: false,
      every: null
    },
    skills: ["project-browser", "agent-policy-source"],
    tools: ["browser", "fs.workspaceOnly"]
  } as unknown as MissionControlSnapshot["agents"][number];

  const sameWorkspaceDraft = buildImportedAgentDraft("workspace-source", sourceAgent);
  const crossWorkspaceDraft = buildImportedAgentDraft("workspace-target", sourceAgent);

  assert.equal(sameWorkspaceDraft.name, "Source Agent");
  assert.equal(sameWorkspaceDraft.mission, "Own research");
  assert.equal(sameWorkspaceDraft.behaviorInstructions, "Cite evidence");
  assert.equal("channelIds" in sameWorkspaceDraft, false);
  assert.equal("channelIds" in crossWorkspaceDraft, false);
  assert.deepEqual(sameWorkspaceDraft.skills, ["project-browser"]);
  assert.deepEqual(sameWorkspaceDraft.tools, ["browser"]);
  assert.equal("credentials" in sameWorkspaceDraft, false);
  assert.equal("sessions" in sameWorkspaceDraft, false);
});

test("Hiring adds native template discovery and preserves the quick-create form", () => {
  const createDialogSource = readFileSync(
    path.join(rootDir, "components/mission-control/create-agent-dialog.wizard.tsx"),
    "utf8"
  );
  const agentsPageSource = readFileSync(
    path.join(rootDir, "components/operations/agents/agents-page-content.tsx"),
    "utf8"
  );

  assert.match(createDialogSource, /Ready-made employee/);
  assert.doesNotMatch(createDialogSource, /Plan a workspace and team/);
  assert.match(createDialogSource, /Custom employee/);
  assert.match(createDialogSource, /<EmployeeTemplateHire/);
  assert.match(createDialogSource, /What should this agent own\?/);
  assert.match(createDialogSource, /aria-expanded=\{advancedOpen\}/);
  assert.match(createDialogSource, /Clone existing agent/);
  assert.match(createDialogSource, /Create agent/);
  assert.doesNotMatch(createDialogSource, /WizardStage|MobileDetailsStep|WizardStepper|Profile review|Generated id|Create Worker Profile|digital employee/);
  assert.doesNotMatch(agentsPageSource, /Import Agent/);
});

test("Agent routing surfaces do not use workspace metadata as a runtime binding path", () => {
  const workerProfileSource = readFileSync(
    path.join(rootDir, "components/operations/agents/worker-profile-dialog.tsx"),
    "utf8"
  );
  const sidebarSource = readFileSync(path.join(rootDir, "components/mission-control/sidebar.tsx"), "utf8");
  const createDialogSource = readFileSync(
    path.join(rootDir, "components/mission-control/create-agent-dialog.wizard.tsx"),
    "utf8"
  );
  const workspaceAccountsSource = readFileSync(
    path.join(rootDir, "components/mission-control/workspace-accounts-dialog.tsx"),
    "utf8"
  );
  const workspaceChannelsRouteSource = readFileSync(
    path.join(rootDir, "app/api/workspaces/[workspaceId]/channels/route.ts"),
    "utf8"
  );

  assert.match(workerProfileSource, /AgentChannelsSection/);
  assert.match(workerProfileSource, /Message routing/);
  assert.doesNotMatch(workerProfileSource, /ChannelBindingPicker|syncWorkspaceAgentChannelBindings|channelIds/);
  assert.doesNotMatch(sidebarSource, /ChannelBindingPicker|syncWorkspaceAgentChannelBindings|bind-agent|unbind-agent/);
  assert.doesNotMatch(createDialogSource, /ChannelBindingPicker|syncWorkspaceAgentChannelBindings|channelIds/);
  assert.match(workspaceAccountsSource, /Workspace accounts/);
  assert.match(workspaceAccountsSource, /Channel connections are managed from the selected Agent/);
  assert.match(workspaceAccountsSource, /AccountsSurfaceSection/);
  assert.doesNotMatch(workspaceAccountsSource, /LEGACY_SURFACE_MANAGEMENT_ENABLED|Metadata only|does not assign messages to an agent/);
  assert.doesNotMatch(workspaceAccountsSource, /Owner agent|Assistant agent|Route owner|bind-agent|unbind-agent/);
  assert.doesNotMatch(workspaceChannelsRouteSource, /bind-agent|unbind-agent|setWorkspaceChannelPrimary|setWorkspaceChannelGroups/);
});

test("Agent card connections use the Agent-scoped channel flow and verify native mutations", () => {
  const agentConnectionsSource = readFileSync(
    path.join(rootDir, "components/mission-control/agent-connections-dialog.tsx"),
    "utf8"
  );
  const agentChannelsSource = readFileSync(
    path.join(rootDir, "components/operations/agents/agent-channels-section.tsx"),
    "utf8"
  );
  const telegramKnownGroupsSource = readFileSync(
    path.join(rootDir, "components/operations/agents/telegram-known-groups-panel.tsx"),
    "utf8"
  );
  const telegramKnownGroupsApiSource = readFileSync(
    path.join(rootDir, "app/api/openclaw/channels/telegram-known-groups/route.ts"),
    "utf8"
  );
  const agentNodeSource = readFileSync(
    path.join(rootDir, "components/mission-control/nodes/agent-node.tsx"),
    "utf8"
  );
  const routeBindingApiSource = readFileSync(
    path.join(rootDir, "app/api/openclaw/channels/route-binding/route.ts"),
    "utf8"
  );

  assert.match(agentConnectionsSource, /AgentChannelsSection/);
  assert.match(agentConnectionsSource, /startInSetup=\{view !== "channels"\}/);
  assert.match(agentConnectionsSource, /workspaceId/);
  assert.match(agentConnectionsSource, /workspacePath/);
  assert.doesNotMatch(agentConnectionsSource, /ChannelCenterAddAccountDialog|onConnectAccount/);
  assert.match(agentConnectionsSource, /Open Channel Center/);
  assert.match(agentChannelsSource, /groupDirectoryEntries/);
  assert.match(agentChannelsSource, /topicDirectoryEntries/);
  assert.match(agentChannelsSource, /pollChannelAccount/);
  assert.match(agentChannelsSource, /Start and continue/);
  assert.match(agentChannelsSource, /Connect account and continue/);
  assert.match(agentChannelsSource, /initialProviderId/);
  assert.match(agentChannelsSource, /TelegramKnownGroupsPanel/);
  assert.match(telegramKnownGroupsSource, /KnownGroupsResponse|Known Telegram groups/);
  assert.match(telegramKnownGroupsSource, /Find group/);
  assert.match(telegramKnownGroupsSource, /Group message link or ID/);
  assert.match(telegramKnownGroupsSource, /parseTelegramGroupReference\(groupReference\)/);
  assert.match(telegramKnownGroupsSource, /sources\.includes\("openclaw-session"\)/);
  assert.doesNotMatch(telegramKnownGroupsSource, /getUpdates|botToken|api\.telegram\.org/);
  assert.match(telegramKnownGroupsApiSource, /runtime\.use/);
  assert.match(agentChannelsSource, /verification\?\.verified/);
  assert.match(agentChannelsSource, /Connect to \$\{agentLabel\}/);
  assert.match(agentNodeSource, /data\.onOpenWorkspaceChannels\?\.\(data\.agent\.workspaceId, data\.agent\.id, surfaceBadge\.provider\)/);
  assert.match(routeBindingApiSource, /verifyRouteBinding/);
  assert.match(routeBindingApiSource, /effectiveAgentId/);
});

test("workspace Context Engine selects only the preferred agent in that workspace", () => {
  const agents = [
    { id: "other-default", workspaceId: "other", isDefault: true, status: "engaged" },
    { id: "workspace-idle", workspaceId: "workspace", isDefault: false, status: "idle" },
    { id: "workspace-engaged", workspaceId: "workspace", isDefault: false, status: "engaged" },
    { id: "workspace-default", workspaceId: "workspace", isDefault: true, status: "idle" }
  ] as MissionControlSnapshot["agents"];

  assert.equal(resolveWorkspaceContextEngineAgent(agents, "workspace")?.id, "workspace-default");
  assert.equal(resolveWorkspaceContextEngineAgent(agents.slice(0, 3), "workspace")?.id, "workspace-engaged");
  assert.equal(resolveWorkspaceContextEngineAgent(agents.slice(0, 2), "workspace")?.id, "workspace-idle");
  assert.equal(resolveWorkspaceContextEngineAgent(agents, "missing"), null);
});

test("pending agent projections survive remount while live snapshot catches up", () => {
  const pending = parsePendingAgentProjections(JSON.stringify([
    {
      id: "workspace-aslans-chinesse-builder-manyak-musti",
      workspaceId: "workspace-aslans-chinesse-builder",
      workspacePath: "/tmp/workspace",
      name: "Manyak Musti",
      modelId: "openai/gpt-5.4-mini",
      emoji: "M",
      theme: "Build",
      policy: {
        preset: "worker",
        missingToolBehavior: "fallback",
        installScope: "workspace",
        fileAccess: "workspace-only",
        networkAccess: "restricted"
      },
      heartbeat: {
        enabled: false
      },
      skills: [],
      tools: [],
      createdAt: 1_000
    }
  ]), 2_000);

  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.name, "Manyak Musti");
  assert.equal(pending[0]?.id, "workspace-aslans-chinesse-builder-manyak-musti");
});

test("pending workspace menu entries keep creating workspaces reachable", () => {
  const pending = parsePendingAgentProjections(JSON.stringify([
    {
      id: "tortellini-builder",
      workspaceId: "tortellini",
      workspacePath: "/tmp/tortellini",
      workspaceName: "Tortellini",
      name: "Builder",
      modelId: "openai/gpt-5.5",
      policy: {
        preset: "worker",
        missingToolBehavior: "fallback",
        installScope: "workspace",
        fileAccess: "workspace-only",
        networkAccess: "restricted"
      },
      heartbeat: {
        enabled: false
      },
      skills: [],
      tools: [],
      createdAt: 1_000
    },
    {
      id: "tortellini-storm-breaker",
      workspaceId: "tortellini",
      workspacePath: "/tmp/tortellini",
      workspaceName: "Tortellini",
      name: "Storm Breaker",
      modelId: "openai/gpt-5.5",
      policy: {
        preset: "worker",
        missingToolBehavior: "fallback",
        installScope: "workspace",
        fileAccess: "workspace-only",
        networkAccess: "restricted"
      },
      heartbeat: {
        enabled: false
      },
      skills: [],
      tools: [],
      createdAt: 1_000
    }
  ]), 2_000);

  const pendingEntries = buildPendingWorkspaceMenuEntries(pending, new Set());

  assert.deepEqual(pendingEntries, [
    {
      id: "tortellini",
      name: "Tortellini",
      detail: "2 agents creating",
      pending: true,
      createdAt: 1_000
    }
  ]);
  assert.deepEqual(buildPendingWorkspaceMenuEntries(pending, new Set(["tortellini"])), []);
});

test("workspace create results keep display workspace and agent names in pending projections", () => {
  const pending = buildPendingAgentsForWorkspaceResult({
    workspaceId: "tortellini",
    workspaceName: "Tortellini",
    workspacePath: "/tmp/tortellini",
    agentIds: ["tortellini-builder", "tortellini-storm-breaker"],
    primaryAgentId: "tortellini-builder"
  }, 2_000);

  assert.equal(pending[0]?.workspaceName, "Tortellini");
  assert.equal(pending[0]?.name, "Builder");
  assert.equal(pending[1]?.name, "Storm Breaker");
});

test("agent draft model helper prefers workspace and available recommended models when default is missing", () => {
  const snapshot = {
    agents: [
      {
        id: "main",
        workspaceId: "workspace",
        modelId: "openai/gpt-5.4-mini"
      }
    ],
    diagnostics: {
      modelReadiness: {
        defaultModelReady: false,
        defaultModel: null,
        resolvedDefaultModel: null,
        recommendedModelId: "openai/gpt-5.5"
      }
    },
    models: [
      {
        id: "openai/gpt-5.4-mini",
        available: true,
        missing: false
      },
      {
        id: "openai/gpt-5.5",
        available: true,
        missing: false
      }
    ]
  } as unknown as MissionControlSnapshot;

  assert.equal(resolveSuggestedAgentModelId(snapshot, "workspace"), "openai/gpt-5.4-mini");
  assert.equal(resolveSuggestedAgentModelId(snapshot, "other-workspace"), "openai/gpt-5.5");
  assert.equal(isSnapshotModelUsable(snapshot, "openai/gpt-5.4-mini"), true);
  assert.equal(isSnapshotModelUsable(snapshot, "openai/missing"), false);
});

test("agent draft model helper skips unavailable workspace models", () => {
  const snapshot = {
    agents: [
      {
        id: "main",
        workspaceId: "workspace",
        modelId: "openai/gpt-5.4-mini"
      }
    ],
    diagnostics: {
      modelReadiness: {
        defaultModelReady: false,
        defaultModel: null,
        resolvedDefaultModel: null,
        recommendedModelId: "openai/gpt-5.5"
      }
    },
    models: [
      {
        id: "openai/gpt-5.4-mini",
        available: false,
        missing: false
      },
      {
        id: "openai/gpt-5.5",
        available: true,
        missing: false
      }
    ]
  } as unknown as MissionControlSnapshot;

  assert.equal(resolveSuggestedAgentModelId(snapshot, "workspace"), "openai/gpt-5.5");
  assert.equal(isSnapshotModelUsable(snapshot, "openai/gpt-5.4-mini"), false);
});

test("agent draft model helper keeps a stale assigned model for native verification when no catalog fallback exists", () => {
  const snapshot = {
    agents: [
      {
        id: "main",
        workspaceId: "workspace",
        modelId: "openai/gpt-5.6-luna"
      }
    ],
    diagnostics: {
      modelReadiness: {
        defaultModelReady: false,
        defaultModel: "openai/gpt-5.6-luna",
        resolvedDefaultModel: "openai/gpt-5.6-luna",
        recommendedModelId: null
      }
    },
    models: [
      {
        id: "openai/gpt-5.6-luna",
        available: false,
        missing: false
      }
    ]
  } as unknown as MissionControlSnapshot;

  assert.equal(resolveSuggestedAgentModelId(snapshot, "workspace"), "openai/gpt-5.6-luna");
  assert.equal(isSnapshotModelUsable(snapshot, "openai/gpt-5.6-luna"), false);
});

test("control plane helpers normalize snapshot and onboarding fallback", () => {
  const gatewaySnapshot = {
    diagnostics: { configuredGatewayUrl: "ws://127.0.0.1:18789/" }
  } as unknown as MissionControlSnapshot;
  const onboardingSnapshot = {
    diagnostics: { installed: false, rpcOk: false, loaded: false }
  } as unknown as MissionControlSnapshot;
  const emptySnapshot = {
    agents: [],
    diagnostics: {},
    runtimes: [],
    tasks: []
  } as unknown as MissionControlSnapshot;

  assert.equal(resolveGatewayDraft(gatewaySnapshot), "ws://127.0.0.1:18789");
  assert.equal(resolveOnboardingAction(onboardingSnapshot).label, "Install OpenClaw");
  assert.match(resolveOnboardingAction(onboardingSnapshot).description, /official stable OpenClaw release/);
  assert.equal(
    resolveOnboardingAction(onboardingSnapshot, {
      cliInstalled: true,
      gatewayRegistered: false,
      gatewayReady: false,
      runtimeWritable: false
    }).label,
    "Prepare local gateway"
  );
  assert.equal(
    resolveOnboardingAction(onboardingSnapshot, {
      cliInstalled: true,
      gatewayRegistered: true,
      gatewayReady: false,
      runtimeWritable: false
    }).label,
    "Start OpenClaw"
  );

  const onlineWithoutWorkspace = {
    workspaces: [],
    agents: [],
    diagnostics: {
      installed: true,
      rpcOk: true,
      runtime: {
        stateWritable: true,
        sessionStoreWritable: true
      }
    }
  } as unknown as MissionControlSnapshot;

  assert.equal(resolveOnboardingAction(onlineWithoutWorkspace).label, "Continue setup");

  const optimisticTask = createOptimisticMissionTaskRecord(
    {
      requestId: "req-1",
      mission: "Ship the change",
      agentId: "agent-1",
      workspaceId: "workspace-1",
      submittedAt: 1_700_000_000_000
    },
    emptySnapshot
  );

  const merged = mergeSnapshotWithOptimisticTasks(
    emptySnapshot,
    [{ requestId: "req-1", dispatchId: null, task: optimisticTask.task }]
  );

  assert.equal(merged.tasks.length, 1);
  assert.equal(merged.tasks[0].key, "optimistic:req-1");

  const realTask = {
    ...optimisticTask.task,
    id: "task-real",
    key: "dispatch:dispatch-real",
    dispatchId: "dispatch-real",
    metadata: {
      ...optimisticTask.task.metadata,
      optimistic: false,
      clientRequestId: "req-1"
    }
  };
  const snapshotWithEarlyRuntime = {
    ...emptySnapshot,
    tasks: [realTask]
  };
  const reconciled = mergeSnapshotWithOptimisticTasks(
    snapshotWithEarlyRuntime,
    [{ requestId: "req-1", dispatchId: null, task: optimisticTask.task }]
  );

  assert.deepEqual(reconciled.tasks.map((task) => task.id), ["task-real"]);
});

test("install summary reflects the active install family and root", () => {
  const localPrefixSnapshot = {
    diagnostics: {
      updateRoot: "/Users/kazimakgul/.openclaw/lib/node_modules/openclaw",
      updateInstallKind: "package",
      updatePackageManager: "npm"
    }
  } as unknown as MissionControlSnapshot;
  const gitSnapshot = {
    diagnostics: {
      updateRoot: "/Users/kazimakgul/openclaw",
      updateInstallKind: "git",
      updatePackageManager: "pnpm"
    }
  } as unknown as MissionControlSnapshot;

  assert.equal(resolveOpenClawInstallSummary(localPrefixSnapshot).label, "Local prefix · npm");
  assert.equal(
    resolveOpenClawInstallSummary(localPrefixSnapshot).detail,
    "Install root: ~/.openclaw/lib/node_modules/openclaw · Updater: npm"
  );
  assert.equal(resolveOpenClawInstallSummary(gitSnapshot).label, "Git checkout");
  assert.equal(
    resolveOpenClawInstallSummary(gitSnapshot).detail,
    "Install root: ~/openclaw · Updater: pnpm"
  );
});

test("initial onboarding model uses a ready default without forcing discovery", () => {
  const blankSnapshot = {
    workspaces: [],
    diagnostics: {
      modelReadiness: {
        resolvedDefaultModel: null,
        defaultModel: null,
        recommendedModelId: "openai/gpt-5.4",
        authProviders: [
          {
            provider: "openai",
            connected: false,
            canLogin: true
          }
        ]
      }
    }
  } as unknown as MissionControlSnapshot;
  const staleDefaultSnapshot = {
    workspaces: [],
    diagnostics: {
      modelReadiness: {
        resolvedDefaultModel: "openai/gpt-5.4",
        defaultModel: "openai/gpt-5.4",
        defaultModelReady: false,
        recommendedModelId: "openai/gpt-5.4",
        authProviders: [
          {
            provider: "openai",
            connected: false,
            canLogin: true
          }
        ]
      }
    }
  } as unknown as MissionControlSnapshot;
  const connectedSnapshot = {
    workspaces: [],
    diagnostics: {
      modelReadiness: {
        resolvedDefaultModel: null,
        defaultModel: null,
        recommendedModelId: "openai/gpt-5.4",
        authProviders: [
          {
            provider: "openai",
            connected: true,
            canLogin: true
          }
        ]
      }
    }
  } as unknown as MissionControlSnapshot;
  const readyDefaultSnapshot = {
    workspaces: [],
    diagnostics: {
      modelReadiness: {
        resolvedDefaultModel: "openai/gpt-5.4",
        defaultModel: "openai/gpt-5.4",
        defaultModelReady: true,
        recommendedModelId: "openai/gpt-5.4",
        authProviders: [
          {
            provider: "openai",
            connected: true,
            canLogin: true
          }
        ]
      }
    }
  } as unknown as MissionControlSnapshot;
  const workspaceSnapshot = {
    workspaces: [
      {
        id: "workspace-1"
      }
    ],
    diagnostics: {
      modelReadiness: {
        resolvedDefaultModel: "openai/gpt-5.4",
        defaultModel: "openai/gpt-5.4",
        defaultModelReady: true,
        recommendedModelId: "openai/gpt-5.4",
        authProviders: [
          {
            provider: "openai",
            connected: true,
            canLogin: true
          }
        ]
      }
    }
  } as unknown as MissionControlSnapshot;

  assert.equal(resolveInitialOnboardingModelId(blankSnapshot), null);
  assert.equal(resolveInitialOnboardingModelId(staleDefaultSnapshot), null);
  assert.equal(resolveInitialOnboardingModelId(connectedSnapshot), null);
  assert.equal(resolveInitialOnboardingModelId(readyDefaultSnapshot), "openai/gpt-5.4");
  assert.equal(resolveInitialOnboardingModelId(workspaceSnapshot), "openai/gpt-5.4");
});

test("onboarding prefers the live Luna model and xhigh reasoning defaults", () => {
  const snapshot = {
    models: [
      {
        id: OPENAI_ONBOARDING_DEFAULT_MODEL_ID,
        available: true,
        missing: false
      },
      {
        id: "openai/gpt-5.6-sol",
        available: true,
        missing: false
      }
    ],
    workspaces: [],
    diagnostics: {
      modelReadiness: {
        resolvedDefaultModel: "openai/gpt-5.6-sol",
        defaultModel: "openai/gpt-5.6-sol",
        defaultModelReady: true,
        recommendedModelId: "openai/gpt-5.6-sol",
        authProviders: []
      }
    }
  } as unknown as MissionControlSnapshot;

  assert.equal(resolveInitialOnboardingModelId(snapshot), OPENAI_ONBOARDING_DEFAULT_MODEL_ID);
  assert.equal(ONBOARDING_DEFAULT_THINKING, "xhigh");
});

test("initial onboarding preserves a configured local Ollama default", () => {
  const snapshot = {
    models: [{
      id: "ollama/jonathan-qwen38-q4:latest",
      provider: "ollama",
      local: true,
      available: true,
      missing: false
    }],
    workspaces: [],
    diagnostics: {
      modelReadiness: {
        resolvedDefaultModel: "ollama/jonathan-qwen38-q4:latest",
        defaultModel: "ollama/jonathan-qwen38-q4:latest",
        defaultModelReady: false,
        recommendedModelId: OPENAI_ONBOARDING_DEFAULT_MODEL_ID,
        authProviders: [{ provider: "ollama", connected: true, canLogin: false }]
      }
    }
  } as unknown as MissionControlSnapshot;

  assert.equal(resolveInitialOnboardingModelId(snapshot), "ollama/jonathan-qwen38-q4:latest");
});

test("onboarding launchpad requires confirmed setup or a workspace-backed model", () => {
  const detectedDefaultOnly = {
    workspaces: [],
    agents: [],
    models: [],
    diagnostics: {
      installed: true,
      rpcOk: true,
      runtime: {
        stateWritable: true,
        sessionStoreWritable: true
      },
      modelReadiness: {
        ready: false,
        resolvedDefaultModel: "openai/gpt-5.4",
        defaultModel: "openai/gpt-5.4"
      }
    }
  } as unknown as MissionControlSnapshot;
  const workspaceBackedDefault = {
    ...detectedDefaultOnly,
    workspaces: [
      {
        id: "workspace-1",
        agentIds: ["agent-1"]
      }
    ],
    agents: [
      {
        id: "agent-1",
        workspaceId: "workspace-1"
      }
    ]
  } as unknown as MissionControlSnapshot;
  const workspaceBackedAgentModel = {
    ...detectedDefaultOnly,
    workspaces: [
      {
        id: "workspace-1"
      }
    ],
    agents: [
      {
        id: "agent-1",
        workspaceId: "workspace-1",
        modelId: "openai/gpt-5.4-mini"
      }
    ],
    models: [
      {
        id: "openai/gpt-5.4-mini",
        available: true,
        missing: false
      }
    ],
    diagnostics: {
      ...detectedDefaultOnly.diagnostics,
      modelReadiness: {
        ...detectedDefaultOnly.diagnostics.modelReadiness,
        resolvedDefaultModel: null,
        defaultModel: null
      }
    }
  } as unknown as MissionControlSnapshot;
  const workspaceWithoutAgent = {
    ...detectedDefaultOnly,
    workspaces: [
      {
        id: "workspace-1"
      }
    ],
    agents: []
  } as unknown as MissionControlSnapshot;
  const readyModel = {
    ...detectedDefaultOnly,
    diagnostics: {
      ...detectedDefaultOnly.diagnostics,
      modelReadiness: {
        ...detectedDefaultOnly.diagnostics.modelReadiness,
        ready: true
      }
    }
  } as unknown as MissionControlSnapshot;

  assert.equal(shouldShowOnboardingLaunchpad(detectedDefaultOnly), false);
  assert.equal(shouldShowOnboardingLaunchpad(workspaceWithoutAgent), false);
  assert.equal(shouldShowOnboardingLaunchpad(workspaceBackedDefault), true);
  assert.equal(shouldShowOnboardingLaunchpad(workspaceBackedAgentModel), true);
  assert.equal(shouldShowOnboardingLaunchpad(readyModel), false);
  assert.equal(
    shouldShowOnboardingLaunchpad(readyModel, {
      hasSeenMissionReady: true
    }),
    true
  );
  assert.equal(
    shouldShowOnboardingLaunchpad(detectedDefaultOnly, {
      modelSwitchSucceeded: true
    }),
    true
  );
});

test("workspace setup requires a workspace-backed agent", () => {
  const unrelatedRecords = {
    workspaces: [
      {
        id: "workspace-1",
        path: "/tmp/workspace-1",
        agentIds: []
      }
    ],
    agents: [
      {
        id: "agent-1",
        workspaceId: "workspace-2",
        workspacePath: "/tmp/workspace-2"
      }
    ]
  } as unknown as MissionControlSnapshot;
  const linkedByWorkspaceAgentIds = {
    ...unrelatedRecords,
    workspaces: [
      {
        id: "workspace-1",
        path: "/tmp/workspace-1",
        agentIds: ["agent-1"]
      }
    ],
    agents: [
      {
        id: "agent-1",
        workspaceId: "workspace-2",
        workspacePath: "/tmp/workspace-2"
      }
    ]
  } as unknown as MissionControlSnapshot;
  const linkedByPath = {
    ...unrelatedRecords,
    agents: [
      {
        id: "agent-1",
        workspaceId: "workspace-2",
        workspacePath: "/tmp/workspace-1/"
      }
    ]
  } as unknown as MissionControlSnapshot;

  assert.equal(hasAgentOSWorkspaceSetup(unrelatedRecords), false);
  assert.equal(hasAgentOSWorkspaceSetup(linkedByWorkspaceAgentIds), true);
  assert.equal(hasAgentOSWorkspaceSetup(linkedByPath), true);
});

test("workspace setup treats an incomplete snapshot as still syncing", () => {
  const incompleteSnapshot = {
    workspaces: undefined,
    agents: undefined
  } as unknown as MissionControlSnapshot;

  assert.equal(hasCompleteAgentOSWorkspaceSnapshot(incompleteSnapshot), false);
  assert.equal(hasAgentOSWorkspaceSetup(incompleteSnapshot), false);
  assert.equal(
    resolveLaunchpadWorkspaceSetupReadiness(incompleteSnapshot, null).ready,
    false
  );
});

test("snapshot state preserves known collections during a partial refresh", () => {
  const currentSnapshot = {
    workspaces: [{ id: "workspace-1" }],
    agents: [{ id: "agent-1" }],
    models: [{ id: "model-1" }]
  } as unknown as MissionControlSnapshot;
  const partialSnapshot = {
    ...currentSnapshot,
    workspaces: undefined,
    agents: undefined
  };

  const preservedSnapshot = preserveMissionControlSnapshotCollections(currentSnapshot, partialSnapshot);

  assert.deepEqual(preservedSnapshot.workspaces, currentSnapshot.workspaces);
  assert.deepEqual(preservedSnapshot.agents, currentSnapshot.agents);
  assert.deepEqual(preservedSnapshot.models, currentSnapshot.models);
});

test("launchpad workspace handoff waits for the workspace and starter agent", () => {
  const target = {
    workspaceId: "workspace-1",
    workspacePath: "/tmp/workspace-1",
    agentIds: ["agent-1"],
    primaryAgentId: "agent-1"
  };
  const workspaceShellSnapshot = {
    workspaces: [
      {
        id: "workspace-1",
        name: "Workspace 1",
        path: "/tmp/workspace-1",
        agentIds: ["agent-1"]
      }
    ],
    agents: []
  } as unknown as MissionControlSnapshot;
  const readySnapshot = {
    ...workspaceShellSnapshot,
    agents: [
      {
        id: "agent-1",
        workspaceId: "workspace-1"
      }
    ]
  } as unknown as MissionControlSnapshot;

  const shellReadiness = resolveLaunchpadWorkspaceSetupReadiness(workspaceShellSnapshot, target);
  const readyReadiness = resolveLaunchpadWorkspaceSetupReadiness(readySnapshot, target);

  assert.equal(shellReadiness.workspaceVisible, true);
  assert.equal(shellReadiness.primaryAgentVisible, false);
  assert.equal(shellReadiness.ready, false);
  assert.equal(readyReadiness.ready, true);

  const baseProgress: OperationProgressSnapshot = {
    title: "Provisioning workspace",
    description: "Creating workspace.",
    percent: 100,
    steps: [
      {
        id: "validate",
        label: "Checking input",
        description: "Checking input and target path.",
        status: "done",
        percent: 100,
        activities: []
      }
    ]
  };
  const syncingProgress = buildLaunchpadWorkspaceHandoffProgress({
    progress: baseProgress,
    readiness: shellReadiness,
    state: "syncing"
  });
  const syncingHandoffStep = syncingProgress.steps[syncingProgress.steps.length - 1];

  assert.equal(syncingProgress.title, "Opening workspace");
  assert.equal(syncingHandoffStep.id, "canvas-handoff");
  assert.equal(syncingHandoffStep.status, "active");
  assert.match(syncingHandoffStep.detail ?? "", /starter agent/);

  const readyProgress = buildLaunchpadWorkspaceHandoffProgress({
    progress: syncingProgress,
    readiness: readyReadiness,
    state: "ready"
  });
  const readyHandoffStep = readyProgress.steps[readyProgress.steps.length - 1];

  assert.equal(readyProgress.percent, 100);
  assert.equal(readyHandoffStep.status, "done");
});

test("workspace selection helpers keep the last valid workspace", () => {
  assert.equal(
    buildWorkspaceSelectionStorageKey("/tmp/workspaces"),
    "mission-control-active-workspace-id:/tmp/workspaces"
  );
  assert.equal(serializeWorkspaceSelection(null), "__all__");
  assert.equal(resolveWorkspaceSelection(["workspace-a", "workspace-b"], "workspace-b"), "workspace-b");
  assert.equal(resolveWorkspaceSelection(["workspace-a", "workspace-b"], "workspace-missing"), "workspace-a");
  assert.equal(
    resolveWorkspaceSelection(["workspace-a", "workspace-b"], null, "workspace-b"),
    "workspace-b"
  );
  assert.equal(resolveWorkspaceSelection(["workspace-a", "workspace-b"], "__all__"), null);
  assert.equal(resolveWorkspaceSelection([], "workspace-missing"), null);
});

test("fresh workspace selection prefers a project over the OpenClaw bootstrap workspace", () => {
  const bootstrap = { id: "workspace", path: "/tmp/openclaw/workspace", bootstrap: { template: null } };
  const project = { id: "agents-workspace", path: "/tmp/projects/agents-workspace", bootstrap: { template: "software" } };
  const diagnostics = { runtime: { stateRoot: "/tmp/openclaw" } };
  const snapshot = { workspaces: [bootstrap, project], diagnostics } as unknown as MissionControlSnapshot;

  assert.equal(resolveDefaultWorkspaceId(snapshot), "agents-workspace");
  assert.equal(resolveDefaultWorkspaceId({ ...snapshot, workspaces: snapshot.workspaces.slice(0, 1) }), "workspace");
});

test("workspace selection hydration waits for real snapshots", () => {
  const loadingSnapshot = {
    mode: "fallback",
    diagnostics: {
      loaded: true,
      rpcOk: false
    }
  } as unknown as MissionControlSnapshot;
  const fallbackSnapshot = {
    mode: "fallback",
    diagnostics: {
      loaded: false,
      rpcOk: false
    }
  } as unknown as MissionControlSnapshot;
  const liveSnapshot = {
    mode: "live",
    diagnostics: {
      loaded: true,
      rpcOk: true
    }
  } as unknown as MissionControlSnapshot;

  assert.equal(shouldDeferWorkspaceSelectionHydration(loadingSnapshot), true);
  assert.equal(shouldDeferWorkspaceSelectionHydration(fallbackSnapshot), false);
  assert.equal(shouldDeferWorkspaceSelectionHydration(liveSnapshot), false);
});

test("onboarding waits for the live snapshot before showing transient setup", () => {
  const loadingSnapshot = {
    mode: "fallback",
    diagnostics: {
      loaded: true,
      rpcOk: false
    }
  } as unknown as MissionControlSnapshot;
  const unavailableSnapshot = {
    mode: "fallback",
    diagnostics: {
      loaded: false,
      rpcOk: false
    }
  } as unknown as MissionControlSnapshot;
  const liveSnapshot = {
    mode: "live",
    diagnostics: {
      loaded: true,
      rpcOk: true
    }
  } as unknown as MissionControlSnapshot;

  assert.equal(shouldDeferOnboardingUntilLiveSnapshot(loadingSnapshot, false), true);
  assert.equal(shouldDeferOnboardingUntilLiveSnapshot(loadingSnapshot, true), false);
  assert.equal(shouldDeferOnboardingUntilLiveSnapshot(unavailableSnapshot, false), false);
  assert.equal(shouldDeferOnboardingUntilLiveSnapshot(liveSnapshot, false), false);
});

test("Mission Control shell delegates operator workflow state to focused hooks", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");
  const hookFiles = [
    "use-mission-control-selection",
    "use-mission-control-agent-actions",
    "use-mission-control-workspace-actions",
    "use-mission-control-task-actions",
    "use-mission-control-reset-state"
  ];

  for (const hookFile of hookFiles) {
    assert.match(source, new RegExp(`@/components/mission-control/${hookFile}`));
  }

  assert.doesNotMatch(source, /const \[focusedAgentId, setFocusedAgentId\] = useState/);
  assert.doesNotMatch(source, /const \[workspaceFilesDialogId, setWorkspaceFilesDialogId\] = useState/);
  assert.doesNotMatch(source, /const \[taskAbortRequest, setTaskAbortRequest\] = useState/);
  assert.doesNotMatch(source, /const \[resetDialogTarget, setResetDialogTarget\] = useState/);
  assert.doesNotMatch(source, /const \[resetPreviewState, setResetPreviewState\] = useState/);
  assert.doesNotMatch(source, /const \[resetRunState, setResetRunState\] = useState/);
});

test("Mission Control keeps model assignment in the agent connection menu and monitor cards compact", () => {
  const agentNodeSource = readFileSync(path.join(rootDir, "components/mission-control/nodes/agent-node.tsx"), "utf8");
  const taskNodeSource = readFileSync(path.join(rootDir, "components/mission-control/nodes/task-node.tsx"), "utf8");

  assert.match(agentNodeSource, /label="Change Model"/);
  assert.match(agentNodeSource, /data\.onConfigureModel\?\.\(data\.agent\.id\)/);
  assert.match(taskNodeSource, /monitor \? "w-\[206px\]/);
  assert.match(taskNodeSource, /aria-label=\{[\s\S]*?"Expand monitor details"/);
});

test("Context Engine follows the Mission Control surface theme with semantic contrast tokens", () => {
  const shellSource = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");
  const dialogSource = readFileSync(path.join(rootDir, "components/mission-control/context-engine-dialog.tsx"), "utf8");

  assert.match(shellSource, /<ContextEngineDialog[\s\S]*surfaceTheme=\{surfaceTheme\}/);
  assert.match(dialogSource, /const contextEngineThemeStyles: Record<ContextEngineSurfaceTheme/);
  assert.match(dialogSource, /light: \{/);
  assert.match(dialogSource, /dark: \{/);
  assert.match(dialogSource, /--ce-text-strong/);
  assert.match(dialogSource, /--ce-border-subtle/);
  assert.match(dialogSource, /--ce-success-text/);
  assert.match(dialogSource, /style=\{contextEngineThemeStyles\[surfaceTheme\]\}/);
});

test("inspector moves desktop scope controls into the header and keeps the rail as a collapsed launcher", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/inspector-panel.tsx"), "utf8");
  const visualsSource = readFileSync(path.join(rootDir, "components/mission-control/inspector-visuals.ts"), "utf8");
  const globalStyles = readFileSync(path.join(rootDir, "app/globals.css"), "utf8");
  const shellSource = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");

  assert.match(source, /hidden h-full shrink-0 flex-col items-center px-1\.5 py-3 lg:flex/);
  assert.match(source, /collapsed \? \([\s\S]*InspectorRailButton/);
  assert.match(source, /aria-label="Inspector scope"[\s\S]*hidden items-center gap-1 lg:flex/);
  assert.match(source, /tooltipSide="bottom"[\s\S]*size="header"/);
  assert.match(source, /aria-label="Inspector scope"/);
  assert.match(source, /mt-3 grid-cols-3 gap-1 rounded-\[10px\] border p-1 lg:hidden/);
  assert.match(source, /isChatView \? "hidden" : "grid"/);
  assert.match(source, /aria-label=\{`Show \$\{item\.label\} inspector`\}/);
  assert.match(source, /style=\{isLight \? \{ backdropFilter: "none", WebkitBackdropFilter: "none" \} : undefined\}/);
  assert.match(source, /isLight \? "backdrop-blur-none" : "backdrop-blur-2xl"/);
  assert.match(source, /mission-inspector panel-surface[\s\S]*rounded-none border-0 lg:rounded-l-\[22px\] lg:border lg:border-r-0/);
  assert.match(visualsSource, /shell: "border-\[#ddcec3\] bg-\[#fbf7f3\]/);
  assert.match(visualsSource, /content: "bg-\[#fffdfa\]"/);
  assert.match(globalStyles, /@media \(max-width: 1023px\)[\s\S]*\.mission-shell--light \.mission-inspector-light[\s\S]*background: #fbf7f3 !important;[\s\S]*backdrop-filter: none !important;/);
  assert.match(globalStyles, /\.mission-inspector \{[\s\S]*border-width: 0 !important;[\s\S]*border-radius: 0 !important;/);
  assert.match(shellSource, /fixed inset-0 z-50 h-\[100dvh\] w-full overflow-hidden rounded-none/);
  assert.match(shellSource, /!isInspectorOpen \? \([\s\S]*fixed inset-x-0 top-\[max\(0\.75rem,env\(safe-area-inset-top\)\)\] z-\[60\]/);
  assert.doesNotMatch(shellSource, /h-\[min\(78dvh,720px\)\]/);
  assert.doesNotMatch(shellSource, /rounded-t-\[24px\]/);
});

test("agent chat keeps the send action in the composer bottom-right", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/agent-chat-drawer.tsx"), "utf8");

  assert.match(
    source,
    /mb-1 flex shrink-0 gap-1[\s\S]*type="submit"[\s\S]*aria-label="Send message"/
  );
  assert.doesNotMatch(source, /AgentChatSoundSettings/);
});

test("agent chat uses a focused responsive sheet, safe composer, and readable markdown", () => {
  const detailSource = readFileSync(path.join(rootDir, "components/operations/agents/agent-detail-page-content.tsx"), "utf8");
  const shellSource = readFileSync(path.join(rootDir, "components/mission-control/agent-chat-dialog.tsx"), "utf8");
  const drawerSource = readFileSync(path.join(rootDir, "components/mission-control/agent-chat-drawer.tsx"), "utf8");
  const markdownSource = readFileSync(path.join(rootDir, "components/mission-control/agent-chat-message-content.tsx"), "utf8");
  const globalStyles = readFileSync(path.join(rootDir, "app/globals.css"), "utf8");

  const chatSource = readFileSync(path.join(rootDir, "components/workforce/chat-page.tsx"), "utf8");
  assert.match(detailSource, /\/chat\?employee=/);
  assert.match(chatSource, /<AgentChatDrawer agent=\{employee\}/);
  assert.match(shellSource, /agent-chat-sheet fixed[\s\S]*h-\[94dvh\]/);
  assert.match(shellSource, /md:w-\[min\(92vw,860px\)\]/);
  assert.match(shellSource, /window\.visualViewport/);
  assert.match(shellSource, /onPointerUp=\{finishDrag\}/);
  assert.match(shellSource, /Back to agent control center/);
  assert.match(chatSource, /onConnectModelProvider=\{\(provider\) => router\.push\(modelsHref\(provider, employee\.id\)\)\}/);
  assert.match(drawerSource, /max-w-2xl/);
  assert.match(drawerSource, /env\(safe-area-inset-bottom\)/);
  assert.match(drawerSource, /event\.nativeEvent\.isComposing/);
  assert.match(drawerSource, /prompts=\{quickPrompts\}/);
  assert.match(markdownSource, /messagePlugins = \[remarkGfm\]/);
  assert.match(markdownSource, /remarkPlugins=\{messagePlugins\}/);
  assert.match(markdownSource, /skipHtml/);
  assert.match(globalStyles, /max-width: 767px[\s\S]*agent-chat-sheet/);
  assert.match(globalStyles, /prefers-reduced-motion: reduce[\s\S]*agent-chat-activity-dot/);
});

test("agent chat exposes real OpenClaw activity as a subdued live feed", () => {
  const drawerSource = readFileSync(path.join(rootDir, "components/mission-control/agent-chat-drawer.tsx"), "utf8");
  const runnerSource = readFileSync(path.join(rootDir, "components/mission-control/agent-chat-runner.ts"), "utf8");
  const routeSource = readFileSync(path.join(rootDir, "app/api/agents/[agentId]/chat/route.ts"), "utf8");
  const globalStyles = readFileSync(path.join(rootDir, "app/globals.css"), "utf8");

  assert.match(drawerSource, /role="status"[\s\S]*aria-live="polite"/);
  assert.match(drawerSource, /currentActivity/);
  assert.match(drawerSource, /previousActivity/);
  assert.match(drawerSource, /agent-chat-activity-label/);
  assert.match(drawerSource, /<details[\s\S]*Recent activity/);
  assert.match(drawerSource, /statusHistory=\{activeRun\.statusHistory\}/);
  assert.match(drawerSource, /<AgentChatMessageContent text=\{entry\.text\}/);
  assert.doesNotMatch(drawerSource, /rounded-\[14px\] border px-3 py-2\.5/);
  assert.doesNotMatch(drawerSource, /Show details|Reading your message|Live activity/);
  assert.match(runnerSource, /statusHistory: string\[\]/);
  assert.match(runnerSource, /maxAgentChatStatusHistory = 5/);
  assert.match(routeSource, /onToolStart: \(name\)/);
  assert.match(routeSource, /onAdmission: \(runId\)/);
  assert.match(routeSource, /await send\(\{ type: "cancelled" \}\)/);
  assert.match(runnerSource, /if \(!finalResponse && !settled\)/);
  assert.match(globalStyles, /@keyframes agent-chat-activity-dot/);
  assert.match(globalStyles, /\.agent-chat-activity-label \{[\s\S]*color: hsl\(var\(--muted-foreground\)\)/);
  assert.match(globalStyles, /prefers-reduced-motion: reduce[\s\S]*agent-chat-activity-dot/);
});

test("agent chat gives OpenClaw ownership of message history and context", () => {
  const routeSource = readFileSync(path.join(rootDir, "app/api/agents/[agentId]/chat/route.ts"), "utf8");
  const runnerSource = readFileSync(path.join(rootDir, "components/mission-control/agent-chat-runner.ts"), "utf8");
  const [getRoute, postRoute] = routeSource.split("export async function POST(");

  assert.match(getRoute, /getSessionHistory\(\s*\{ sessionKey,[^}]*cursor: cursor\.data \}/);
  assert.match(getRoute, /before: typeof history\.olderCursor === "string"/);
  assert.match(postRoute, /streamAgentTurn\(\s*\{\s*agentId,\s*sessionKey,\s*message: operatorMessage/);
  assert.doesNotMatch(routeSource, /readLatestAgentChatTurn|pollTranscript|buildAgentChatPrompt/);
  assert.doesNotMatch(runnerSource, /history:\s*promptHistory|previousAssistantTexts/);
});

test("mobile light sidebar uses an opaque surface and hides its launcher while open", () => {
  const shellSource = readFileSync(path.join(rootDir, "components/mission-control/mission-control-shell.tsx"), "utf8");
  const sidebarSource = readFileSync(path.join(rootDir, "components/mission-control/sidebar.tsx"), "utf8");

  assert.match(shellSource, /!isSidebarOpen \? \(/);
  assert.match(shellSource, /aria-label="Open navigation"/);
  const drawer = readFileSync(path.join(rootDir, "components/mission-control/mobile-navigation-drawer.tsx"), "utf8");
  assert.match(shellSource, /<MobileNavigationDrawer/);
  assert.match(drawer, /Dialog\.Content[\s\S]*bg-card/);
  assert.match(drawer, /onCloseAutoFocus/);
  assert.match(sidebarSource, /surfaceTheme === "light" \? "bg-\[#fbf7f3\] lg:bg-card" : "bg-card"/);
});

test("Inspector uses focused panel modules for task, agent, and runtime truth", () => {
  const source = readFileSync(path.join(rootDir, "components/mission-control/inspector-panel.tsx"), "utf8");

  assert.match(source, /inspector\/task-panel/);
  assert.match(source, /inspector\/overview-panel/);
  assert.match(source, /inspector\/agent-panel/);
  assert.match(source, /inspector\/runtime-panel/);
  assert.match(source, /buildInspectorTaskSessionView/);
  assert.match(source, /resolvePollingFallbackNotice/);
});
