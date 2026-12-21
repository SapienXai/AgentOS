"use client";

import {
  applyNodeChanges,
  ReactFlow,
  type OnNodesChange,
  type ReactFlowInstance,
  MarkerType,
  useEdgesState,
  useNodesState
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarClock, LayoutGrid, Maximize2, Minus, Plus, Undo2 } from "lucide-react";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { readBackgroundActivityVisibility, withoutVisiblePositions, writeBackgroundActivityVisibility } from "@/components/mission-control/canvas.persistence";

import {
  arePersistedNodePositionsEqual,
  edgeTypes,
  emptyPersistedNodePositions,
  extractPersistedNodePositions,
  getNodePositionsStorageKey,
  markTaskAsJustCreated,
  mergeSurfaceModulePositions,
  mergeNodePositions,
  nodeTypes,
  readPersistedNodePositions,
  readWorkspaceTaskCardFilters,
  resolveNodeZIndex,
  resolveSurfaceModuleAnchorPosition,
  stepSurfaceModuleSpring,
  writeToLocalStorage,
  writeWorkspaceTaskCardFilters
} from "@/components/mission-control/canvas.utils";
import {
  buildCanvasGraph,
  isTaskHidden,
  resolveTaskOwnerId,
  resolveTaskWorkspaceId
} from "@/components/mission-control/canvas.graph";
import type {
  AgentDetailFocus,
  CanvasEdge,
  CanvasNode,
  FocusTaskAnchor,
  PersistedNodePositionMap,
  SpringVelocity,
  TaskNodeData,
  WorkspaceMenuState,
  WorkspaceTaskCardFilter
} from "@/components/mission-control/canvas-types";
import type { PendingAgentProjection } from "@/components/mission-control/pending-agent-projection";
import type { ChromeConnectionStatus } from "@/lib/openclaw/browser-profile-types";
import { resolveRelativeTimeReferenceMs } from "@/lib/openclaw/presenters";
import { isSystemOwnedMonitorTask } from "@/lib/openclaw/domains/operation-task-projection";
import type { MissionControlSnapshot, WorkItemRecord } from "@/lib/agentos/contracts";
import type { AccountAccessRuleView } from "@/lib/agentos/account-access-policy-types";
import type { AccountLoginTargetView } from "@/lib/agentos/account-login-target-types";
import type { ManagerSetupRequest } from "@/components/mission-control/workspace-manager-actions";
import type { SecureBrowserAccountView } from "@/components/operations/accounts/secure-browser-connect-client";
import type { AutomationCard } from "@/lib/agentos/operations/types";
import { cn } from "@/lib/utils";
import { isWorkspaceManager } from "@/lib/openclaw/domains/workspace-manager";
import { TaskActivityContext, useCanvasActivity } from "./canvas.activity";
import { layoutCanvasAttachments } from "@/components/mission-control/canvas.layout";

const CanvasAutomationDetails = dynamic(() => import("@/components/operations/operations/operations-jobs-page-content")
  .then((module) => module.OperationsJobsPageContent), {
  loading: () => <p role="status" className="p-4 text-sm text-muted-foreground">Loading automation…</p>
});

// Leave the workspace name and counters below the floating controls.
const workspacePadding = { top: "98px", bottom: "76px", left: "80px", right: "80px" } as const;

function canvasDuration() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180;
}

function frameEmployee(
  flow: ReactFlowInstance<CanvasNode, CanvasEdge> | null,
  container: HTMLDivElement | null,
  id: string | undefined,
  animate = false
) {
  if (!id || !container || !flow) return false;
  const card = flow.getNode(id);
  if (!card || card.dragging) return false;
  const width = card.measured?.width ?? 272;
  const zoom = Math.max(0.42, Math.min(1, (container.clientWidth - 48) / width,
    (container.clientHeight - 284) / ((card.measured?.height ?? 460) + 92)));
  void flow.setViewport({
    x: (container.clientWidth - width * zoom) / 2 - card.position.x * zoom,
    y: Math.min(136, container.clientHeight * 0.19) - card.position.y * zoom,
    zoom
  }, { duration: animate ? canvasDuration() : 0 });
  return true;
}

function frameWorkspace(
  flow: ReactFlowInstance<CanvasNode, CanvasEdge> | null,
  container: HTMLDivElement | null,
  workspaceId: string | undefined,
  compact: boolean
) {
  if (!workspaceId || !container || !flow || !container.clientWidth || !container.clientHeight) return false;
  const workspace = flow.getNode(workspaceId);
  if (workspace?.type !== "workspace") return false;

  // The employee lane can grow indefinitely. Keep the workspace header in view
  // on entry and leave the full graph to the explicit fit-to-view command.
  const width = Number(workspace.style?.width ?? workspace.measured?.width);
  if (!width) return false;
  const headerWidth = workspace.data.managerHeaderWidth;
  const frameWidth = headerWidth ? headerWidth + 34 : width;
  const top = compact ? 64 : 92;
  const zoom = Math.max(compact ? 0.2 : 0.42, Math.min(
    compact ? 0.96 : 0.9,
    (container.clientWidth - (compact ? 24 : 152)) / frameWidth,
    (container.clientHeight - top - (compact ? 122 : 78)) / (compact ? 600 : 735)
  ));
  void flow.setViewport({
    x: (container.clientWidth - frameWidth * zoom) / 2 - workspace.position.x * zoom,
    y: top - workspace.position.y * zoom,
    zoom
  });
  return true;
}

