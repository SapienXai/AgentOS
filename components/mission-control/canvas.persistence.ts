import type { ManagerSetupRequest } from "@/components/mission-control/workspace-manager-actions";
import type {
  CanvasNode,
  PersistedNodePosition,
  PersistedNodePositionMap,
  WorkspaceTaskCardFilter
} from "@/components/mission-control/canvas-types";
import type { AgentRecord, WorkItemRecord } from "@/lib/agentos/contracts";

export const emptyPersistedNodePositions: PersistedNodePositionMap = {};

const nodePositionsStorageKey = "mission-control-node-positions:v4";
const legacyNodePositionsStorageKey = "mission-control-node-positions";
export const workspaceTaskCardFiltersStorageKey = "mission-control-workspace-task-card-filters:v1";

export function parseWorkspaceTaskCardFilters(raw: string | null) {
  if (!raw) return {} as Record<string, WorkspaceTaskCardFilter>;

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {} as Record<string, WorkspaceTaskCardFilter>;
    }

    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, WorkspaceTaskCardFilter] =>
          Boolean(entry[0]) && (entry[1] === "all" || entry[1] === "active" || entry[1] === "hidden")
      )
    );
  } catch {
    return {} as Record<string, WorkspaceTaskCardFilter>;
  }
}

export function readWorkspaceTaskCardFilters() {
  return parseWorkspaceTaskCardFilters(readFromLocalStorage(workspaceTaskCardFiltersStorageKey));
}

export function writeWorkspaceTaskCardFilters(filters: Record<string, WorkspaceTaskCardFilter>) {
  writeToLocalStorage(workspaceTaskCardFiltersStorageKey, JSON.stringify(filters));
}

export function readPersistedNodePositions(scopeKey: string) {
  const scopedRaw = readFromLocalStorage(getNodePositionsStorageKey(scopeKey));
  if (scopedRaw !== null) {
    return parsePersistedNodePositions(scopedRaw);
  }

  if (scopeKey !== "all") {
    const legacyRaw = readFromLocalStorage(legacyNodePositionsStorageKey);
    if (legacyRaw !== null) {
      return parsePersistedNodePositions(legacyRaw);
    }
  }

  return {} as PersistedNodePositionMap;
}

export function extractPersistedNodePositions(nodes: CanvasNode[]) {
  return Object.fromEntries(
    nodes
      .filter(isPersistableCanvasNode)
      .filter((node) => {
        const defaultPosition = node.type === "automation" ? node.data.attachment?.defaultPosition :
          node.type === "agent" || node.type === "task" ? node.data.defaultPosition : undefined;
        return !defaultPosition || node.position.x !== defaultPosition.x || node.position.y !== defaultPosition.y;
      })
      .map((node) => [
        resolveNodePersistedPositionKey(node),
        {
          x: node.position.x,
          y: node.position.y
        }
      ])
  ) as PersistedNodePositionMap;
}

export function arePersistedNodePositionsEqual(
  left: PersistedNodePositionMap,
  right: PersistedNodePositionMap
) {
  const leftEntries = Object.entries(left);
  const rightEntries = Object.entries(right);

  if (leftEntries.length !== rightEntries.length) {
    return false;
  }

  return leftEntries.every(([key, value]) => {
    const target = right[key];
    return target && target.x === value.x && target.y === value.y;
  });
}

export function parsePersistedNodePositions(raw: string) {
  try {
    const parsed = JSON.parse(raw) as unknown;

    if (!parsed || typeof parsed !== "object") {
      return {} as PersistedNodePositionMap;
    }

    const entries = Object.entries(parsed as Record<string, unknown>).filter(([, value]) => {
      return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as PersistedNodePosition).x === "number" &&
        Number.isFinite((value as PersistedNodePosition).x) &&
        typeof (value as PersistedNodePosition).y === "number" &&
        Number.isFinite((value as PersistedNodePosition).y)
      );
    });

    return Object.fromEntries(entries) as PersistedNodePositionMap;
  } catch {
    return {} as PersistedNodePositionMap;
  }
}

