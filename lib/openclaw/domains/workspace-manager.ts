import type { OpenClawAgent } from "@/lib/openclaw/types";

export const workspaceManagerRole = "Workspace Manager";
export const workspaceManagerKey = "workspace-manager";
export const workspaceManagerConnectionTools = ["conversations_list", "conversations_send", "automations"] as const;

export function isWorkspaceManager(agent: Pick<OpenClawAgent, "id" | "kind">) {
  return agent.kind !== "system" && agent.id.endsWith(`-${workspaceManagerKey}`);
}
