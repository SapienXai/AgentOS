"use client";

import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { createDashboardStream, DashboardStreamContext } from "@/hooks/use-mission-control-data";
import { useInstanceProtection } from "@/components/auth/instance-protection-provider";

export type TaskDraft = {
  goal: string;
  coordinateTeam?: boolean;
  expectedOutcome: string;
  acceptanceCriteria: string;
  agentId: string;
  mode: "standard" | "isolated-worktree";
  request?: { signature: string; id: string };
};

const Drafts = createContext<Map<string, TaskDraft> | null>(null);

// Never persist operator instructions in browser storage or share them across sessions.
export function WorkspaceSessionProvider({ children }: { children: ReactNode }) {
  const { status } = useInstanceProtection();
  const scope = JSON.stringify([status?.actorId, status?.username, status?.role, status?.protectionEnabled, status?.authenticated, status?.locked]);
  // Recreate session data without unmounting in-progress first-run setup.
  const session = useMemo(() => ({
    scope, drafts: new Map<string, TaskDraft>(), stream: createDashboardStream()
  }), [scope]);
  const { drafts, stream } = session;
  useEffect(() => stream.close, [stream]);
  return (
    <DashboardStreamContext.Provider value={stream}>
      <Drafts.Provider value={drafts}>{children}</Drafts.Provider>
    </DashboardStreamContext.Provider>
  );
}

export function useTaskDrafts() {
  const drafts = useContext(Drafts);
  if (!drafts) throw new Error("Missing task draft provider");
  return drafts;
}
