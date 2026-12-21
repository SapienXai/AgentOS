import type { Edge, Node } from "@xyflow/react";
import type { ManagerSetupRequest } from "@/components/mission-control/workspace-manager-actions";
import type { AutomationCard } from "@/lib/agentos/operations/types";

import type {
  MissionControlSurfaceProvider,
  ModelRecord,
  AgentInboxRecord,
  AgentRecord,
  RuntimeActivityRecord,
  WorkItemRecord,
  WorkspaceRecord
} from "@/lib/agentos/contracts";

export type WorkspaceNodeData = Record<string, unknown> & {
  workspace: WorkspaceRecord;
  managerCanvas?: boolean;
  managerHeaderWidth?: number;
  surfaceTheme?: "dark" | "light";
  emphasis: boolean;
  taskCardCount: number;
  activeTaskCardCount: number;
  taskCardsHidden: boolean;
  taskCardFilter: WorkspaceTaskCardFilter;
  showBackgroundActivity?: boolean;
  onBackgroundActivityChange?: (show: boolean) => void;
  agents: AgentRecord[];
  models: ModelRecord[];
  openMenu: WorkspaceMenuState | null;
  onMenuChange?: (menu: WorkspaceMenuState | null) => void;
  onTaskCardFilterChange?: (filter: WorkspaceTaskCardFilter) => void;
  onOpenWorkspaceContextEngine?: (workspaceId: string) => void;
  onCreateAgent?: (workspaceId: string) => void;
  onAddModel?: (workspaceId: string) => void;
  onSelectEntity?: (entityId: string) => void;
};

export type WorkspaceTaskCardFilter = "all" | "active" | "hidden";

export type WorkspaceMenuKind = "agents" | "models" | "runs";

export type WorkspaceMenuState = {
  workspaceId: string;
  kind: WorkspaceMenuKind;
  position: { left: number; top: number };
};

export type AgentDetailFocus = "skills" | "tools" | "sessions";
export type AppConnectionState = "ready" | "checking" | "attention" | "host-connected";

export type AgentSurfaceBadge = {
  provider: MissionControlSurfaceProvider;
  label: string;
  count: number;
  roleLabel: string;
  roleTone?: "primary" | "owner" | "delegate" | "mixed";
  accentColor?: string | null;
  surfaceNames?: string[];
  connectionState?: AppConnectionState;
  active?: boolean;
};

export type AgentAccountBadge = {
  id: string;
  serviceId: string;
  serviceName: string;
  primaryDomain: string;
  browserProfileName: string;
  count: number;
  roleLabel: string;
  accentColor?: string | null;
  accountNames?: string[];
};

export type AgentNodeData = Record<string, unknown> & {
  defaultPosition?: { x: number; y: number };
  employeeRowPosition?: PersistedNodePosition;
  agent: AgentRecord;
  surfaceTheme?: "light" | "dark";
  modelLabel: string;
  emphasis: boolean;
  focused?: boolean;
  pendingCreation?: boolean;
  creationWarning?: string | null;
  composerFocused?: boolean;
  taskFocused?: boolean;
  creationPulse?: boolean;
  activeTaskCount?: number;
  activeTaskTitle?: string;
  backgroundTasks?: WorkItemRecord[];
  onInspectBackgroundTask?: TaskNodeData["onInspect"];
  onReviewBackgroundTask?: (task: WorkItemRecord) => void;
  chatOpen?: boolean;
  agentInboxItems?: AgentInboxRecord[];
  crossAgentTargetIds?: string[];
  relativeTimeReferenceMs: number;
  surfaceBadges?: AgentSurfaceBadge[];
  accountBadges?: AgentAccountBadge[];
  onMessage?: (agentId: string) => void;
  onCreateTask?: (agentId: string) => void;
  onEdit?: (agentId: string) => void;
  onDelete?: (agentId: string) => void;
  onFocus?: (agentId: string) => void;
  onConfigureModel?: (agentId: string) => void;
  onConfigureCapabilities?: (agentId: string, focus: "skills" | "tools") => void;
  onOpenContextEngine?: (agentId: string) => void;
  onRefresh?: () => Promise<void> | void;
  onConnectionMenuOpenChange?: (agentId: string, open: boolean) => void;
  onInspect?: (agentId: string, focus: AgentDetailFocus) => void;
  onOpenWorkspaceChannels?: (workspaceId?: string, agentId?: string, provider?: string) => void;
  onOpenAccounts?: (workspaceId?: string, agentId?: string) => void;
};

