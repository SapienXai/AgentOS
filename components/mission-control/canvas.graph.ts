import type {
  AgentAccountBadge,
  AgentDetailFocus,
  AgentSurfaceBadge,
  CanvasEdge,
  CanvasNode,
  PersistedNodePositionMap,
  TaskNodeData,
  WorkspaceMenuState,
  WorkspaceTaskCardFilter
} from "@/components/mission-control/canvas-types";
import {
  resolveSurfaceModuleAnchorPosition,
  toAccountTetherNodeId,
  toSurfaceTetherNodeId
} from "@/components/mission-control/canvas.motion";
import {
  resolvePersistedPosition,
  toLegacyPersistedAgentPositionKey,
  toLegacyPersistedTaskPositionKey,
  toPersistedAgentPositionKey,
  toPersistedTaskPositionKey
} from "@/components/mission-control/canvas.persistence";
import {
  buildPendingAgentRecord,
  type PendingAgentProjection
} from "@/components/mission-control/pending-agent-projection";
import { resolveAgentThemeRgb } from "@/components/mission-control/agent-profile-visuals";
import { getSurfaceCatalogEntry } from "@/lib/openclaw/surface-catalog";
import { isSystemOwnedMonitorTask } from "@/lib/openclaw/domains/operation-task-projection";
import { resolveAgentModelLabel } from "@/lib/openclaw/presenters";
import { isWorkspaceManager } from "@/lib/openclaw/domains/workspace-manager";
import {
  getManagerActionRequestId,
  getManagerActions,
  readManagerTaskRequestId,
  type ManagerActionDispatch
} from "@/components/mission-control/workspace-manager-actions";
import type {
  MissionControlSnapshot,
  AgentRecord,
  WorkspaceRecord,
  WorkItemRecord
} from "@/lib/agentos/contracts";

export { isSystemOwnedMonitorTask };
import type { AccountAccessRuleView } from "@/lib/agentos/account-access-policy-types";
import type { AccountLoginTargetView } from "@/lib/agentos/account-login-target-types";

const workspaceGroupWidth = 1200;
const workspaceColumnGap = 1300;
const workspaceHeight = 900;
const workspaceHeaderOffsetY = 118;
const agentGridStartX = 52;
const agentStackOffsetX = 14;
const agentStackPreferredOffsetY = 124;
const agentStackAvailableY = 620;
const taskLaneStartX = 380;
const taskStackColumns = 2;
const taskStackColumnGap = 400;
const taskStackPreferredOffsetY = 142;
const taskStackAvailableY = 650;
const desktopManagerSlots = [
  { x: 400, y: 90, source: "top", target: "bottom" },
  { x: 40, y: 225, source: "left", target: "right" },
  { x: 760, y: 225, source: "right", target: "left" },
  { x: 70, y: 730, source: "bottom", target: "top" },
  { x: 730, y: 730, source: "bottom", target: "top" }
] as const;

