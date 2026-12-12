"use client";

import { useEffect, useState } from "react";
import type { WorkforceMissionListResponse } from "@/lib/agentos/workforce/types";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";

// Use the same mission projection as Needs you. Raw stalled runs omit approvals
// and may count several child runs belonging to a single task.
export function taskRevision(snapshot: MissionControlSnapshot, workspace: string | null) {
  return JSON.stringify(snapshot.tasks
    .filter(task => !workspace || task.workspaceId === workspace || !task.workspaceId)
    .map(task => [task.key, task.status, task.updatedAt, task.updateCount, task.artifactCount, task.warningCount]));
}

export function useTaskSummary(snapshot: MissionControlSnapshot, workspace: string | null, generation: number) {
  const revision = taskRevision(snapshot, workspace);
  const [last, setLast] = useState<{ workspace: string | null; summary: WorkforceMissionListResponse["summary"] }>();
  const ready = snapshot.mode === "live";
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({ summary: "1" });
      if (workspace) params.set("workspaceId", workspace);
      try {
        const response = await fetch("/api/missions?" + params, { cache: "no-store", signal: controller.signal });
        const summary = response.ok ? (await response.json()).summary : null;
        if (!controller.signal.aborted) setLast(Number.isSafeInteger(summary?.needsYou) ? { workspace, summary } : undefined);
      } catch {
        if (!controller.signal.aborted) setLast(undefined);
      }
    }, 350);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [ready, revision, workspace, generation]);
  return ready && last?.workspace === workspace ? last.summary : undefined;
}
