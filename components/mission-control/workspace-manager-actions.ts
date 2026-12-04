import { BookOpen, BriefcaseBusiness, Link2, Play, Sparkles } from "lucide-react";

import type { WorkItemRecord } from "@/lib/agentos/contracts";

const learn = {
  id: "learn",
  title: "Learn the project",
  icon: BookOpen,
  goal: "Read docs/brief.md and the approved project files and references. Use official evidence to write a concise, source-linked product brief and identify approved reusable brand materials. Save the result in the task's deliverables folder. Distinguish verified facts, proposed wording, and information still needed."
} as const;

const connect = {
  id: "connect",
  title: "Connect accounts",
  icon: Link2,
  goal: "Determine which accounts or channels are needed for this project's next objective. Inspect available native connection options without accessing unrelated accounts. If setup requires the owner, give the exact next action and continue any authorized independent work. Never ask for secrets or send a message."
} as const;

export const initialManagerActions = [
  learn,
  connect,
  {
    id: "equip",
    title: "Equip for growth",
    icon: Sparkles,
    goal: "Inspect effective skills and tools against the project's growth priorities. Use the capabilities already available to produce something useful. If an additional capability is necessary, request the exact native change for owner approval using the openclaw tool when available. Do not install anything directly."
  },
  {
    id: "hire",
    title: "Hire a specialist",
    icon: BriefcaseBusiness,
    goal: "Identify a useful bounded task from the project brief. Use a same-project temporary subagent when it adds value and incorporate its result. Propose a persistent role only when there is ongoing work for it. Request the exact native change with project placement and owner approval; report the native outcome."
  },
  {
    id: "start",
    title: "Start working",
    icon: Play,
    goal: "Use the owner's project brief and any existing evidence to choose and carry out one useful authorized task. Save a concrete deliverable and verify the result. Ask only for a detail that materially changes the work."
  }
] as const;

const review = {
  ...learn,
  id: "review",
  title: "Review project knowledge",
  goal: "Review the existing source-linked project brief against the project's current official sources. Record changes, new evidence and unresolved gaps. Keep established facts and their provenance accessible in the workspace."
} as const;

const useConnection = {
  ...connect,
  id: "use-connection",
  title: "Review connected resources",
  goal: "Review the connections explicitly granted to this project and identify the next useful read-only operation. If an authenticated read requires a task-bound account approval, request it through the secure connection flow. Do not send messages or change account state."
} as const;

export type ManagerAction = typeof initialManagerActions[number] | typeof review | typeof useConnection;
export type ManagerActionDispatch = { action: ManagerAction; agentId: string; workspaceId: string };

export function getManagerActionRequestId(agentId: string, action: ManagerAction) {
  return `workspace-manager:${agentId}:${action.id}`;
}

export function readManagerTaskRequestId(task: WorkItemRecord) {
  const requestId = task.metadata.clientRequestId ?? task.metadata.optimisticRequestId;
  return typeof requestId === "string" && requestId.startsWith("workspace-manager:") ? requestId : null;
}

export function getManagerActions(agentId: string, tasks: WorkItemRecord[], connected: boolean): readonly ManagerAction[] {
  const learned = tasks.some((task) =>
    readManagerTaskRequestId(task) === getManagerActionRequestId(agentId, learn) &&
    task.status === "completed" && task.artifactCount > 0
  );
  return initialManagerActions.map((action) =>
    action.id === "learn" && learned ? review : action.id === "connect" && connected ? useConnection : action
  );
}
