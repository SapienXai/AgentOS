import type {
  AgentAccountBadge,
  AgentDetailFocus,
  AgentSurfaceBadge,
  CanvasEdge,
  CanvasNode,
  PersistedNodePosition,
  PersistedNodePositionMap,
  TaskNodeData,
  WorkspaceMenuState,
  WorkspaceTaskCardFilter
} from "@/components/mission-control/canvas-types";
import {
  resolveSurfaceModuleAnchorPosition,
  toAccountTetherNodeId,
  toSurfaceActionNodeId,
  toSurfaceTetherNodeId
} from "@/components/mission-control/canvas.motion";
import { attachedAutomationPosition, automationRowHeight, layoutOwnerTasks } from "@/components/mission-control/canvas.layout";
import {
  resolvePersistedPosition,
  toAttachedAutomationPositionKey,
  toLegacyPersistedAgentPositionKey,
  toLegacyPersistedTaskPositionKey,
  toPersistedAgentPositionKey,
  toPersistedManagerSetupPositionKey,
  toPersistedTaskPositionKey
} from "@/components/mission-control/canvas.persistence";
import {
  buildPendingAgentRecord,
  type PendingAgentProjection
} from "@/components/mission-control/pending-agent-projection";
import { resolveAgentThemeRgb } from "@/components/mission-control/agent-profile-visuals";
import { isBrowserToolDenied, type ChromeConnectionStatus } from "@/lib/openclaw/browser-profile-types";
import { getSurfaceCatalogEntry } from "@/lib/openclaw/surface-catalog";
import { isSystemOwnedMonitorTask } from "@/lib/openclaw/domains/operation-task-projection";
import { formatAgentDisplayName, resolveAgentModelLabel } from "@/lib/openclaw/presenters";
import { isWorkspaceManager } from "@/lib/openclaw/domains/workspace-manager";
import {
  managerSetupTopics,
  type ManagerSetupRequest
} from "@/components/mission-control/workspace-manager-actions";
import type {
  MissionControlSnapshot,
  AgentRecord,
  WorkspaceRecord,
  WorkItemRecord
} from "@/lib/agentos/contracts";

