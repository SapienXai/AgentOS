import type { Dispatch, MutableRefObject, SetStateAction } from "react";

import type { CanvasNode, FocusTaskAnchor } from "@/components/mission-control/canvas-types";

const justCreatedTaskDurationMs = 12000;
export const automationRowHeight = 86;

export function attachedAutomationPosition(index: number, agentHeight = 460) {
  return { x: 14, y: agentHeight + 24 + index * automationRowHeight };
}

export function layoutAttachedAutomations(nodes: CanvasNode[]): CanvasNode[] {
  if (!nodes.some((node) => node.type === "automation" && node.data.attachment)) return nodes;
  const agents = new Map(nodes.filter((node) => node.type === "agent").map((node) => [node.id, node]));
  let changed = false;
  const nextNodes = nodes.map((node) => {
    if (node.type !== "automation" || !node.data.attachment || !node.parentId || node.dragging) return node;
    const { index, defaultPosition } = node.data.attachment;
    const parent = agents.get(node.parentId);
    const nextDefault = attachedAutomationPosition(index, parent?.measured?.height);
    if (nextDefault.y === defaultPosition.y) return node;
    const atDefault = node.position.x === defaultPosition.x && node.position.y === defaultPosition.y;
    changed = true;
    return {
      ...node,
      position: atDefault ? nextDefault : node.position,
      data: { ...node.data, attachment: { index, defaultPosition: nextDefault } }
    };
  });
  return changed ? nextNodes : nodes;
}

export function mergeNodePositions(previousNodes: CanvasNode[], nextNodes: CanvasNode[]) {
  const previousById = new Map(previousNodes.map((node) => [node.id, node]));
  const previousTasksByRequestId = new Map(
    previousNodes.flatMap((node) => {
      if (node.type !== "task") return [];
      const requestId = readTaskRequestId(node.data.task);
      return requestId ? [[requestId, node] as const] : [];
    })
  );

  return nextNodes.map((node) => {
    const previous = previousById.get(node.id) ?? (
      node.type === "task"
        ? previousTasksByRequestId.get(readTaskRequestId(node.data.task) ?? "")
        : undefined
    );

    if (!previous || previous.type !== node.type || previous.parentId !== node.parentId) {
      return node;
    }

    if (node.type === "workspace") {
      return {
        ...node,
        width: node.width ?? previous.width,
        height: node.height ?? previous.height,
        measured: previous.measured ?? node.measured,
        selected: previous.selected ?? node.selected
      };
    }

    const selected = previous.selected ?? node.selected;
    const zIndex = previous.selected ? previous.zIndex : node.zIndex;
    if (node.type === "automation" && previous.type === "automation" && node.data.attachment && previous.data.attachment) {
      node = { ...node, data: {
        ...node.data,
        attachment: { ...node.data.attachment, defaultPosition: previous.data.attachment.defaultPosition }
      } };
    }

    const auto = previous.type === "agent" || previous.type === "task" ? previous.data.defaultPosition : undefined;
    const followLayout = auto && !previous.dragging && previous.position.x === auto.x && previous.position.y === auto.y;
    return {
      ...node,
      position: followLayout ? node.position : previous.position,
      width: previous.width ?? node.width,
      height: previous.height ?? node.height,
      measured: previous.measured ?? node.measured,
      dragging: previous.dragging ?? node.dragging,
      selected,
      zIndex
    };
  });
}

function readTaskRequestId(task: unknown): string | null {
  if (!task || typeof task !== "object") return null;
  const metadata = (task as { metadata?: unknown }).metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const values = metadata as Record<string, unknown>;
  const requestId = values.clientRequestId ?? values.optimisticRequestId;
  return typeof requestId === "string" && requestId.trim() ? requestId.trim() : null;
}

export function resolveNodeZIndex(
  node: CanvasNode,
  selectedNodeId: string | null,
  composerTargetAgentId: string | null,
  isComposerActive: boolean,
  elevatedAgentMenuId: string | null = null
) {
  if (node.type === "workspace") {
    return 0;
  }

  if (node.type === "agent") {
    if (elevatedAgentMenuId === node.id) {
      return 160;
    }

    if (isComposerActive && composerTargetAgentId === node.id && selectedNodeId === node.id) {
      return 65;
    }

    if (selectedNodeId === node.id) {
      return 60;
    }

    if (node.data.creationPulse) {
      return 58;
    }

    if (isComposerActive && composerTargetAgentId === node.id) {
      return 55;
    }

    if (node.data.taskFocused) {
      return 48;
    }

    if ((node.data.activeTaskCount ?? 0) > 0) {
      return 24;
    }

    return 10;
  }

  if (node.type === "surface-module") {
    if (elevatedAgentMenuId === node.data.agent.id) {
      return 150;
    }

    if (node.data.variant === "add") {
      if (isComposerActive && composerTargetAgentId === node.data.agent.id && selectedNodeId === node.id) {
        return 65;
      }

      if (selectedNodeId === node.id) {
        return 60;
      }

      if (isComposerActive && composerTargetAgentId === node.data.agent.id) {
        return 55;
      }

      return 20;
    }

    if (isComposerActive && composerTargetAgentId === node.data.agent.id && selectedNodeId === node.id) {
      return 65;
    }

    if (selectedNodeId === node.id) {
      return 60;
    }

    if (isComposerActive && composerTargetAgentId === node.data.agent.id) {
      return 55;
    }

    return 18;
  }

  if (node.id === selectedNodeId) {
    return 60;
  }

  if (node.data.pendingCreation) {
    return 40;
  }

  if (node.data.justCreated) {
    return 28;
  }

  return 10;
}

export function markTaskAsJustCreated(
  taskId: string,
  agentId: string | null,
  setJustCreatedTaskIds: Dispatch<SetStateAction<string[]>>,
  creationTimeoutsRef: MutableRefObject<Map<string, ReturnType<typeof setTimeout>>>,
  setFocusTaskAnchor: Dispatch<SetStateAction<FocusTaskAnchor | null>>
) {
  setJustCreatedTaskIds((current) => (current.includes(taskId) ? current : [...current, taskId]));
  setFocusTaskAnchor({
    taskId,
    agentId
  });

  const existingTimeout = creationTimeoutsRef.current.get(taskId);
  if (existingTimeout) {
    clearTimeout(existingTimeout);
  }

  const timeoutId = setTimeout(() => {
    setJustCreatedTaskIds((current) => current.filter((id) => id !== taskId));
    creationTimeoutsRef.current.delete(taskId);
  }, justCreatedTaskDurationMs);

  creationTimeoutsRef.current.set(taskId, timeoutId);
}