export function buildCanvasGraph(
  snapshot: MissionControlSnapshot,
  accountTargets: AccountLoginTargetView[],
  accountAccessRules: AccountAccessRuleView[],
  relativeTimeReferenceMs: number,
  activeWorkspaceId: string | null,
  focusedAgentId: string | null,
  recentCreatedAgentId: string | null,
  selectedNodeId: string | null,
  activeChatAgentId: string | null,
  composerTargetAgentId: string | null,
  isComposerActive: boolean,
  justCreatedTaskIds: string[],
  hiddenRuntimeIds: string[],
  hiddenTaskKeys: string[],
  lockedTaskKeys: string[],
  _onToggleWorkspaceTaskCards: (workspaceId: string) => void,
  onMessageAgent: ((agentId: string) => void) | undefined,
  onCreateTaskAgent: ((agentId: string) => void) | undefined,
  onEditAgent: (agentId: string) => void,
  onDeleteAgent: (agentId: string) => void,
  onFocusAgent: (agentId: string) => void,
  onConfigureAgentModel: ((agentId: string) => void) | undefined,
  onConfigureAgentCapabilities: ((agentId: string, focus: "skills" | "tools") => void) | undefined,
  onOpenAgentContextEngine: ((agentId: string) => void) | undefined,
  onRefresh: (() => Promise<void> | void) | undefined,
  onAgentConnectionMenuOpenChange: ((agentId: string, open: boolean) => void) | undefined,
  onInspectAgentDetail: ((agentId: string, focus: AgentDetailFocus) => void) | undefined,
  onOpenWorkspaceChannels: ((workspaceId?: string, agentId?: string, provider?: string) => void) | undefined,
  onOpenAccounts: ((workspaceId?: string, agentId?: string) => void) | undefined,
  onOpenWorkspaceContextEngine: ((workspaceId: string) => void) | undefined,
  onReplyTask: (task: WorkItemRecord) => void,
  onCopyTaskPrompt: (task: WorkItemRecord) => void,
  onHideTask: (task: WorkItemRecord) => void,
  onToggleTaskLock: (task: WorkItemRecord) => void,
  onAbortTask: (task: WorkItemRecord) => void,
  onInspectTask: TaskNodeData["onInspect"],
  onActiveTaskCardChange: TaskNodeData["onActiveCardChange"],
  onReviewTask: (task: WorkItemRecord) => void,
  pendingCreatedAgents: PendingAgentProjection[],
  agentCreationWarnings: Record<string, string>,
  persistedNodePositions: PersistedNodePositionMap,
  surfaceTheme: "dark" | "light" = "dark",
  workspaceTaskCardFilters: Record<string, WorkspaceTaskCardFilter> = {},
  onWorkspaceTaskCardFilterChange?: (workspaceId: string, filter: WorkspaceTaskCardFilter) => void,
  onCreateWorkspaceAgent?: (workspaceId: string) => void,
  onAddWorkspaceModel?: (workspaceId: string) => void,
  onSelectWorkspaceEntity?: (entityId: string) => void,
  openWorkspaceMenu: WorkspaceMenuState | null = null,
  onWorkspaceMenuChange?: (menu: WorkspaceMenuState | null) => void,
  backgroundActivityVisibility: Record<string, boolean> = {},
  onBackgroundActivityChange?: (workspaceId: string, show: boolean) => void,
  onManagerAction?: (event: ManagerActionDispatch) => void,
  compactManagerCanvas = false
) {
  const safeHiddenRuntimeIds = Array.isArray(hiddenRuntimeIds) ? hiddenRuntimeIds : [];
  const safeHiddenTaskKeys = Array.isArray(hiddenTaskKeys) ? hiddenTaskKeys : [];
  const safeLockedTaskKeys = Array.isArray(lockedTaskKeys) ? lockedTaskKeys : [];
  const focusedAgent = focusedAgentId
    ? snapshot.agents.find((agent) => agent.id === focusedAgentId)
    : null;
  const selectedTask = selectedNodeId
    ? snapshot.tasks.find((task) => task.id === selectedNodeId) ?? null
    : null;
  const selectedTaskAgentId = selectedTask ? resolveTaskOwnerId(selectedTask) : null;
  const isFocusMode = focusedAgent !== null;
  const focusWorkspaceId = focusedAgent?.workspaceId ?? null;
  const visibleWorkspaces = resolveVisibleWorkspaces({
    snapshot,
    activeWorkspaceId,
    focusWorkspaceId,
    isFocusMode,
    pendingCreatedAgents
  });

  const workspaceNodes: CanvasNode[] = [];
  const contentNodes: CanvasNode[] = [];
  const surfaceModuleNodes: CanvasNode[] = [];
  const graphTasks: WorkItemRecord[] = [];
  const suggestionEdges: CanvasEdge[] = [];
  const managerTaskSlots = new Map<string, { source: NonNullable<CanvasEdge["data"]>["managerAnchor"]; target: string }>();
  let rowTopY = 42;
  let rowMaxHeight = 0;
  const liveAgentIds = new Set(snapshot.agents.map((agent) => agent.id));
  const crossAgentTargetIds = snapshot.agents.map((agent) => agent.id);

  visibleWorkspaces.forEach((workspace, workspaceIndex) => {
    const liveWorkspaceAgents = isFocusMode
      ? snapshot.agents.filter(
          (agent) => agent.workspaceId === workspace.id && agent.id === focusedAgentId
        )
      : snapshot.agents.filter((agent) => agent.workspaceId === workspace.id);
    const pendingWorkspaceAgents = isFocusMode
      ? []
      : pendingCreatedAgents
          .filter((agent) => agent.workspaceId === workspace.id && !liveAgentIds.has(agent.id))
          .sort((left, right) => left.createdAt - right.createdAt)
          .map(buildPendingAgentRecord);
    const pendingWorkspaceAgentIds = new Set(pendingWorkspaceAgents.map((agent) => agent.id));
    const pendingWorkspaceAgentWarnings = new Map(
      pendingCreatedAgents
        .filter((agent) => agent.workspaceId === workspace.id && agent.warning)
        .map((agent) => [agent.id, agent.warning ?? ""])
    );
    const workspaceAgents = [...liveWorkspaceAgents, ...pendingWorkspaceAgents];
    const workspaceModelIds = new Set([
      ...(workspace.modelIds ?? []),
      ...workspaceAgents.map((agent) => agent.modelId).filter((modelId): modelId is string => Boolean(modelId))
    ]);
    const workspaceModels = snapshot.models.filter((model) => workspaceModelIds.has(model.id));
    const workspaceTaskRecords = (isFocusMode
      ? snapshot.tasks.filter(
          (task) =>
            resolveTaskWorkspaceId(task, snapshot.agents) === workspace.id &&
            task.primaryAgentId === focusedAgentId
        )
      : snapshot.tasks.filter((task) => resolveTaskWorkspaceId(task, snapshot.agents) === workspace.id)
    );
    const workspaceToggleTasks = isFocusMode
      ? []
      : workspaceTaskRecords.filter(
          (task) => !isSystemOwnedMonitorTask(task) && !safeLockedTaskKeys.includes(task.key)
        );
    const workspaceTaskCardsHidden =
      !isFocusMode &&
      workspaceToggleTasks.length > 0 &&
      workspaceToggleTasks.every((task) =>
        isTaskHidden(task, safeHiddenRuntimeIds, safeHiddenTaskKeys, safeLockedTaskKeys)
      );
    const requestedTaskCardFilter = workspaceTaskCardFilters[workspace.id] ?? "all";
    const taskCardFilter: WorkspaceTaskCardFilter = workspaceTaskCardsHidden
      ? "hidden"
      : requestedTaskCardFilter;
    const visibleWorkspaceTasks = isFocusMode
      ? workspaceTaskRecords
      : workspaceTaskRecords.filter(
          (task) => !isTaskHidden(task, safeHiddenRuntimeIds, safeHiddenTaskKeys, safeLockedTaskKeys)
        );
    const showBackgroundActivity = backgroundActivityVisibility[workspace.id] === true;
    const workspaceTasks = filterWorkspaceTasksForCanvas(visibleWorkspaceTasks, isFocusMode ? "all" : taskCardFilter, showBackgroundActivity);
    const manager = !isFocusMode && onManagerAction ? liveWorkspaceAgents.find(isWorkspaceManager) : undefined;
    const compact = Boolean(manager && compactManagerCanvas);
    const groupWidth = compact ? 340 : workspaceGroupWidth;
    const workLaneTop = manager ? (compact ? 1230 : 920) : workspaceHeaderOffsetY + 10;
    const managerSlots = new Map<string, { x: number; y: number }>();
    const workspaceColumn = workspaceIndex % 2;
    const groupX = workspaceColumn * workspaceColumnGap + 44;
    const groupY = rowTopY;
    const agentStackOffsetY = resolveStackOffset(workspaceAgents.length, agentStackPreferredOffsetY, agentStackAvailableY);
    const taskStackRows = Math.ceil(workspaceTasks.length / (compact ? 1 : taskStackColumns));
    const taskStackOffsetY = manager ? 152 : resolveStackOffset(taskStackRows, taskStackPreferredOffsetY, taskStackAvailableY);
    let taskStackIndex = 0;

    workspaceAgents.forEach((agent, agentIndex) => {
      const agentThemeRgb = resolveAgentThemeRgb(agent.id, agent.name, agent.identity.theme);
      const scopedAgentTasks = workspaceTasks
        .filter((task) => resolveTaskOwnerId(task) === agent.id)
        .sort((left, right) => manager
          ? managerTaskOrder(left) - managerTaskOrder(right) || left.key.localeCompare(right.key)
          : (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
      const isManager = manager?.id === agent.id;
      const agentX = groupX + (isManager ? (groupWidth - 272) / 2 : agentGridStartX + (agentIndex % 3) * agentStackOffsetX);
      const agentY = groupY + (isManager ? (compact ? 75 : 269) :
        workspaceHeaderOffsetY + agentIndex * agentStackOffsetY + (manager ? workLaneTop : 0));
      const isComposerHighlightedAgent = isComposerActive && composerTargetAgentId === agent.id;
      const isAgentChatOpen = activeChatAgentId === agent.id;
      const agentInboxItems = (snapshot.agentInbox ?? []).filter((item) => item.agentId === agent.id);
      const isPendingCreation = pendingWorkspaceAgentIds.has(agent.id);
      const creationWarning = agentCreationWarnings[agent.id] ?? pendingWorkspaceAgentWarnings.get(agent.id) ?? null;
      const surfaceBadges = buildAgentSurfaceBadges(snapshot, workspace, agent);
      const accountBadges = buildAgentAccountBadges(accountTargets, accountAccessRules, workspace, agent);
      const connectedBadgeCount = surfaceBadges.length + accountBadges.length;
      const suggestions = isManager ? getManagerActions(agent.id, workspaceTaskRecords, connectedBadgeCount > 0) : [];
      const suggestionRequestIds = new Set(suggestions.map((action) => getManagerActionRequestId(agent.id, action)));
      const agentTasks = scopedAgentTasks.filter((task) => {
        const requestId = isManager ? readManagerTaskRequestId(task) : null;
        return !requestId || task.status !== "completed" || task.id === selectedNodeId || suggestionRequestIds.has(requestId);
      });
      const agentOperatorTasks = agentTasks.filter((task) => !isSystemOwnedMonitorTask(task));
      const hasJustCreatedTask = agentOperatorTasks.some((task) => justCreatedTaskIds.includes(task.id));
      const isTaskFocusedAgent = selectedTaskAgentId === agent.id || hasJustCreatedTask;
      const activeTaskCount = agentOperatorTasks.filter((task) => isLiveTask(task)).length;
      const activeTaskTitle = agentOperatorTasks.find((task) => task.status === "running")?.title ??
        agentOperatorTasks.find((task) => isLiveTask(task))?.title;
      const modelLabel = resolveAgentModelLabel(agent.modelId, snapshot.models);
      const agentPosition = resolvePersistedPosition(
        toPersistedAgentPositionKey(agent),
        { x: agentX, y: agentY },
        persistedNodePositions,
        toLegacyPersistedAgentPositionKey(agent.id)
      );

      contentNodes.push({
        id: agent.id,
        type: "agent",
        draggable: true,
        position: agentPosition,
        zIndex:
          recentCreatedAgentId === agent.id
            ? 58
            : isComposerHighlightedAgent
              ? 55
              : isTaskFocusedAgent
                ? 48
                : activeTaskCount > 0
                  ? 24 + agentIndex
                  : 10 + agentIndex,
        selected: false,
        data: {
          agent,
          surfaceTheme,
          emphasis: isFocusMode ? true : !activeWorkspaceId || activeWorkspaceId === workspace.id,
          focused: focusedAgentId === agent.id,
          pendingCreation: isPendingCreation,
          creationWarning,
          composerFocused: isComposerHighlightedAgent,
          taskFocused: isTaskFocusedAgent,
          creationPulse: recentCreatedAgentId === agent.id,
          activeTaskCount,
          activeTaskTitle,
          backgroundTasks: workspaceTaskRecords.filter((task) => isSystemOwnedMonitorTask(task) && resolveTaskOwnerId(task) === agent.id),
          onInspectBackgroundTask: isPendingCreation ? undefined : onInspectTask,
          onReviewBackgroundTask: isPendingCreation ? undefined : onReviewTask,
          chatOpen: isAgentChatOpen,
          agentInboxItems,
          crossAgentTargetIds,
          relativeTimeReferenceMs,
          modelLabel,
          surfaceBadges,
          accountBadges,
          onMessage: isPendingCreation ? undefined : onMessageAgent,
          onCreateTask: isPendingCreation ? undefined : onCreateTaskAgent,
          onEdit: isPendingCreation ? undefined : onEditAgent,
          onDelete: isPendingCreation ? undefined : onDeleteAgent,
          onFocus: isPendingCreation ? undefined : onFocusAgent,
          onConfigureModel: isPendingCreation ? undefined : onConfigureAgentModel,
          onConfigureCapabilities: isPendingCreation ? undefined : onConfigureAgentCapabilities,
          onOpenContextEngine: isPendingCreation ? undefined : onOpenAgentContextEngine,
          onRefresh: isPendingCreation ? undefined : onRefresh,
          onConnectionMenuOpenChange: isPendingCreation ? undefined : onAgentConnectionMenuOpenChange,
          onInspect: isPendingCreation ? undefined : onInspectAgentDetail,
          onOpenWorkspaceChannels: isPendingCreation ? undefined : onOpenWorkspaceChannels,
          onOpenAccounts: isPendingCreation ? undefined : onOpenAccounts
        }
      });

      if (isManager && onManagerAction) {
        suggestions.forEach((action, index) => {
          const slot = compact
            ? { x: 16, y: 550 + index * 128, source: "bottom" as const, target: "top" }
            : desktopManagerSlots[index];
          const requestId = getManagerActionRequestId(agent.id, action);
          const existing = agentTasks.find((task) => readManagerTaskRequestId(task) === requestId);
          const submitted = workspaceTaskRecords.some((task) => readManagerTaskRequestId(task) === requestId);
          if (existing) {
            managerSlots.set(existing.id, slot);
            managerTaskSlots.set(existing.id, slot);
            return;
          }
          if (submitted) return;
          const nodeId = `${requestId}:suggestion`;
          contentNodes.push({
            id: nodeId,
            type: "manager-action",
            draggable: false,
            selectable: false,
            focusable: false,
            position: { x: groupX + slot.x, y: groupY + slot.y },
            style: { width: compact ? 308 : 400 },
            zIndex: 15,
            data: { action, agentId: agent.id, workspaceId: workspace.id, disabled: snapshot.mode !== "live" || agent.status === "offline", onRequest: onManagerAction }
          });
          suggestionEdges.push({
            id: `edge:${nodeId}`,
            type: "simplebezier",
            source: agent.id,
            target: nodeId,
            sourceHandle: "source-right",
            targetHandle: `target-${slot.target}`,
            animated: false,
            zIndex: 4,
            style: { strokeWidth: 2.5 },
            data: { agentThemeRgb, managerAnchor: slot.source }
          });
        });
      }

      surfaceBadges.forEach((surfaceBadge, surfaceIndex) => {
        surfaceModuleNodes.push({
          id: toSurfaceTetherNodeId(agent, surfaceBadge.provider),
          type: "surface-module",
          draggable: false,
          selectable: false,
          width: 64,
          height: 64,
          position: resolveSurfaceModuleAnchorPosition(agentPosition, surfaceIndex, connectedBadgeCount),
          zIndex: isComposerHighlightedAgent ? 55 : isTaskFocusedAgent ? 48 : 18,
          selected: false,
          data: {
            agent,
            emphasis: isFocusMode ? true : !activeWorkspaceId || activeWorkspaceId === workspace.id,
            provider: surfaceBadge.provider,
            variant: "surface",
            label: surfaceBadge.label,
            anchorIndex: surfaceIndex + 1,
            anchorCount: connectedBadgeCount + 1,
            surfaceCount: surfaceBadge.count,
            surfaceNames: surfaceBadge.surfaceNames ?? [],
            roleLabel: surfaceBadge.roleLabel,
            roleTone: surfaceBadge.roleTone ?? "primary",
            accentColor: surfaceBadge.accentColor ?? null,
            onClick: () => onOpenWorkspaceChannels?.(workspace.id, agent.id, surfaceBadge.provider)
          }
        });
      });

      accountBadges.forEach((accountBadge, accountIndex) => {
        const anchorIndex = surfaceBadges.length + accountIndex;

        surfaceModuleNodes.push({
          id: toAccountTetherNodeId(agent, accountBadge.id),
          type: "surface-module",
          draggable: false,
          selectable: false,
          width: 64,
          height: 64,
          position: resolveSurfaceModuleAnchorPosition(agentPosition, anchorIndex, connectedBadgeCount),
          zIndex: isComposerHighlightedAgent ? 55 : isTaskFocusedAgent ? 48 : 18,
          selected: false,
          data: {
            agent,
            emphasis: isFocusMode ? true : !activeWorkspaceId || activeWorkspaceId === workspace.id,
            variant: "account",
            label: accountBadge.serviceName,
            anchorIndex: anchorIndex + 1,
            anchorCount: connectedBadgeCount + 1,
            surfaceCount: accountBadge.count,
            surfaceNames: accountBadge.accountNames ?? [],
            roleLabel: accountBadge.roleLabel,
            roleTone: "delegate",
            accentColor: accountBadge.accentColor ?? null,
            accountId: accountBadge.id,
            accountServiceId: accountBadge.serviceId,
            accountServiceName: accountBadge.serviceName,
            accountPrimaryDomain: accountBadge.primaryDomain,
            accountBrowserProfileName: accountBadge.browserProfileName
          }
        });
      });

      graphTasks.push(...agentTasks);

      agentTasks.forEach((task) => {
        const slot = managerSlots.get(task.id);
        const stackIndex = taskStackIndex;
        if (!slot) taskStackIndex++;
        const stackColumn = compact ? 0 : stackIndex % taskStackColumns;
        const stackRow = Math.floor(stackIndex / (compact ? 1 : taskStackColumns));
        const taskX = groupX + (slot?.x ?? (compact ? 16 : taskLaneStartX + stackColumn * taskStackColumnGap));
        const taskY = groupY + (slot?.y ?? workLaneTop + stackRow * taskStackOffsetY);
        const bootstrapStage = typeof task.metadata.bootstrapStage === "string" ? task.metadata.bootstrapStage : null;
        const isBootstrapTask =
          bootstrapStage === "submitting" ||
          bootstrapStage === "admission-unknown" ||
          bootstrapStage === "accepted" ||
          bootstrapStage === "waiting-for-heartbeat" ||
          bootstrapStage === "waiting-for-runtime" ||
          bootstrapStage === "runtime-observed";
        const isJustCreatedTask = justCreatedTaskIds.includes(task.id);

        contentNodes.push({
          id: task.id,
          type: "task",
          draggable: !manager,
          selectable: true,
          position: manager ? { x: taskX, y: taskY } : resolvePersistedPosition(
            toPersistedTaskPositionKey(task),
            { x: taskX, y: taskY },
            persistedNodePositions,
            toLegacyPersistedTaskPositionKey(task.id)
          ),
          zIndex: isBootstrapTask ? 80 + stackIndex : isJustCreatedTask ? 60 + stackIndex : 30 + stackIndex,
          selected: false,
          data: {
            task,
            managerSlot: Boolean(slot),
            workspaceManagedPosition: Boolean(manager),
            employee: agent,
            surfaceTheme,
            agentThemeRgb,
            workspacePath: workspace.path,
            emphasis: isFocusMode ? true : !activeWorkspaceId || activeWorkspaceId === workspace.id,
            relativeTimeReferenceMs,
            pendingCreation: isBootstrapTask,
            justCreated: isJustCreatedTask,
            locked: safeLockedTaskKeys.includes(task.key),
            onReply: onReplyTask,
            onCopyPrompt: onCopyTaskPrompt,
            onHide: onHideTask,
            onToggleLock: onToggleTaskLock,
            onAbortTask,
            onRefresh,
            onInspect: onInspectTask,
            onActiveCardChange: onActiveTaskCardChange,
            onReviewTask,
            onConnectAccounts: isManager && onOpenAccounts && readManagerTaskRequestId(task)?.endsWith(":connect")
              ? () => onOpenAccounts(workspace.id, agent.id)
              : undefined
          }
        });
      });

    });

    if (!isFocusMode) {
      const groupHeight = manager
        ? Math.max(compact ? 1200 : 875, taskStackIndex > 0 || workspaceAgents.length > 1
          ? (compact ? 1430 : 1100) + Math.max(taskStackIndex, workspaceAgents.length - 1) * 128 : 0)
        : workspaceHeight;
      workspaceNodes.push({
        id: workspace.id,
        type: "workspace",
        draggable: false,
        position: { x: groupX, y: groupY },
        zIndex: 0,
        style: {
          width: groupWidth,
          height: groupHeight,
          cursor: "default"
        },
        selectable: true,
        selected: false,
        data: {
          workspace,
          managerCanvas: Boolean(manager),
          surfaceTheme,
          emphasis: !activeWorkspaceId || activeWorkspaceId === workspace.id,
          taskCardCount: workspaceToggleTasks.length,
          activeTaskCardCount: workspaceToggleTasks.filter(isActiveTaskForCanvas).length,
          taskCardsHidden: workspaceTaskCardsHidden,
          taskCardFilter,
          showBackgroundActivity,
          onBackgroundActivityChange: onBackgroundActivityChange ? (show) => onBackgroundActivityChange(workspace.id, show) : undefined,
          agents: workspaceAgents,
          models: workspaceModels,
          openMenu: openWorkspaceMenu,
          onMenuChange: onWorkspaceMenuChange,
          onOpenWorkspaceContextEngine,
          onCreateAgent: onCreateWorkspaceAgent,
          onAddModel: onAddWorkspaceModel,
          onSelectEntity: onSelectWorkspaceEntity,
          onTaskCardFilterChange:
            onWorkspaceTaskCardFilterChange
              ? (filter) => onWorkspaceTaskCardFilterChange(workspace.id, filter)
              : undefined
        }
      });

      rowMaxHeight = Math.max(rowMaxHeight, groupHeight);

      if (workspaceColumn === 1 || workspaceIndex === visibleWorkspaces.length - 1) {
        rowTopY += rowMaxHeight + 80;
        rowMaxHeight = 0;
      }
    }
  });

  const nodes: CanvasNode[] = [...workspaceNodes, ...contentNodes, ...surfaceModuleNodes];
  return {
    nodes,
    edges: [
      ...buildEdgesForNodes(
        graphTasks,
        nodes,
        selectedNodeId,
        justCreatedTaskIds,
        composerTargetAgentId,
        isComposerActive,
        managerTaskSlots
      ),
      ...buildSurfaceTetherEdges(nodes, composerTargetAgentId, isComposerActive),
      ...suggestionEdges
    ]
  };
}

function managerTaskOrder(task: WorkItemRecord) {
  const submittedAt = task.metadata.dispatchSubmittedAt;
  return typeof submittedAt === "string" ? Date.parse(submittedAt) || 0 : 0;
}

function resolveVisibleWorkspaces(input: {
  snapshot: MissionControlSnapshot;
  activeWorkspaceId: string | null;
  focusWorkspaceId: string | null;
  isFocusMode: boolean;
  pendingCreatedAgents: PendingAgentProjection[];
}): WorkspaceRecord[] {
  if (input.isFocusMode) {
    return input.snapshot.workspaces.filter((workspace) => workspace.id === input.focusWorkspaceId);
  }

  if (!input.activeWorkspaceId) {
    return [...input.snapshot.workspaces].sort(
      (left, right) => right.activeRuntimeIds.length - left.activeRuntimeIds.length
    );
  }

  const liveWorkspaces = input.snapshot.workspaces.filter((workspace) => workspace.id === input.activeWorkspaceId);

  if (liveWorkspaces.length > 0) {
    return liveWorkspaces;
  }

  const pendingWorkspaceAgents = input.pendingCreatedAgents.filter(
    (agent) => agent.workspaceId === input.activeWorkspaceId
  );

  if (pendingWorkspaceAgents.length === 0) {
    return [];
  }

  return [buildPendingWorkspaceRecord(input.activeWorkspaceId, pendingWorkspaceAgents)];
}

function buildPendingWorkspaceRecord(workspaceId: string, pendingAgents: PendingAgentProjection[]): WorkspaceRecord {
  const firstAgent = pendingAgents[0];
  const workspacePath = firstAgent?.workspacePath ?? "";
  const workspaceName =
    firstAgent?.workspaceName ??
    readPathBasename(workspacePath) ??
    workspaceId;

  return {
    id: workspaceId,
    name: workspaceName,
    slug: workspaceId,
    path: workspacePath,
    kind: "workspace",
    agentIds: pendingAgents.map((agent) => agent.id),
    modelIds: pendingAgents.map((agent) => agent.modelId).filter(Boolean),
    activeRuntimeIds: [],
    totalSessions: 0,
    health: "standby",
    bootstrap: {
      template: null,
      sourceMode: null,
      agentTemplate: null,
      coreFiles: [],
      optionalFiles: [],
      folders: [],
      projectShell: [],
      localSkillIds: []
    },
    capabilities: {
      skills: [],
      tools: [],
      workspaceOnlyAgentCount: pendingAgents.filter((agent) => agent.policy.fileAccess === "workspace-only").length
    },
    channels: []
  };
}

function readPathBasename(value: string) {
  const normalized = value.trim().replace(/\/+$/g, "");

  if (!normalized) {
    return null;
  }

  return normalized.split("/").pop() || null;
}

export function buildEdgesForNodes(
  tasks: WorkItemRecord[],
  nodes: CanvasNode[],
  selectedNodeId: string | null,
  justCreatedTaskIds: string[],
  composerTargetAgentId: string | null,
  isComposerActive: boolean,
  managerTaskSlots: ReadonlyMap<string, { source: NonNullable<CanvasEdge["data"]>["managerAnchor"]; target: string }> = new Map()
) {
  const edges: CanvasEdge[] = [];
  const nodesById = new Map(nodes.map((node) => [node.id, node]));

  for (const task of tasks) {
    const ownerAgentId = resolveTaskOwnerId(task);

    if (!ownerAgentId) {
      continue;
    }

    const source = nodesById.get(ownerAgentId);
    const target = nodesById.get(task.id);

    if (!source || source.type !== "agent" || !target) {
      continue;
    }

    const slot = managerTaskSlots.get(task.id);
    edges.push({
      id: `edge:${ownerAgentId}:${task.id}`,
      source: ownerAgentId,
      target: task.id,
      sourceHandle: "source-right",
      targetHandle: `target-${slot?.target ?? "left"}`,
      type: "simplebezier",
      zIndex: 4,
      animated: task.status === "running" && task.liveRunCount > 0,
      data: {
        taskConnection: true,
        managerAnchor: slot?.source,
        composerFocused: !slot && isComposerActive && ownerAgentId === composerTargetAgentId,
        taskFocused: !slot && (task.id === selectedNodeId || justCreatedTaskIds.includes(task.id)),
        agentThemeRgb: resolveAgentThemeRgb(source.data.agent.id, source.data.agent.name, source.data.agent.identity.theme)
      },
      style: {
        strokeWidth:
          isLiveTask(task) && isComposerActive && ownerAgentId === composerTargetAgentId
            ? 3.05
            : isLiveTask(task)
              ? 2.95
              : task.id === selectedNodeId || justCreatedTaskIds.includes(task.id)
                ? 2.82
                : isComposerActive && ownerAgentId === composerTargetAgentId
                  ? 2.8
                  : 2.25
      }
    });
  }

  return edges;
}

export function buildSurfaceTetherEdges(
  nodes: CanvasNode[],
  composerTargetAgentId: string | null,
  isComposerActive: boolean
) {
  const edges: CanvasEdge[] = [];
  const nodesById = new Map(nodes.map((node) => [node.id, node]));

  for (const node of nodes) {
    if (node.type !== "surface-module") {
      continue;
    }

    const sourceAgentId = node.data.agent.id;
    const source = nodesById.get(sourceAgentId);
    const target = nodesById.get(node.id);

    if (!source || !target) {
      continue;
    }

    edges.push({
      id: `edge:${sourceAgentId}:${node.id}`,
      source: sourceAgentId,
      target: node.id,
      sourceHandle: "source-surface",
      targetHandle: node.data.variant === "add" ? "target-surface-action" : "target-surface",
      type: "simplebezier",
      zIndex: 8,
      animated: false,
      data: {
        surfaceTether: true,
        surfaceAccentColor: node.data.accentColor ?? null,
        composerFocused: isComposerActive && composerTargetAgentId === sourceAgentId
      },
      style: {
        strokeWidth: isComposerActive && composerTargetAgentId === sourceAgentId ? 2.2 : 1.95
      }
    });
  }

  return edges;
}

export function isTaskHidden(
  task: WorkItemRecord,
  hiddenRuntimeIds: string[],
  hiddenTaskKeys: string[],
  lockedTaskKeys: string[]
) {
  const safeHiddenRuntimeIds = Array.isArray(hiddenRuntimeIds) ? hiddenRuntimeIds : [];
  const safeHiddenTaskKeys = Array.isArray(hiddenTaskKeys) ? hiddenTaskKeys : [];
  const safeLockedTaskKeys = Array.isArray(lockedTaskKeys) ? lockedTaskKeys : [];

  if (safeLockedTaskKeys.includes(task.key)) {
    return false;
  }

  if (safeHiddenTaskKeys.includes(task.key)) {
    return true;
  }

  if (task.runtimeIds.length === 0) {
    return false;
  }

  return task.runtimeIds.every((runtimeId) => safeHiddenRuntimeIds.includes(runtimeId));
}

export function resolveTaskOwnerId(task: WorkItemRecord) {
  return task.primaryAgentId || task.agentIds[0] || null;
}

export function resolveTaskWorkspaceId(task: WorkItemRecord, agents: AgentRecord[]) {
  if (task.workspaceId?.trim()) {
    return task.workspaceId;
  }

  const taskAgentIds = [task.primaryAgentId, ...task.agentIds].filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0
  );

  for (const agentId of taskAgentIds) {
    const workspaceId = agents.find((agent) => agent.id === agentId)?.workspaceId;

    if (workspaceId) {
      return workspaceId;
    }
  }

  return null;
}

export function isLiveTask(task: WorkItemRecord) {
  return task.status === "queued" || task.status === "running";
}

/**
 * Canvas "Active Runs" includes work that is executing, scheduled to execute,
 * or blocked on an operator decision. Terminal and passive records stay out.
 */
export function isActiveTaskForCanvas(task: WorkItemRecord) {
  return task.status === "queued" || task.status === "running" || task.status === "stalled";
}

export function filterWorkspaceTasksForCanvas(
  tasks: WorkItemRecord[],
  filter: WorkspaceTaskCardFilter,
  showBackgroundActivity = false
) {
  const monitorTasks = showBackgroundActivity ? tasks.filter(isSystemOwnedMonitorTask) : [];
  const operatorTasks = tasks.filter((task) => !isSystemOwnedMonitorTask(task));
  if (filter === "hidden") return monitorTasks;
  if (filter === "active") return [...operatorTasks.filter(isActiveTaskForCanvas), ...monitorTasks];
  return [...operatorTasks, ...monitorTasks];
}

function resolveStackOffset(itemCount: number, preferredOffset: number, availableSpan: number) {
  if (itemCount <= 1) return 0;
  return Math.min(preferredOffset, availableSpan / (itemCount - 1));
}

export function buildAgentSurfaceBadges(
  snapshot: MissionControlSnapshot,
  _workspace: MissionControlSnapshot["workspaces"][number],
  agent: AgentRecord
) {
  const summary = snapshot.nativeChannelRouteBadges?.[agent.id];
  if (!summary) return [];

  return summary.providers
    .map(({ provider, routeCount }) => {
      const catalogEntry = getSurfaceCatalogEntry(provider);
      const roleLabel = `${catalogEntry.label} · ${routeCount} ${routeCount === 1 ? "route" : "routes"}`;

      return {
        provider,
        label: catalogEntry.label,
        count: routeCount,
        roleLabel,
        roleTone: "owner" as const,
        accentColor: catalogEntry.accentColor ?? null,
        surfaceNames: []
      } satisfies AgentSurfaceBadge;
    })
    .sort((left, right) => left.label.localeCompare(right.label));
}

export function buildAgentAccountBadges(
  accountTargets: AccountLoginTargetView[],
  accessRules: AccountAccessRuleView[],
  workspace: MissionControlSnapshot["workspaces"][number],
  agent: AgentRecord
) {
  const targetsById = new Map(
    accountTargets
      .filter((target) => target.workspaceId === workspace.id)
      .map((target) => [target.id, target])
  );
  const summaries = new Map<
    string,
    {
      targetIds: Set<string>;
      accountNames: Set<string>;
      serviceId: string;
      serviceName: string;
      primaryDomain: string;
      browserProfileName: string;
    }
  >();

  for (const rule of accessRules) {
    if (
      rule.workspaceId !== workspace.id ||
      rule.agentId !== agent.id ||
      rule.permission !== "use_browser_profile"
    ) {
      continue;
    }

    const target = targetsById.get(rule.targetId);
    if (!target) {
      continue;
    }

    const key = target.serviceId || target.primaryDomain || target.id;
    const current =
      summaries.get(key) ?? {
        targetIds: new Set<string>(),
        accountNames: new Set<string>(),
        serviceId: target.serviceId,
        serviceName: target.serviceName,
        primaryDomain: target.primaryDomain,
        browserProfileName: target.browserProfileName
      };

    current.targetIds.add(target.id);
    current.accountNames.add(`${target.serviceName} · ${target.browserProfileName}`);
    summaries.set(key, current);
  }

  return Array.from(summaries.entries())
    .map(([id, summary]) => ({
      id,
      serviceId: summary.serviceId,
      serviceName: summary.serviceName,
      primaryDomain: summary.primaryDomain,
      browserProfileName: summary.browserProfileName,
      count: summary.targetIds.size,
      roleLabel: `Can use ${summary.serviceName} via ${summary.browserProfileName}`,
      accentColor: resolveAccountBadgeAccentColor(summary.serviceId, summary.primaryDomain),
      accountNames: Array.from(summary.accountNames).sort((left, right) => left.localeCompare(right))
    }) satisfies AgentAccountBadge)
    .sort((left, right) => left.serviceName.localeCompare(right.serviceName));
}

function resolveAccountBadgeAccentColor(serviceId: string, primaryDomain: string) {
  const key = `${serviceId} ${primaryDomain}`.toLowerCase();

  if (key.includes("product-hunt") || key.includes("producthunt")) {
    return "#da552f";
  }

  if (key.includes("gmail") || key.includes("google")) {
    return "#ea4335";
  }

  if (key.includes("x-twitter") || key.includes("x.com") || key.includes("twitter")) {
    return "#ffffff";
  }

  if (key.includes("github")) {
    return "#f5f5f5";
  }

  if (key.includes("discord")) {
    return "#5865f2";
  }

  if (key.includes("telegram")) {
    return "#26a5e4";
  }

  return "#facc15";
}