export type SurfaceTetherNodeData = Record<string, unknown> & {
  agent: AgentRecord;
  emphasis: boolean;
  provider?: MissionControlSurfaceProvider;
  label: string;
  variant?: "surface" | "account" | "add";
  anchorIndex: number;
  compact?: boolean;
  surfaceCount: number;
  surfaceNames: string[];
  roleLabel: string;
  roleTone: "primary" | "owner" | "delegate" | "mixed";
  accentColor?: string | null;
  accountId?: string;
  accountServiceId?: string;
  accountServiceName?: string;
  accountPrimaryDomain?: string;
  accountBrowserProfileName?: string;
  actionLabel?: string;
  connectionState?: AppConnectionState;
  statusLabel?: string;
  active?: boolean;
  surfaceTheme?: "dark" | "light";
  onClick?: () => void;
};

export type RuntimeNodeData = Record<string, unknown> & {
  runtime: RuntimeActivityRecord;
  emphasis: boolean;
  pendingCreation?: boolean;
  justCreated?: boolean;
  onReply?: (runtime: RuntimeActivityRecord) => void;
  onCopyPrompt?: (runtime: RuntimeActivityRecord) => void;
  onHide?: (runtimeId: string) => void;
};

export type TaskNodeData = Record<string, unknown> & {
  defaultPosition?: { x: number; y: number };
  task: WorkItemRecord;
  employee?: import("@/lib/agentos/contracts").AgentRecord;
  surfaceTheme?: "dark" | "light";
  agentThemeRgb?: string;
  workspacePath?: string;
  emphasis: boolean;
  relativeTimeReferenceMs: number;
  pendingCreation?: boolean;
  justCreated?: boolean;
  managerCanvas?: boolean;
  connectionOnRight?: boolean;
  locked?: boolean;
  onInspect?: (task: WorkItemRecord, target: "overview" | "direction" | "output" | "result" | "files", activeCard?: TaskCardInspectorContext | null) => void;
  onActiveCardChange?: (task: WorkItemRecord, activeCard: TaskCardInspectorContext | null) => void;
  onReviewTask?: (task: WorkItemRecord) => void;
  onReply?: (task: WorkItemRecord) => void;
  onCopyPrompt?: (task: WorkItemRecord) => void;
  onHide?: (task: WorkItemRecord) => void;
  onToggleLock?: (task: WorkItemRecord) => void;
  onAbortTask?: (task: WorkItemRecord) => void;
  onRefresh?: () => Promise<void> | void;
};

export type TaskCardInspectorContext = {
  taskId: string;
  cardNumber: number;
  followUpIndex: number | null;
  message?: string | null;
  runId?: string | null;
  sessionId?: string | null;
  status?: string | null;
  summary?: string | null;
  createdAt?: string | null;
};

export type ModelNodeData = Record<string, unknown> & {
  model: ModelRecord;
  emphasis: boolean;
};

export type MissionEdgeData = {
  taskConnection?: boolean;
  managerAnchor?: "top" | "left" | "right" | "bottom";
  composerFocused?: boolean;
  taskFocused?: boolean;
  surfaceTether?: boolean;
  pendingSurfaceTether?: boolean;
  surfaceAccentColor?: string | null;
  agentThemeRgb?: string | null;
};

type WorkspaceCanvasNode = Node<WorkspaceNodeData, "workspace">;
type AgentCanvasNode = Node<AgentNodeData, "agent">;
type SurfaceTetherCanvasNode = Node<SurfaceTetherNodeData, "surface-module">;
type TaskCanvasNode = Node<TaskNodeData, "task">;
export type ManagerActionNodeData = Record<string, unknown> & ManagerSetupRequest & {
  disabled: boolean;
  onRequest: (event: ManagerSetupRequest) => void;
};
type ManagerActionCanvasNode = Node<ManagerActionNodeData, "manager-action">;
export type AutomationNodeData = Record<string, unknown> & {
  automation: AutomationCard;
  targetSide: "right" | "left" | "top";
  attachment?: { index: number; defaultPosition: PersistedNodePosition };
  onOpen: (automation: AutomationCard) => void;
};
type AutomationCanvasNode = Node<AutomationNodeData, "automation">;

export type CanvasEdge = Edge<MissionEdgeData, "simplebezier">;
export type CanvasNode = WorkspaceCanvasNode | AgentCanvasNode | SurfaceTetherCanvasNode | TaskCanvasNode | ManagerActionCanvasNode | AutomationCanvasNode;
export type PersistedNodePosition = {
  x: number;
  y: number;
};
export type SpringVelocity = {
  x: number;
  y: number;
};
export type PersistedNodePositionMap = Record<string, PersistedNodePosition>;
export type FocusTaskAnchor = {
  taskId: string;
  agentId: string | null;
};