export function MissionCanvas({
  snapshot,
  surfaceTheme = "dark",
  pendingCreatedAgents,
  agentCreationWarnings,
  accountTargets,
  accountAccessRules,
  secureBrowserAccounts,
  chromeStatus,
  sidebarOpen,
  activeWorkspaceId,
  selectedNodeId,
  focusedAgentId,
  recentCreatedAgentId,
  activeChatAgentId,
  composerTargetAgentId,
  isComposerActive,
  composerViewportResetNonce,
  recentDispatchId,
  hiddenRuntimeIds,
  hiddenTaskKeys,
  lockedTaskKeys,
  onToggleWorkspaceTaskCards,
  onMessageAgent,
  onCreateTaskAgent,
  onEditAgent,
  onDeleteAgent,
  onFocusAgent,
  onConfigureAgentModel,
  onConfigureAgentCapabilities,
  onOpenAgentContextEngine,
  onRefresh,
  onInspectAgentDetail,
  onOpenWorkspaceChannels,
  onOpenAccounts,
  onOpenWorkspaceContextEngine,
  onCreateWorkspaceAgent,
  onAddWorkspaceModel,
  onReplyTask,
  onCopyTaskPrompt,
  onHideTask,
  onToggleTaskLock,
  onAbortTask,
  onInspectTask,
  onActiveTaskCardChange,
  onReviewTask,
  onManagerSetup,
  onSelectNode,
  onCanvasNodePointerDownCapture,
  className
}: {
  snapshot: MissionControlSnapshot;
  surfaceTheme?: "dark" | "light";
  pendingCreatedAgents?: PendingAgentProjection[];
  agentCreationWarnings?: Record<string, string>;
  accountTargets: AccountLoginTargetView[];
  secureBrowserAccounts?: readonly SecureBrowserAccountView[];
  chromeStatus?: ChromeConnectionStatus | null;
  accountAccessRules: AccountAccessRuleView[];
  sidebarOpen: boolean;
  activeWorkspaceId: string | null;
  selectedNodeId: string | null;
  focusedAgentId: string | null;
  recentCreatedAgentId: string | null;
  activeChatAgentId: string | null;
  composerTargetAgentId: string | null;
  isComposerActive: boolean;
  composerViewportResetNonce: number;
  recentDispatchId: string | null;
  hiddenRuntimeIds: string[];
  hiddenTaskKeys: string[];
  lockedTaskKeys: string[];
  onToggleWorkspaceTaskCards: (workspaceId: string) => void;
  onMessageAgent?: (agentId: string) => void;
  onCreateTaskAgent?: (agentId: string) => void;
  onEditAgent: (agentId: string) => void;
  onDeleteAgent: (agentId: string) => void;
  onFocusAgent: (agentId: string) => void;
  onConfigureAgentModel?: (agentId: string) => void;
  onConfigureAgentCapabilities?: (agentId: string, focus: "skills" | "tools") => void;
  onOpenAgentContextEngine?: (agentId: string) => void;
  onRefresh?: () => Promise<void> | void;
  onInspectAgentDetail?: (agentId: string, focus: AgentDetailFocus) => void;
  onOpenWorkspaceChannels?: (workspaceId?: string, agentId?: string, provider?: string) => void;
  onOpenAccounts?: (workspaceId?: string, agentId?: string) => void;
  onOpenWorkspaceContextEngine?: (workspaceId: string) => void;
  onCreateWorkspaceAgent?: (workspaceId: string) => void;
  onAddWorkspaceModel?: (workspaceId: string) => void;
  onReplyTask: (task: WorkItemRecord) => void;
  onCopyTaskPrompt: (task: WorkItemRecord) => void;
  onHideTask: (task: WorkItemRecord) => void;
  onToggleTaskLock: (task: WorkItemRecord) => void;
  onAbortTask: (task: WorkItemRecord) => void;
  onInspectTask: NonNullable<TaskNodeData["onInspect"]>;
  onActiveTaskCardChange: NonNullable<TaskNodeData["onActiveCardChange"]>;
  onReviewTask: (task: WorkItemRecord) => void;
  onManagerSetup?: (event: ManagerSetupRequest) => void;
  onSelectNode: (nodeId: string) => void;
  onCanvasNodePointerDownCapture?: () => void;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const reactFlowRef = useRef<ReactFlowInstance<CanvasNode, CanvasEdge> | null>(null);
  const handledDispatchIdsRef = useRef<Set<string>>(new Set());
  const creationTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const surfaceSpringVelocitiesRef = useRef<Map<string, SpringVelocity>>(new Map());
  const surfaceAnimationFrameRef = useRef<number | null>(null);
  const surfaceAnimationPreviousTimeRef = useRef(0);
  const surfaceAnimationRunnerRef = useRef<(time: number) => void>(() => {});
  const persistedNodePositionsRef = useRef<PersistedNodePositionMap>({});
  const hasHydratedPersistedNodePositionsRef = useRef(false);
  const skipNextPersistRef = useRef(false);
  const shouldMergePositionsRef = useRef(false);
  const lastCanvasScopeKeyRef = useRef<string | null>(null);
  const lastComposerViewportResetNonceRef = useRef(composerViewportResetNonce);
  const lastAgentRevealRef = useRef<{ id: string; scope: string; until: number } | null>(null);
  const relativeTimeReferenceMs = resolveRelativeTimeReferenceMs(snapshot.generatedAt);
  const [automationDialog, setAutomationDialog] = useState<{ card: AutomationCard; opener: HTMLElement | null } | null>(null);
  const openedAutomation = automationDialog?.card;
  const openAutomation = useCallback((automation: AutomationCard) => {
    setAutomationDialog({
      card: automation,
      opener: document.activeElement instanceof HTMLElement ? document.activeElement : null
    });
  }, [setAutomationDialog]);
  const [justCreatedTaskIds, setJustCreatedTaskIds] = useState<string[]>([]);
  const [elevatedAgentMenuId, setElevatedAgentMenuId] = useState<string | null>(null);
  const [focusTaskAnchor, setFocusTaskAnchor] = useState<FocusTaskAnchor | null>(null);
  const [arrangement, setArrangement] = useState<{ scope: string; before: PersistedNodePositionMap } | null>(null);
  const [canvasZoom, setCanvasZoom] = useState(0.9);
  const [workspaceTaskCardFilters, setWorkspaceTaskCardFilters] = useState<Record<string, WorkspaceTaskCardFilter>>({});
  const [backgroundActivityVisibility, setBackgroundActivityVisibility] = useState<Record<string, boolean>>({});
  const [workspaceTaskCardFiltersHydrated, setWorkspaceTaskCardFiltersHydrated] = useState(false);
  const [openWorkspaceMenu, setOpenWorkspaceMenu] = useState<WorkspaceMenuState | null>(null);
  const [tablet, setTablet] = useState(false);
  const [compactManagerCanvas, setCompactManagerCanvas] = useState(false);
  const [canvasInitialized, setCanvasInitialized] = useState(false);
  const canvasScope = focusedAgentId
    ? `focus:${focusedAgentId}`
    : activeWorkspaceId
      ? `workspace:${activeWorkspaceId}`
      : "all";
  const canvasMinZoom = compactManagerCanvas ? 0.2 : 0.42;
  const canvasScopeKey = compactManagerCanvas ? `${canvasScope}:compact` : tablet ? canvasScope + ":tablet" : canvasScope;

  useEffect(() => {
    const query = window.matchMedia("(max-width: 680px)");
    const medium = window.matchMedia("(min-width: 681px) and (max-width: 1100px)");
    function update() {
      setCompactManagerCanvas(query.matches);
      setTablet(medium.matches);
    }
    update();
    query.addEventListener("change", update);
    medium.addEventListener("change", update);
    return () => {
      query.removeEventListener("change", update);
      medium.removeEventListener("change", update);
    };
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      setWorkspaceTaskCardFilters(readWorkspaceTaskCardFilters());
      setBackgroundActivityVisibility(readBackgroundActivityVisibility());
      setWorkspaceTaskCardFiltersHydrated(true);
    });
  }, []);

  useEffect(() => {
    if (!workspaceTaskCardFiltersHydrated) return;
    writeWorkspaceTaskCardFilters(workspaceTaskCardFilters);
    writeBackgroundActivityVisibility(backgroundActivityVisibility);
  }, [workspaceTaskCardFilters, workspaceTaskCardFiltersHydrated, backgroundActivityVisibility]);

  const handleBackgroundActivityChange = useCallback((workspaceId: string, show: boolean) => {
    setBackgroundActivityVisibility((current) => ({ ...current, [workspaceId]: show }));
  }, []);

  const handleAgentConnectionMenuOpenChange = useCallback((agentId: string, open: boolean) => {
    setElevatedAgentMenuId((current) => {
      if (open) {
        return agentId;
      }

      return current === agentId ? null : current;
    });
  }, []);

  const handleWorkspaceTaskCardFilterChange = useCallback((workspaceId: string, filter: WorkspaceTaskCardFilter) => {
    const workspaceTasks = snapshot.tasks.filter(
      (task) => resolveTaskWorkspaceId(task, snapshot.agents) === workspaceId && !isSystemOwnedMonitorTask(task)
    );
    const toggleableTasks = workspaceTasks.filter((task) => !lockedTaskKeys.includes(task.key));
    const allHidden = toggleableTasks.length > 0 && toggleableTasks.every(
      (task) => isTaskHidden(task, hiddenRuntimeIds, hiddenTaskKeys, lockedTaskKeys)
    );

    if ((filter === "all" || filter === "active") && allHidden) {
      onToggleWorkspaceTaskCards(workspaceId);
    } else if (filter === "hidden" && !allHidden && toggleableTasks.length > 0) {
      onToggleWorkspaceTaskCards(workspaceId);
    }

    setWorkspaceTaskCardFilters((current) => ({ ...current, [workspaceId]: filter }));
  }, [hiddenRuntimeIds, hiddenTaskKeys, lockedTaskKeys, onToggleWorkspaceTaskCards, snapshot.agents, snapshot.tasks]);

  const handleWorkspaceMenuChange = useCallback((menu: WorkspaceMenuState | null) => {
    setOpenWorkspaceMenu(menu);
  }, []);

  const currentGraph = useCallback((positions: PersistedNodePositionMap) => buildCanvasGraph(
    snapshot,
    accountTargets,
    accountAccessRules,
    relativeTimeReferenceMs,
    activeWorkspaceId,
    focusedAgentId,
    recentCreatedAgentId,
    selectedNodeId,
    activeChatAgentId,
    composerTargetAgentId,
    isComposerActive,
    justCreatedTaskIds,
    hiddenRuntimeIds,
    hiddenTaskKeys,
    lockedTaskKeys,
    onToggleWorkspaceTaskCards,
    onMessageAgent,
    onCreateTaskAgent,
    onEditAgent,
    onDeleteAgent,
    onFocusAgent,
    onConfigureAgentModel,
    onConfigureAgentCapabilities,
    onOpenAgentContextEngine,
    onRefresh,
    handleAgentConnectionMenuOpenChange,
    onInspectAgentDetail,
    onOpenWorkspaceChannels,
    onOpenAccounts,
    onOpenWorkspaceContextEngine,
    onReplyTask,
    onCopyTaskPrompt,
    onHideTask,
    onToggleTaskLock,
    onAbortTask,
    onInspectTask,
    onActiveTaskCardChange,
    onReviewTask,
    pendingCreatedAgents ?? [],
    agentCreationWarnings ?? {},
    positions,
    surfaceTheme,
    workspaceTaskCardFilters,
    handleWorkspaceTaskCardFilterChange,
    onCreateWorkspaceAgent,
    onAddWorkspaceModel,
    onSelectNode,
    openWorkspaceMenu,
    handleWorkspaceMenuChange,
    backgroundActivityVisibility,
    handleBackgroundActivityChange,
    onManagerSetup,
    compactManagerCanvas,
    secureBrowserAccounts,
    chromeStatus,
    openAutomation,
    tablet
  ), [
    snapshot,
    accountTargets,
    accountAccessRules,
    secureBrowserAccounts,
    chromeStatus,
    openAutomation,
    activeWorkspaceId,
    focusedAgentId,
    recentCreatedAgentId,
    selectedNodeId,
    activeChatAgentId,
    composerTargetAgentId,
    isComposerActive,
    justCreatedTaskIds,
    hiddenRuntimeIds,
    hiddenTaskKeys,
    lockedTaskKeys,
    onToggleWorkspaceTaskCards,
    onMessageAgent,
    onCreateTaskAgent,
    onEditAgent,
    onDeleteAgent,
    onFocusAgent,
    onConfigureAgentModel,
    onConfigureAgentCapabilities,
    onOpenAgentContextEngine,
    onRefresh,
    handleAgentConnectionMenuOpenChange,
    onInspectAgentDetail,
    onOpenWorkspaceChannels,
    onOpenAccounts,
    onOpenWorkspaceContextEngine,
    onReplyTask,
    onCopyTaskPrompt,
    onHideTask,
    onToggleTaskLock,
    onAbortTask,
    onInspectTask,
    onActiveTaskCardChange,
    onReviewTask,
    pendingCreatedAgents,
    agentCreationWarnings,
    surfaceTheme,
    workspaceTaskCardFilters,
    backgroundActivityVisibility,
    handleBackgroundActivityChange,
    handleWorkspaceTaskCardFilterChange,
    onCreateWorkspaceAgent,
    onAddWorkspaceModel,
    onSelectNode,
    openWorkspaceMenu,
    handleWorkspaceMenuChange,
    relativeTimeReferenceMs,
    onManagerSetup,
    compactManagerCanvas,
    tablet
  ]);
  const [initialGraph] = useState(() => currentGraph(emptyPersistedNodePositions));
  const [nodes, setNodes] = useNodesState<CanvasNode>(initialGraph.nodes);
  const onNodesChange: OnNodesChange<CanvasNode> = useCallback((changes) => {
    setNodes((current) => layoutCanvasAttachments(applyNodeChanges(changes, current)));
  }, [setNodes]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<CanvasEdge>(initialGraph.edges);

  useEffect(() => {
    persistedNodePositionsRef.current = readPersistedNodePositions(canvasScopeKey);
    hasHydratedPersistedNodePositionsRef.current = true;
    skipNextPersistRef.current = true;
  }, [canvasScopeKey]);

  useEffect(() => {
    const nextGraph = currentGraph(persistedNodePositionsRef.current);
    const scopeChanged = lastCanvasScopeKeyRef.current !== canvasScopeKey;
    lastCanvasScopeKeyRef.current = canvasScopeKey;

    setNodes((previousNodes) => {
      if (scopeChanged || (!shouldMergePositionsRef.current && hasHydratedPersistedNodePositionsRef.current)) {
        shouldMergePositionsRef.current = true;
        return nextGraph.nodes;
      }

      return layoutCanvasAttachments(mergeNodePositions(previousNodes, nextGraph.nodes));
    });
    setEdges(nextGraph.edges);
  }, [currentGraph, canvasScopeKey, setEdges, setNodes]);

  useEffect(() => {
    setNodes((previousNodes) =>
      previousNodes.map((node) => {
        const nextSelected = node.id === selectedNodeId;
        const nextZIndex = resolveNodeZIndex(
          node,
          selectedNodeId,
          composerTargetAgentId,
          isComposerActive,
          elevatedAgentMenuId
        );

        if (Boolean(node.selected) === nextSelected && node.zIndex === nextZIndex) {
          return node;
        }

        return {
          ...node,
          selected: nextSelected,
          zIndex: nextZIndex
        };
      })
    );
  }, [selectedNodeId, composerTargetAgentId, isComposerActive, elevatedAgentMenuId, setNodes]);

  const runSurfaceAnimationFrame = useCallback((time: number) => {
    surfaceAnimationFrameRef.current = null;
    const currentNodes = reactFlowRef.current?.getNodes();

    if (!currentNodes) {
      return;
    }

    const previousTime = surfaceAnimationPreviousTimeRef.current || time;
    const dtSeconds = Math.min(0.032, Math.max(0.008, (time - previousTime) / 1000));
    surfaceAnimationPreviousTimeRef.current = time;
    let shouldContinue = false;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const surfacePositionUpdates = new Map<string, { x: number; y: number }>();
    const nodesById = new Map(currentNodes.map((node) => [node.id, node]));
    currentNodes.forEach((node) => {
      if (node.type !== "surface-module") {
        return;
      }

      const agentNode = nodesById.get(node.data.agent.id);
      if (!agentNode || agentNode.type !== "agent") {
        surfaceSpringVelocitiesRef.current.delete(node.id);
        return;
      }

      const targetPosition = resolveSurfaceModuleAnchorPosition(
        agentNode.position,
        node.data.anchorIndex,
        agentNode.width ?? agentNode.measured?.width,
        node.data.compact
      );
      if (reduceMotion) {
        if (node.position.x !== targetPosition.x || node.position.y !== targetPosition.y) {
          surfacePositionUpdates.set(node.id, targetPosition);
        }
        return;
      }
      const springVelocity = surfaceSpringVelocitiesRef.current.get(node.id) ?? { x: 0, y: 0 };
      const nextPosition = stepSurfaceModuleSpring(
        node.position,
        targetPosition,
        springVelocity,
        dtSeconds
      );

      if (nextPosition.settled) {
        surfaceSpringVelocitiesRef.current.delete(node.id);

        if (node.position.x === targetPosition.x && node.position.y === targetPosition.y) {
          return;
        }

        surfacePositionUpdates.set(node.id, targetPosition);
        return;
      }

      shouldContinue = true;
      surfaceSpringVelocitiesRef.current.set(node.id, springVelocity);

      if (
        Math.abs(nextPosition.position.x - node.position.x) < 0.001 &&
        Math.abs(nextPosition.position.y - node.position.y) < 0.001
      ) {
        return;
      }

      surfacePositionUpdates.set(node.id, nextPosition.position);
    });

    if (surfacePositionUpdates.size > 0) {
      setNodes((latestNodes) => mergeSurfaceModulePositions(latestNodes, surfacePositionUpdates));
    }

    if (shouldContinue) {
      surfaceAnimationFrameRef.current = window.requestAnimationFrame((nextTime) => {
        surfaceAnimationRunnerRef.current(nextTime);
      });
    }
  }, [setNodes]);

  useEffect(() => {
    surfaceAnimationRunnerRef.current = runSurfaceAnimationFrame;
  }, [runSurfaceAnimationFrame]);

  useEffect(() => {
    if (
      surfaceAnimationFrameRef.current !== null ||
      !nodes.some((node) => node.type === "surface-module")
    ) {
      return;
    }

    surfaceAnimationPreviousTimeRef.current = performance.now();
    surfaceAnimationFrameRef.current = window.requestAnimationFrame((time) => {
      surfaceAnimationRunnerRef.current(time);
    });
  }, [nodes]);

  useEffect(() => () => {
    if (surfaceAnimationFrameRef.current !== null) {
      window.cancelAnimationFrame(surfaceAnimationFrameRef.current);
      surfaceAnimationFrameRef.current = null;
    }
  }, []);

  const workspaces = nodes.filter(node => node.type === "workspace");
  const workspaceFrame = workspaces.find(node => node.id === activeWorkspaceId)
    ?? (workspaces.length === 1 ? workspaces[0] : undefined);
  const workspaceFrameId = workspaceFrame?.id;
  const workspaceHeaderWidth = workspaceFrame?.data.managerHeaderWidth;
  const roster = nodes.filter(node => node.type === "agent")
    .filter(node => (!activeWorkspaceId || node.data.agent.workspaceId === activeWorkspaceId) && !node.data.pendingCreation);
  const mobileEmployee = compactManagerCanvas && !focusedAgentId
    ? roster.find(node => node.id === selectedNodeId) ?? roster.find(node => isWorkspaceManager(node.data.agent)) ?? roster[0]
    : undefined;
  const showEmployeeControls = mobileEmployee && !isComposerActive && !activeChatAgentId;

  useEffect(() => {
    if (!reactFlowRef.current) {
      return;
    }

    if (!isComposerActive && composerViewportResetNonce !== lastComposerViewportResetNonceRef.current) {
      lastComposerViewportResetNonceRef.current = composerViewportResetNonce;
      return;
    }

    lastComposerViewportResetNonceRef.current = composerViewportResetNonce;

    const timeoutId = setTimeout(() => {
      const reactFlow = reactFlowRef.current;

      if (isComposerActive && composerTargetAgentId && reactFlow) {
        const targetNode = reactFlow.getNode(composerTargetAgentId);

        if (targetNode) {
          const viewportHeight = containerRef.current?.clientHeight ?? 0;
          const composerVerticalBiasPx = Math.min(
            180,
            Math.max(104, Math.round(viewportHeight * 0.13))
          );
          const currentZoom = Math.max(reactFlow.getZoom(), 0.94);

          reactFlow.setCenter(
            targetNode.position.x + (targetNode.width ?? 212) / 2,
            targetNode.position.y + (targetNode.height ?? 220) / 2 + composerVerticalBiasPx / currentZoom,
            {
              zoom: currentZoom,
              duration: canvasDuration()
            }
          );
          return;
        }
      }

      if (frameWorkspace(reactFlow, containerRef.current, workspaceFrameId, compactManagerCanvas)) return;
      reactFlow?.fitView({
        padding: focusedAgentId ? 0.2 : workspacePadding,
        duration: canvasDuration(),
        maxZoom: focusedAgentId ? 1.05 : 0.9
      });
    }, 0);

    return () => clearTimeout(timeoutId);
  }, [focusedAgentId, composerTargetAgentId, isComposerActive, composerViewportResetNonce, canvasScopeKey, canvasInitialized, compactManagerCanvas, workspaceFrameId, workspaceHeaderWidth]);

  const createdAgentNode = nodes.find((node) =>
    node.id === recentCreatedAgentId && node.type === "agent" &&
    node.data.agent.workspaceId === activeWorkspaceId && !node.data.pendingCreation
  );
  const createdAgentId = createdAgentNode?.id;
  const createdAgentPosition = createdAgentNode?.position;
  const createdAgentWidth = createdAgentNode?.measured?.width;
  const createdAgentHeight = createdAgentNode?.measured?.height;

  useEffect(() => {
    const flow = reactFlowRef.current;
    const container = containerRef.current;
    if (!canvasInitialized || !flow || !container || isComposerActive ||
        focusedAgentId || !createdAgentId || !createdAgentPosition || !createdAgentWidth ||
        !createdAgentHeight || lastAgentRevealRef.current?.id === createdAgentId) return;

    const frame = requestAnimationFrame(() => {
      if (!container.clientWidth || !container.clientHeight) return;
      const zoom = Math.max(canvasMinZoom, Math.min(
        Math.max(flow.getZoom(), Math.min(1.02, flow.getZoom() + 0.12)),
        (container.clientWidth - 48) / createdAgentWidth,
        (container.clientHeight - 120) / createdAgentHeight
      ));
      lastAgentRevealRef.current = { id: createdAgentId, scope: canvasScopeKey, until: performance.now() + 700 };
      void flow.setCenter(
        createdAgentPosition.x + createdAgentWidth / 2,
        createdAgentPosition.y + createdAgentHeight / 2,
        {
          zoom,
          duration: canvasDuration(),
          interpolate: "linear"
        }
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [canvasInitialized, canvasMinZoom, canvasScopeKey, createdAgentHeight,
    createdAgentId, createdAgentPosition, createdAgentWidth, focusedAgentId, isComposerActive]);

  useEffect(() => {
    if (!recentDispatchId || handledDispatchIdsRef.current.has(recentDispatchId)) {
      return;
    }

    const resolvedTask = snapshot.tasks
      .filter(
        (task) =>
          !isTaskHidden(task, hiddenRuntimeIds, hiddenTaskKeys, lockedTaskKeys) &&
          !isSystemOwnedMonitorTask(task) &&
          task.dispatchId === recentDispatchId &&
          task.metadata.optimistic !== true
      )
      .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))[0];

    if (!resolvedTask) {
      return;
    }

    handledDispatchIdsRef.current.add(recentDispatchId);
    markTaskAsJustCreated(
      resolvedTask.id,
      resolveTaskOwnerId(resolvedTask),
      setJustCreatedTaskIds,
      creationTimeoutsRef,
      setFocusTaskAnchor
    );
    onSelectNode(resolvedTask.id);
  }, [snapshot.tasks, recentDispatchId, hiddenRuntimeIds, hiddenTaskKeys, lockedTaskKeys, onSelectNode]);

  useEffect(() => {
    const creationTimeouts = creationTimeoutsRef.current;

    return () => {
      creationTimeouts.forEach((timeoutId) => {
        clearTimeout(timeoutId);
      });
      creationTimeouts.clear();
    };
  }, [setCanvasZoom]);

  useEffect(() => {
    if (!focusTaskAnchor || !reactFlowRef.current) {
      return;
    }

    const targetNode = nodes.find((node) => node.id === focusTaskAnchor.taskId);

    if (!targetNode) {
      return;
    }

    const agentNode =
      focusTaskAnchor.agentId !== null
        ? nodes.find((node) => node.type === "agent" && node.id === focusTaskAnchor.agentId)
        : null;
    const width = containerRef.current?.clientWidth ?? 0;
    const taskWidth = targetNode.measured?.width ?? Math.min(400, window.innerWidth - 40);
    const left = agentNode ? Math.min(agentNode.position.x, targetNode.position.x) : targetNode.position.x;
    const right = Math.max(targetNode.position.x + taskWidth, agentNode ? agentNode.position.x + 272 : 0);
    const showPair = width >= 760 && right - left <= (width - 64) / .8;
    const centerX = showPair ? (left + right) / 2 : targetNode.position.x + taskWidth / 2;
    const centerY = targetNode.position.y + (targetNode.measured?.height ?? 144) / 2;
    const preferredZoom = Math.max(reactFlowRef.current.getZoom(), 0.88);
    const fitZoom = (width - 32) / (showPair ? right - left : taskWidth);
    reactFlowRef.current.setCenter(
      centerX,
      centerY,
      {
        zoom: width ? Math.min(fitZoom, preferredZoom) : preferredZoom,
        duration: canvasDuration()
      }
    );

    const timeoutId = setTimeout(() => {
      setFocusTaskAnchor((current) =>
        current?.taskId === focusTaskAnchor.taskId ? null : current
      );
    }, 900);

    return () => clearTimeout(timeoutId);
  }, [focusTaskAnchor, nodes]);

  useEffect(() => {
    const container = containerRef.current;

    if (!container || typeof ResizeObserver === "undefined") {
      return;
    }

    let fitTimeoutId: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      if (!reactFlowRef.current?.getNodes().length) {
        return;
      }

      if (fitTimeoutId) {
        clearTimeout(fitTimeoutId);
      }

      fitTimeoutId = setTimeout(() => {
        const reveal = lastAgentRevealRef.current;
        if (reveal?.scope === canvasScopeKey && performance.now() < reveal.until) return;
        if (frameWorkspace(reactFlowRef.current, container, workspaceFrameId, compactManagerCanvas)) return;
        reactFlowRef.current?.fitView({ padding: workspacePadding, duration: canvasDuration(), maxZoom: 0.9 });
      }, 90);
    });

    observer.observe(container);

    return () => {
      observer.disconnect();

      if (fitTimeoutId) {
        clearTimeout(fitTimeoutId);
      }
    };
  }, [canvasScopeKey, compactManagerCanvas, workspaceFrameId, workspaceHeaderWidth]);

  useEffect(() => {
    if (!hasHydratedPersistedNodePositionsRef.current) {
      return;
    }

    if (skipNextPersistRef.current) {
      skipNextPersistRef.current = false;
      return;
    }

    if (nodes.some((node) => node.dragging)) return;

    const nextPositions = extractPersistedNodePositions(nodes);
    const mergedPositions = { ...persistedNodePositionsRef.current, ...nextPositions };

    if (arePersistedNodePositionsEqual(persistedNodePositionsRef.current, mergedPositions)) {
      return;
    }

    persistedNodePositionsRef.current = mergedPositions;
    writeToLocalStorage(getNodePositionsStorageKey(canvasScopeKey), JSON.stringify(mergedPositions));
  }, [canvasScopeKey, nodes]);

  const adjustCanvasZoom = useCallback((delta: number) => {
    const reactFlow = reactFlowRef.current;

    if (!reactFlow) {
      return;
    }

    const nextZoom = Math.min(1.2, Math.max(canvasMinZoom, reactFlow.getZoom() + delta));
    setCanvasZoom(nextZoom);
    void reactFlow.zoomTo(nextZoom, { duration: canvasDuration() });
  }, [canvasMinZoom, setCanvasZoom]);

  function fitCanvasToView() {
    const reactFlow = reactFlowRef.current;

    if (!reactFlow) {
      return;
    }

    void reactFlow.fitView({
      padding: focusedAgentId ? 0.2 : compactManagerCanvas ? { top: "64px", bottom: "130px", left: "12px", right: "12px" } : workspacePadding,
      duration: canvasDuration(),
      maxZoom: focusedAgentId ? 1.05 : 0.9
    });
  }

  const activity = useCanvasActivity(nodes, edges);
  const undo = arrangement?.scope === canvasScopeKey ? arrangement.before : null;
  function arrangeCards() {
    const before = { ...persistedNodePositionsRef.current, ...extractPersistedNodePositions(nodes) };
    const next = undo ? { ...before, ...undo } : withoutVisiblePositions(nodes, before);
    const graph = currentGraph(next);
    setNodes(graph.nodes);
    setEdges(graph.edges);
    persistedNodePositionsRef.current = next;
    writeToLocalStorage(getNodePositionsStorageKey(canvasScopeKey), JSON.stringify(next));
    setArrangement(undo ? null : {
      scope: canvasScopeKey,
      before: Object.fromEntries(Object.entries(before).filter(([key]) => !(key in next)))
    });
    requestAnimationFrame(() => requestAnimationFrame(fitCanvasToView));
  }

  const zoomPercent = Math.round(canvasZoom * 100);

  return (
    <div ref={containerRef} className={cn("relative h-full w-full", className)}>
      <TaskActivityContext.Provider value={activity.report}>
        <ReactFlow
          nodes={activity.nodes}
          edges={activity.edges}
          nodeTypes={nodeTypes}
          onInit={(instance) => {
            reactFlowRef.current = instance;
            setCanvasZoom(instance.getZoom());
            setCanvasInitialized(true);
          }}
          onMove={(_, viewport) => setCanvasZoom(viewport.zoom)}
          onPointerDownCapture={(event) => {
            if (!(event.target instanceof Element)) {
              return;
            }

            if (event.target.closest(".react-flow__node")) {
              onCanvasNodePointerDownCapture?.();
            }
          }}
          elevateNodesOnSelect={false}
          autoPanOnNodeDrag={false}
          nodeDragThreshold={5}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={(_, node) => {
            if (node.type === "surface-module" || node.type === "manager-action" || node.type === "automation") {
              return;
            }

            onSelectNode(node.id);
          }}
          minZoom={canvasMinZoom}
          maxZoom={1.2}
          defaultEdgeOptions={{
            type: "simplebezier",
            markerEnd: {
              type: MarkerType.ArrowClosed,
              width: 16,
              height: 16,
              color: "var(--mission-edge-arrow)"
            },
            style: {
              strokeWidth: 2.25
            }
          }}
          edgeTypes={edgeTypes}
          defaultMarkerColor="var(--mission-edge-arrow)"
          proOptions={{ hideAttribution: true }}
          className="h-full w-full rounded-[inherit]"
        />
      </TaskActivityContext.Provider>
      {openedAutomation ? <MissionControlDialogShell open title={<span className="line-clamp-2 [overflow-wrap:anywhere]" title={openedAutomation.name}>{openedAutomation.name}</span>} icon={CalendarClock}
        description={snapshot.agents.find((agent) => agent.id === openedAutomation.agentId)?.name ?? "OpenClaw automation"}
        surfaceTheme={surfaceTheme} variant="quiet" contentClassName="sm:h-auto sm:max-h-[min(90dvh,820px)] sm:max-w-[640px]"
        headerClassName="text-left sm:px-6 [&_p]:line-clamp-1 [&_p]:[overflow-wrap:anywhere]"
        bodyClassName="min-w-0 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-5"
        onOpenChange={(open) => { if (!open) setAutomationDialog(null); }}
        onCloseAutoFocus={(event) => {
          const opener = automationDialog?.opener;
          if (!opener?.isConnected) return;
          event.preventDefault();
          opener.focus({ preventScroll: true });
        }}>
        <CanvasAutomationDetails key={openedAutomation.id} groupId={openedAutomation.id} snapshot={snapshot}
          activeWorkspaceId={snapshot.agents.find((agent) => agent.id === openedAutomation.agentId)?.workspaceId ?? activeWorkspaceId}
          workspaceSelectionReady surfaceTheme={surfaceTheme} refresh={async () => { await onRefresh?.(); }} />
      </MissionControlDialogShell> : null}
      {showEmployeeControls && (
        <section aria-label="Employee controls" className="absolute inset-x-3 bottom-2 z-20 mx-auto flex max-w-md items-center gap-1 rounded-2xl border bg-card p-1.5 text-sm text-card-foreground shadow-panel">
          <select aria-label="Focus employee" value={mobileEmployee.id}
            onChange={event => {
              onSelectNode(event.target.value);
              frameEmployee(reactFlowRef.current, containerRef.current, event.target.value, true);
            }}
            className="h-11 min-w-0 flex-1 truncate rounded-xl bg-muted px-2 font-medium">
            {roster.map(node => <option key={node.id} value={node.id}>{node.data.agent.name || node.id}</option>)}
          </select>
          {onMessageAgent && <button className="h-11 rounded-xl px-2 hover:bg-muted" onClick={() => onMessageAgent(mobileEmployee.id)}>Chat</button>}
          <Link className="inline-flex h-11 items-center rounded-xl px-2 hover:bg-muted" href={"/agents/" + encodeURIComponent(mobileEmployee.id)}>Profile</Link>
          {onCreateTaskAgent && <button className="h-11 rounded-xl bg-primary px-3 font-medium text-primary-foreground" onClick={() => onCreateTaskAgent(mobileEmployee.id)}>Task</button>}
        </section>
      )}
      <div
        className={cn(
          showEmployeeControls ? "bottom-[72px]" : "bottom-5",
          "nodrag nopan absolute z-20 flex items-center overflow-hidden rounded-xl border p-1 shadow-[0_12px_30px_rgba(0,0,0,0.20)] backdrop-blur-xl transition-[left] duration-200 motion-reduce:transition-none max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11",
          sidebarOpen
            ? "left-4 lg:left-[308px]"
            : "left-4 lg:left-[72px]",
          surfaceTheme === "light"
            ? "border-border bg-card/90 text-foreground"
            : "border-white/10 bg-slate-950/78 text-slate-100"
        )}
      >
        <button
          type="button"
          aria-label="Zoom out"
          title="Zoom out"
          disabled={canvasZoom <= canvasMinZoom}
          onClick={() => adjustCanvasZoom(-0.1)}
          className={cn(
            "inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-35",
            surfaceTheme === "light" ? "hover:bg-muted" : "hover:bg-white/[0.09]"
          )}
        >
          <Minus className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label="Fit canvas to view"
          title="Fit canvas to view"
          onClick={fitCanvasToView}
          className={cn(
            "flex h-8 min-w-12 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-semibold tabular-nums transition-colors",
            surfaceTheme === "light" ? "hover:bg-muted" : "hover:bg-white/[0.09]"
          )}
        >
          <Maximize2 className="h-3.5 w-3.5" />
          {zoomPercent}%
        </button>
        <button
          type="button"
          aria-label="Zoom in"
          title="Zoom in"
          disabled={canvasZoom >= 1.2}
          onClick={() => adjustCanvasZoom(0.1)}
          className={cn(
            "inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-35",
            surfaceTheme === "light" ? "hover:bg-muted" : "hover:bg-white/[0.09]"
          )}
        >
          <Plus className="h-4 w-4" />
        </button>
        <button type="button" onClick={arrangeCards}
          aria-label={undo ? "Undo arrangement" : "Arrange cards"}
          title={undo ? "Undo arrangement" : "Arrange tasks beside their agents"}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg hover:bg-muted focus-visible:outline-2">
          {undo ? <Undo2 className="size-4" /> : <LayoutGrid className="size-4" />}
        </button>
      </div>
    </div>
  );
}