import { isLiveTask } from "./task-node-status";
export { isSystemOwnedMonitorTask, isLiveTask };
import type { AccountAccessRuleView } from "@/lib/agentos/account-access-policy-types";
import type { AccountLoginTargetView } from "@/lib/agentos/account-login-target-types";
import type { SecureBrowserAccountView } from "@/components/operations/accounts/secure-browser-connect-client";
import type { AutomationCard } from "@/lib/agentos/operations/types";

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
const desktopManagerTopicWidth = 244;
const compactManagerTopicWidth = 212;
const managerTopicStep = 76;
export const compactManagerWidth = 560;
const agentCardWidth = 272;
// Leave room for the neighboring card's app connections and a little breathing room.
const employeeColumnGap = 440;
const taskColumnWidth = agentCardWidth + 32 + 92 + 400 + 56;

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
  onManagerSetup?: (event: ManagerSetupRequest) => void,
  compactManagerCanvas = false,
  secureBrowserAccounts: readonly SecureBrowserAccountView[] = [],
  chromeStatus: ChromeConnectionStatus | null = null,
  onOpenAutomation?: (card: AutomationCard) => void,
  tablet = false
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
  let rowTopY = 42;
  let rowMaxHeight = 0;
  const liveAgentsById = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  const automationsByAgent = new Map<string, Map<string, AutomationCard>>();
  const representedTasks = new Set<string>();
  if (onOpenAutomation && snapshot.mode === "live") {
    for (const task of snapshot.tasks) {
      const card = task.metadata?.automationCard as AutomationCard | undefined;
      if (task.metadata?.source !== "openclaw-cron" || !card?.agentId || !card.id) continue;
      const owner = liveAgentsById.get(card.agentId);
      if (!owner || (card.workspaceId && card.workspaceId !== owner.workspaceId)) continue;
      const cards = automationsByAgent.get(card.agentId) ?? new Map<string, AutomationCard>();
      const previous = cards.get(card.id);
      cards.set(card.id, previous?.status === "running" ? previous : {
        ...card, status: task.status === "running" ? "running" : card.status
      });
      automationsByAgent.set(card.agentId, cards);
      representedTasks.add(task.id);
    }
  }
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
          .filter((agent) => agent.workspaceId === workspace.id && !liveAgentsById.has(agent.id))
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
    ).filter((task) => !representedTasks.has(task.id));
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
    const manager = !isFocusMode && onManagerSetup ? liveWorkspaceAgents.find(isWorkspaceManager) : undefined;
    const compact = compactManagerCanvas && !isFocusMode;
    const wideRoster = !compact && !manager && !isFocusMode && visibleWorkspaces.length === 1 && workspaceAgents.length >= 4;
    const baseGroupWidth = wideRoster ? (tablet ? 840 : 1592) : compact ? (manager ? compactManagerWidth : 400) : workspaceGroupWidth;
    const useEmployeeRow = Boolean(manager && visibleWorkspaces.length === 1);
    const taskCounts = new Map<string, number>();
    for (const task of workspaceTasks) {
      const owner = resolveTaskOwnerId(task);
      if (owner) taskCounts.set(owner, (taskCounts.get(owner) ?? 0) + 1);
    }
    const columnWidth = (id: string) => taskCounts.has(id) ? taskColumnWidth : employeeColumnGap;
    const managerAutomations = manager ? automationsByAgent.get(manager.id)?.size ?? 0 : 0;
    const employeeAutomationRows = !isFocusMode ? Math.max(0, ...workspaceAgents.map((agent) =>
      agent.id === manager?.id ? 0 : automationsByAgent.get(agent.id)?.size ?? 0
    )) : 0;
    const gridTop = manager
      ? Math.max((compact ? 665 : 785) + Math.max(0, managerAutomations - 1) * automationRowHeight,
          employeeAutomationRows > 0 ? 269 + attachedAutomationPosition(employeeAutomationRows).y + 32 : 0)
      : workspaceHeaderOffsetY + 10;
    const workspaceColumn = workspaceIndex % 2;
    const groupX = workspaceColumn * workspaceColumnGap + 44;
    const groupY = rowTopY;
    const managerDefaultPosition = {
      x: groupX + (compact ? 274 : (baseGroupWidth - agentCardWidth) / 2),
      y: groupY + (compact ? 106 : 269)
    };
    const savedAgentPositions = new Map<string, PersistedNodePosition>();
    const legacyStep = resolveStackOffset(workspaceAgents.length, agentStackPreferredOffsetY, agentStackAvailableY);
    for (const [index, agent] of workspaceAgents.entries()) {
      const savedPosition = persistedNodePositions[toPersistedAgentPositionKey(agent)] ??
        persistedNodePositions[toLegacyPersistedAgentPositionKey(agent.id)];
      // Migrate only exact positions from the old automatic stack.
      if (!manager && !isFocusMode && savedPosition?.x === groupX + agentGridStartX + (index % 3) * agentStackOffsetX &&
          savedPosition.y === groupY + workspaceHeaderOffsetY + index * legacyStep) continue;
      if (savedPosition) savedAgentPositions.set(agent.id, savedPosition);
    }
    const savedManagerPosition = manager ? savedAgentPositions.get(manager.id) : undefined;
    // The former compact layout stored this automatic position as if it were dragged.
    const managerPosition = savedManagerPosition && !(compact &&
      savedManagerPosition.x === groupX + 34 && savedManagerPosition.y === groupY + 75)
      ? savedManagerPosition : managerDefaultPosition;
    // Older versions persisted automatic employee slots. Keep their order when
    // a new task needs a column, without snapping freely positioned employees.
    if (manager && useEmployeeRow) {
      let previousId = manager.id;
      let previousX = managerPosition.x;
      let nextX = previousX;
      const row = [...savedAgentPositions].filter(([id, point]) => id !== manager.id &&
        point.y === managerPosition.y && point.x > managerPosition.x).sort((a, b) => a[1].x - b[1].x);
      const aligned = new Map<string, PersistedNodePosition>();
      for (const [id, point] of row) {
        const oldGap = point.x - previousX;
        if (oldGap !== employeeColumnGap && oldGap !== taskColumnWidth) break;
        nextX += columnWidth(previousId);
        aligned.set(id, { x: nextX, y: point.y });
        previousX = point.x;
        previousId = id;
      }
      const obstructed = [...savedAgentPositions].some(([id, point]) =>
        id !== manager.id && !aligned.has(id) && Math.abs(point.y - managerPosition.y) < 480 &&
        [...aligned.values()].some(slot => Math.abs(point.x - slot.x) < agentCardWidth + 128));
      if (!obstructed) aligned.forEach((point, id) => savedAgentPositions.set(id, point));
    }
    const occupiedAgentPositions = Array.from(savedAgentPositions.values());
    let nextEmployeeX = managerPosition.x + columnWidth(manager?.id ?? "");
    let groupWidth = baseGroupWidth;
    const gridStep = taskCounts.size ? taskColumnWidth : 398;
    const columns = compact ? 1 : taskCounts.size ? Math.max(1, Math.floor((baseGroupWidth + 112) / gridStep)) : wideRoster ? (tablet ? 2 : 4) : 3;
    const rowHeight = Math.max((compact ? 780 : 530) + employeeAutomationRows * automationRowHeight,
      ...Array.from(taskCounts.values(), count => count * 162 + 24));
    let slot = 0;
    let workLaneTop = gridTop;
    const automaticPositions = new Map<string, PersistedNodePosition>();
    if (!useEmployeeRow && !isFocusMode) {
      for (const agent of workspaceAgents) {
        if (agent.id === manager?.id) continue;
        let position = savedAgentPositions.get(agent.id);
        while (!position) {
          const rowCount = Math.min(columns, workspaceAgents.length);
          const inset = Math.max(24, (baseGroupWidth - (taskCounts.size ? 800 : agentCardWidth) - (rowCount - 1) * gridStep) / 2);
          const x = groupX + inset + slot % columns * gridStep;
          const y = groupY + gridTop + Math.floor(slot++ / columns) * rowHeight;
          if (occupiedAgentPositions.some(saved =>
            Math.abs(saved.x - x) < gridStep - 24 && Math.abs(saved.y - y) < rowHeight - 24
          )) continue;
          position = { x, y };
          automaticPositions.set(agent.id, position);
        }
        workLaneTop = Math.max(workLaneTop, position.y - groupY + rowHeight);
      }
    }
    const taskStackRows = Math.ceil(workspaceTasks.length / (compact ? 1 : taskStackColumns));
    const legacyTaskStep = resolveStackOffset(taskStackRows, taskStackPreferredOffsetY, taskStackAvailableY);
    let taskStackIndex = 0;
    let automationBottom = 0;

    workspaceAgents.forEach((agent, agentIndex) => {
      const agentThemeRgb = resolveAgentThemeRgb(agent.id, agent.name, agent.identity.theme);
      const scopedAgentTasks = workspaceTasks
        .filter((task) => resolveTaskOwnerId(task) === agent.id)
        .sort((left, right) => Number(isLiveTask(right)) - Number(isLiveTask(left)) ||
          Number(justCreatedTaskIds.includes(right.id)) - Number(justCreatedTaskIds.includes(left.id)) ||
          managerTaskOrder(right) - managerTaskOrder(left) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0) ||
          left.key.localeCompare(right.key));
      const isManager = manager?.id === agent.id;
      let agentPosition = savedAgentPositions.get(agent.id);
      if (isManager) {
        agentPosition = managerPosition;
      } else if (!agentPosition && useEmployeeRow) {
        // Saved cards can occupy a slot even if the snapshot lists them after this agent.
        for (const [otherId, point] of [...savedAgentPositions].sort((a, b) => a[1].x - b[1].x)) {
          if (Math.abs(point.y - managerPosition.y) < 480 && point.x < nextEmployeeX + columnWidth(agent.id)) {
            nextEmployeeX = Math.max(nextEmployeeX, point.x + columnWidth(otherId));
          }
        }
        agentPosition = { x: nextEmployeeX, y: managerPosition.y };
        nextEmployeeX += columnWidth(agent.id);
      }
      agentPosition ??= automaticPositions.get(agent.id) ?? {
        x: groupX + agentGridStartX,
        y: groupY + workspaceHeaderOffsetY
      };
      if (useEmployeeRow || taskCounts.has(agent.id)) {
        groupWidth = Math.max(groupWidth, agentPosition.x - groupX + columnWidth(agent.id));
      }
      const isComposerHighlightedAgent = isComposerActive && composerTargetAgentId === agent.id;
      const isAgentChatOpen = activeChatAgentId === agent.id;
      const agentInboxItems = (snapshot.agentInbox ?? []).filter((item) => item.agentId === agent.id);
      const isPendingCreation = pendingWorkspaceAgentIds.has(agent.id);
      const creationWarning = agentCreationWarnings[agent.id] ?? pendingWorkspaceAgentWarnings.get(agent.id) ?? null;
      const surfaceBadges = buildAgentSurfaceBadges(snapshot, workspace, agent);
      const accountBadges = buildAgentAccountBadges(accountTargets, accountAccessRules, workspace, agent);
      const browserAccountsByDomain = new Map<string, SecureBrowserAccountView[]>();
      for (const account of secureBrowserAccounts) {
        if (account.workspaceId !== workspace.id || account.connectionStatus === "revoked" || !account.allowedAgentIds.includes(agent.id)) continue;
        const group = browserAccountsByDomain.get(account.primaryDomain) ?? [];
        group.push(account);
        browserAccountsByDomain.set(account.primaryDomain, group);
      }
      const agentTasks = scopedAgentTasks;
      const agentOperatorTasks = agentTasks.filter((task) => !isSystemOwnedMonitorTask(task));
      const hasJustCreatedTask = agentOperatorTasks.some((task) => justCreatedTaskIds.includes(task.id));
      const isTaskFocusedAgent = selectedTaskAgentId === agent.id || hasJustCreatedTask;
      const runningTasks = workspaceTaskRecords.filter(task =>
        resolveTaskOwnerId(task) === agent.id && !isSystemOwnedMonitorTask(task) && isLiveTask(task));
      const activeTaskCount = runningTasks.length;
      const activeTaskTitle = runningTasks[0]?.title;
      const modelLabel = resolveAgentModelLabel(agent.modelId, snapshot.models);
      contentNodes.push({
        id: agent.id,
        type: "agent",
        draggable: true,
        dragHandle: ".agent-drag-handle",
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
          defaultPosition: automaticPositions.get(agent.id),
          employeeRowPosition: useEmployeeRow && !isManager && agentPosition.y === managerPosition.y ? agentPosition : undefined,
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

      if (isManager && onManagerSetup) {
        const managerTopicWidth = compact ? compactManagerTopicWidth : desktopManagerTopicWidth;
        managerSetupTopics.forEach((topic, index) => {
          const position = {
            x: agentPosition.x - managerTopicWidth - (compact ? 32 : 72),
            y: agentPosition.y + 12 + index * managerTopicStep
          };
          const nodeId = toPersistedManagerSetupPositionKey({ topic, agentId: agent.id, workspaceId: workspace.id });
          contentNodes.push({
            id: nodeId,
            type: "manager-action",
            draggable: false,
            selectable: false,
            focusable: false,
            position: resolvePersistedPosition(nodeId, position, persistedNodePositions),
            style: { width: managerTopicWidth },
            ariaLabel: topic.title,
            zIndex: 15,
            data: { topic, agentId: agent.id, workspaceId: workspace.id, disabled: snapshot.mode !== "live" || agent.status === "offline", onRequest: onManagerSetup }
          });
          suggestionEdges.push({
            id: `edge:${nodeId}`,
            type: "simplebezier",
            source: agent.id,
            target: nodeId,
            sourceHandle: "source-right",
            targetHandle: "target-right",
            animated: false,
            zIndex: 4,
            style: { strokeWidth: 2.5 },
            data: { agentThemeRgb, managerAnchor: "left" }
          });
        });
      }

      if (onOpenAutomation && !isPendingCreation) {
        const cards = [...(automationsByAgent.get(agent.id)?.values() ?? [])];
        const managerWidth = compact ? compactManagerTopicWidth : desktopManagerTopicWidth;
        cards.forEach((automation, index) => {
          const id = `automation:${workspace.id}:${automation.id}`;
          const attached = !isManager;
          const position = isManager
            ? { x: agentPosition.x - managerWidth - (compact ? 32 : 72), y: agentPosition.y + 392 + index * automationRowHeight }
            : attachedAutomationPosition(index);
          // Old automatic placements were persisted in the shared left column.
          // Carry over a legacy position if it was moved out of that column.
          const legacy = persistedNodePositions[id];
          const savedPosition = attached
            ? persistedNodePositions[toAttachedAutomationPositionKey(id)] ?? (legacy && legacy.x !== groupX + 28 ?
                { x: legacy.x - agentPosition.x, y: legacy.y - agentPosition.y } : position)
            : resolvePersistedPosition(id, position, persistedNodePositions);
          automationBottom = Math.max(automationBottom, savedPosition.y + (attached ? agentPosition.y : 0) - groupY + 120);
          const targetSide = isManager ? "right" : attached ? "top" : "left";
          contentNodes.push({
            id, type: "automation", draggable: false, selectable: false, focusable: false, zIndex: 20,
            parentId: attached ? agent.id : undefined,
            position: savedPosition,
            style: { width: attached ? desktopManagerTopicWidth : managerWidth },
            data: {
              automation, targetSide, onOpen: onOpenAutomation,
              attachment: attached ? { index, defaultPosition: position } : undefined
            }
          });
          suggestionEdges.push({
            id: `edge:${agent.id}:${id}`, type: "simplebezier", source: agent.id, target: id,
            sourceHandle: "source-right", targetHandle: `target-${targetSide}`,
            // React Flow adds the parented endpoint's z-index. Route underneath its siblings.
            zIndex: attached ? -1 : 4, selectable: false, animated: automation.status === "running",
            style: { strokeWidth: 2.5 },
            data: { agentThemeRgb, taskConnection: true, managerAnchor: isManager ? "left" : attached ? "bottom" : undefined }
          });
        });
      }

      const showConnectAction = isWorkspaceManager(agent) && snapshot.mode === "live" && !isPendingCreation && Boolean(onOpenWorkspaceChannels);
      const compactApps = compact && isManager;
      const browserAssigned = agent.tools?.includes("browser") === true;
      const browserDisconnected = isBrowserToolDenied(agent.toolPolicy?.deny);
      const showChrome = snapshot.mode === "live" && workspace.id === activeWorkspaceId &&
        !isPendingCreation && Boolean(onOpenWorkspaceChannels) && (isWorkspaceManager(agent) || browserAssigned || browserDisconnected);
      const surfaceOffset = Number(showConnectAction) + Number(showChrome);
      if (showConnectAction) {
        surfaceModuleNodes.push({
          id: toSurfaceActionNodeId(agent),
          type: "surface-module",
          draggable: false,
          selectable: false,
          focusable: false,
          position: resolveSurfaceModuleAnchorPosition(agentPosition, 0, undefined, compactApps),
          zIndex: 18,
          data: {
            agent,
            surfaceTheme,
            emphasis: true,
            variant: "add",
            label: "Connect apps",
            anchorIndex: 0,
            compact: compactApps,
            surfaceCount: 0,
            surfaceNames: [],
            roleLabel: "Connect apps",
            roleTone: "primary",
            onClick: () => onOpenWorkspaceChannels?.(workspace.id, agent.id)
          }
        });
      }

      if (showChrome) {
        const running = browserAssigned && !browserDisconnected && chromeStatus?.managedRunning === true;
        const relayConnected = browserAssigned && !browserDisconnected && chromeStatus?.connected === true;
        const anchorIndex = Number(showConnectAction);
        surfaceModuleNodes.push({
          id: toSurfaceTetherNodeId(agent, "chrome-extension"),
          type: "surface-module",
          draggable: false,
          selectable: false,
          focusable: false,
          position: resolveSurfaceModuleAnchorPosition(agentPosition, anchorIndex, undefined, compactApps),
          zIndex: 18,
          data: {
            agent, surfaceTheme, emphasis: true, variant: "account", label: "Chrome", anchorIndex,
            compact: compactApps, surfaceCount: 1, surfaceNames: [],
            roleLabel: `Chrome connection for ${formatAgentDisplayName(agent)}`, roleTone: "delegate",
            accountServiceId: "chrome", accountServiceName: "Chrome",
            connectionState: running || relayConnected ? "host-connected" : "checking",
            statusLabel: running ? "Running" : relayConnected ? "Relay online" : browserDisconnected ? "Disconnected" : "Set up",
            onClick: () => onOpenWorkspaceChannels?.(workspace.id, agent.id, "chrome")
          }
        });
      }

      surfaceBadges.forEach((surfaceBadge, surfaceIndex) => {
        const anchorIndex = surfaceIndex + surfaceOffset;
        surfaceModuleNodes.push({
          id: toSurfaceTetherNodeId(agent, surfaceBadge.provider),
          type: "surface-module",
          draggable: false,
          selectable: false,
          focusable: false,
          position: resolveSurfaceModuleAnchorPosition(agentPosition, anchorIndex, undefined, compactApps),
          zIndex: isComposerHighlightedAgent ? 55 : isTaskFocusedAgent ? 48 : 18,
          selected: false,
          data: {
            agent,
            surfaceTheme,
            emphasis: isFocusMode ? true : !activeWorkspaceId || activeWorkspaceId === workspace.id,
            provider: surfaceBadge.provider,
            variant: "surface",
            label: surfaceBadge.label,
            anchorIndex,
            compact: compactApps,
            surfaceCount: surfaceBadge.count,
            surfaceNames: surfaceBadge.surfaceNames ?? [],
            roleLabel: surfaceBadge.roleLabel,
            roleTone: surfaceBadge.roleTone ?? "primary",
            accentColor: surfaceBadge.accentColor ?? null,
            connectionState: surfaceBadge.connectionState,
            active: surfaceBadge.active,
            onClick: () => onOpenWorkspaceChannels?.(workspace.id, agent.id, surfaceBadge.provider)
          }
        });
      });

      Array.from(browserAccountsByDomain.entries()).sort(([left], [right]) => left.localeCompare(right))
        .forEach(([domain, accounts], accountIndex) => {
        const anchorIndex = surfaceOffset + surfaceBadges.length + accountIndex;
        const account = accounts[0]!;
        const gmail = domain === "mail.google.com";
        const serviceId = gmail ? "gmail" : account.serviceName === "Chrome" ? "chrome" : account.provider;
        const verifiedAccounts = accounts.filter((item) =>
          item.connectionStatus === "connected" && item.verificationSource === "provider_verified");
        const active = verifiedAccounts.some(({ concurrencyLease }) => concurrencyLease?.holderAgentId === agent.id &&
          Date.parse(concurrencyLease.expiresAt) > relativeTimeReferenceMs &&
          snapshot.runtimes.some((runtime) => runtime.agentId === agent.id && runtime.status === "running" &&
            runtime.metadata.dispatchId === concurrencyLease.holderTaskId && runtime.toolNames?.includes("browser")));
        const connectionState = verifiedAccounts.length > 0 ? "ready" :
          accounts.some(({ connectionStatus, sessionState }) => connectionStatus === "needs_verification" && sessionState === "starting")
            ? "checking" : "attention";

        surfaceModuleNodes.push({
          id: toAccountTetherNodeId(agent, domain),
          type: "surface-module",
          draggable: false,
          selectable: false,
          focusable: false,
          position: resolveSurfaceModuleAnchorPosition(agentPosition, anchorIndex, undefined, compactApps),
          zIndex: isComposerHighlightedAgent ? 55 : isTaskFocusedAgent ? 48 : 18,
          selected: false,
          data: {
            agent,
            surfaceTheme,
            emphasis: isFocusMode ? true : !activeWorkspaceId || activeWorkspaceId === workspace.id,
            variant: "account",
            label: gmail ? "Gmail via browser" : account.serviceName,
            anchorIndex,
            compact: compactApps,
            surfaceCount: accounts.length,
            surfaceNames: accounts.map(({ serviceName }) => serviceName),
            roleLabel: gmail ? "Manage Gmail browser access" : `Manage ${account.serviceName} browser access`,
            roleTone: "delegate",
            accentColor: resolveAccountBadgeAccentColor(serviceId, domain),
            accountServiceId: serviceId,
            accountServiceName: account.serviceName,
            accountPrimaryDomain: domain,
            connectionState,
            active,
            onClick: () => onOpenWorkspaceChannels?.(workspace.id, agent.id, gmail ? "gmail" : `account:${domain}`)
          }
        });
      });

      graphTasks.push(...agentTasks);

      agentTasks.forEach((task) => {
        const stackIndex = taskStackIndex++;
        const defaultPosition = { x: agentPosition.x + agentCardWidth + 32, y: agentPosition.y };
        const savedTask = resolvePersistedPosition(
          toPersistedTaskPositionKey(task, Boolean(manager)), defaultPosition,
          persistedNodePositions, manager ? undefined : toLegacyPersistedTaskPositionKey(task.id)
        );
        const oldStack = !manager && savedTask.x === groupX + taskLaneStartX + (stackIndex % 2) * taskStackColumnGap &&
          savedTask.y === groupY + workspaceHeaderOffsetY + 10 + Math.floor(stackIndex / 2) * legacyTaskStep;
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
          draggable: false,
          selectable: true,
          position: oldStack ? defaultPosition : savedTask,
          zIndex: isBootstrapTask ? 80 + stackIndex : isJustCreatedTask ? 60 + stackIndex : 30 + stackIndex,
          selected: false,
          data: {
            task,
            defaultPosition,
            managerCanvas: Boolean(manager),
            connectionOnRight: savedTask.x < agentPosition.x && !oldStack,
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
            onReviewTask
          }
        });
      });

    });

    if (!isFocusMode) {
      const taskBottom = Math.max(0, ...workspaceAgents.map(agent => {
        const count = taskCounts.get(agent.id) ?? 0;
        const position = savedAgentPositions.get(agent.id) ?? automaticPositions.get(agent.id) ?? managerPosition;
        return position.y - groupY + Math.max(500, count * 162) + 24;
      }));
      const groupHeight = Math.max(workspaceHeight, workLaneTop, taskBottom, automationBottom);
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
          managerHeaderWidth: manager ? baseGroupWidth - 34 : undefined,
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

  const nodes = layoutOwnerTasks([...workspaceNodes, ...contentNodes, ...surfaceModuleNodes]);
  return {
    nodes,
    edges: [
      ...buildEdgesForNodes(
        graphTasks,
        nodes,
        selectedNodeId,
        justCreatedTaskIds,
        composerTargetAgentId,
        isComposerActive
      ),
      ...buildSurfaceTetherEdges(nodes),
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
  isComposerActive: boolean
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

    if (!source || source.type !== "agent" || target?.type !== "task") {
      continue;
    }

    edges.push({
      id: `edge:${ownerAgentId}:${task.id}`,
      source: ownerAgentId,
      target: task.id,
      sourceHandle: "source-right",
      targetHandle: target.data.connectionOnRight ? "target-right" : "target-left",
      type: "simplebezier",
      zIndex: 4,
      animated: isLiveTask(task),
      data: {
        taskConnection: true,
        managerAnchor: target.data.connectionOnRight ? "left" : undefined,
        composerFocused: isComposerActive && ownerAgentId === composerTargetAgentId,
        taskFocused: (task.id === selectedNodeId || justCreatedTaskIds.includes(task.id)),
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

export function buildSurfaceTetherEdges(nodes: CanvasNode[]) {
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
      sourceHandle: "source-right",
      targetHandle: node.data.variant === "add" ? "target-surface-action" : "target-surface",
      type: "simplebezier",
      zIndex: 8,
      animated: node.data.active === true,
      data: {
        surfaceTether: true,
        managerAnchor: node.data.compact ? "bottom" : undefined,
        pendingSurfaceTether: node.data.connectionState !== "ready",
        surfaceAccentColor: node.data.connectionState === "attention" ? null : node.data.accentColor ?? null
      },
      style: {
        strokeWidth: node.data.connectionState === "ready" ? 2.2 : 1.5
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
    .map(({ provider, routeCount, accountIds }) => {
      const catalogEntry = getSurfaceCatalogEntry(provider);
      const roleLabel = `${catalogEntry.label} · ${routeCount} ${routeCount === 1 ? "route" : "routes"}`;
      const accounts = (accountIds ?? []).flatMap((id) => {
        const account = snapshot.surfaceRuntime?.accountsByProvider[provider]?.[id];
        return account && account.source !== "config-only" && account.source !== "unavailable" ? [account] : [];
      });
      const connectionState = accounts.some((account) => account.connected && !account.disabled && !account.failed)
        ? "ready" : accounts.some((account) => account.failed || account.disabled || account.authenticationRequired)
          ? "attention" : "checking";
      const active = connectionState === "ready" && snapshot.runtimes.some((runtime) =>
        runtime.agentId === agent.id && runtime.metadata.nativeSessionActive === true &&
        runtime.metadata.nativeActiveChannel === provider &&
        accounts.some((account) => account.connected && !account.disabled && !account.failed &&
          account.accountId === runtime.metadata.nativeActiveChannelAccountId)
      );

      return {
        provider,
        label: catalogEntry.label,
        count: routeCount,
        roleLabel,
        roleTone: "owner" as const,
        connectionState,
        active,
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
      roleLabel: `Login target for ${summary.serviceName} via ${summary.browserProfileName}`,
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
