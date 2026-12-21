import { createContext, useCallback, useMemo, useState } from "react";
import type { CanvasEdge, CanvasNode } from "./canvas-types";
import { isSystemOwnedMonitorTask } from "@/lib/openclaw/domains/operation-task-projection";

export const TaskActivityContext = createContext<((id: string, active: boolean | null) => void) | null>(null);

// A task feed can observe a transition before the next workspace snapshot.
// Only project discrepancies, keeping filtered tasks in the owner's total.
export function useCanvasActivity(nodes: CanvasNode[], edges: CanvasEdge[]) {
  const [changes, setChanges] = useState(() => new Map<string, boolean>());
  const report = useCallback((id: string, active: boolean | null) => {
    setChanges(current => {
      if ((current.get(id) ?? null) === active) return current;
      const next = new Map(current);
      if (active === null) next.delete(id);
      else next.set(id, active);
      return next;
    });
  }, []);

  return useMemo(() => {
    if (!changes.size) return { nodes, edges, report };
    const tasks = new Map(nodes.filter(node => node.type === "task").map(node => [node.id, node.data.task]));
    const delta = new Map<string, number>();
    const titles = new Map<string, string>();
    const projectedEdges = edges.map(edge => {
      if (!edge.data?.taskConnection) return edge;
      const active = changes.get(edge.target) ?? Boolean(edge.animated);
      const task = tasks.get(edge.target);
      if (task && !isSystemOwnedMonitorTask(task)) {
        if (active) titles.set(edge.source, task.title);
        if (active !== edge.animated) delta.set(edge.source, (delta.get(edge.source) ?? 0) + (active ? 1 : -1));
      }
      return active === edge.animated ? edge : { ...edge, animated: active };
    });
    const projectedNodes = nodes.map(node => node.type === "agent" && delta.has(node.id)
      ? { ...node, data: { ...node.data, activeTaskCount: (node.data.activeTaskCount ?? 0) + delta.get(node.id)!,
          activeTaskTitle: titles.get(node.id) } }
      : node);
    return { nodes: projectedNodes, edges: projectedEdges, report };
  }, [changes, nodes, edges, report]);
}