export function getNodePositionsStorageKey(scopeKey: string) {
  return `${nodePositionsStorageKey}:${scopeKey}`;
}

export function resolvePersistedPosition(
  persistedKey: string,
  fallback: PersistedNodePosition,
  persistedNodePositions: PersistedNodePositionMap,
  legacyPersistedKey?: string
) {
  const saved =
    persistedNodePositions[persistedKey] ||
    (legacyPersistedKey ? persistedNodePositions[legacyPersistedKey] : undefined);

  if (!saved) {
    return fallback;
  }

  return { x: saved.x, y: saved.y };
}

type PersistableCanvasNode = Extract<CanvasNode, { type: "agent" | "task" | "manager-action" | "automation" }>;

function isPersistableCanvasNode(node: CanvasNode): node is PersistableCanvasNode {
  return node.type === "agent" || node.type === "task" || node.type === "manager-action" || node.type === "automation";
}

export function resolveNodePersistedPositionKey(node: PersistableCanvasNode) {
  if (node.type === "agent") {
    return toPersistedAgentPositionKey(node.data.agent);
  }
  if (node.type === "automation") return node.parentId ? toAttachedAutomationPositionKey(node.id) : node.id;

  return node.type === "manager-action"
    ? toPersistedManagerSetupPositionKey(node.data)
    : toPersistedTaskPositionKey(node.data.task, node.data.managerCanvas);
}

export function toAttachedAutomationPositionKey(nodeId: string) {
  return `attached:${nodeId}`;
}

export function toPersistedAgentPositionKey(agent: AgentRecord) {
  return `agent:${agent.workspaceId}:${agent.id}`;
}

export function toLegacyPersistedAgentPositionKey(agentId: string) {
  return `agent:${agentId}`;
}

export function toPersistedTaskPositionKey(task: WorkItemRecord, managerCanvas = false) {
  return `${managerCanvas ? "manager-task" : "task"}:${task.workspaceId || "global"}:${task.key}`;
}

export function toPersistedManagerSetupPositionKey({ topic, agentId, workspaceId }: ManagerSetupRequest) {
  return `manager-setup:v2:${workspaceId}:${agentId}:${topic.id}`;
}

export function toLegacyPersistedTaskPositionKey(taskId: string) {
  return `task:${taskId}`;
}

export function readFromLocalStorage(key: string) {
  const storage = globalThis.localStorage;

  if (!storage || typeof storage.getItem !== "function") {
    return null;
  }

  return storage.getItem(key);
}

export function writeToLocalStorage(key: string, value: string) {
  const storage = globalThis.localStorage;

  if (!storage || typeof storage.setItem !== "function") {
    return;
  }

  storage.setItem(key, value);
}


const backgroundActivityStorageKey = "mission-control-background-activity:v1";

export function parseBackgroundActivityVisibility(raw: string | null): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([key, value]) => key.length > 0 && typeof value === "boolean"));
  } catch { return {}; }
}

export function readBackgroundActivityVisibility() {
  return parseBackgroundActivityVisibility(readFromLocalStorage(backgroundActivityStorageKey));
}

export function writeBackgroundActivityVisibility(value: Record<string, boolean>) {
  writeToLocalStorage(backgroundActivityStorageKey, JSON.stringify(value));
}

// Only reset the visible cards. Hidden work, locked tasks and other workspaces
// share this storage key and must retain their positions.
export function withoutVisiblePositions(nodes: CanvasNode[], positions: PersistedNodePositionMap) {
  const next = { ...positions };
  for (const node of nodes) {
    if (!isPersistableCanvasNode(node) || (node.type === "task" && node.data.locked)) continue;
    delete next[resolveNodePersistedPositionKey(node)];
    if (node.type === "agent") delete next[toLegacyPersistedAgentPositionKey(node.id)];
    if (node.type === "task") delete next[toLegacyPersistedTaskPositionKey(node.id)];
    if (node.type === "automation") delete next[node.id];
  }
  return next;
}
