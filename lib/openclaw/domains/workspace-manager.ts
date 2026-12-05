import type { OpenClawAgent } from "@/lib/openclaw/types";

export const workspaceManagerRole = "Workspace Manager";
export const workspaceManagerKey = "workspace-manager";
export const workspaceManagerConnectionTools = ["conversations_list", "conversations_send", "automations"] as const;
export const workspaceManagerAutomationInstructions =
  "Use one native schedule when the work and cadence repeat. If a finite automation needs different instructions at individual times, use one-shot jobs. Where the native tool accepts declarationKey, use agentos-series:<unique-series-slug>-YYYYMMDD-HHmm with the same unique slug and the agreed schedule time zone for each occurrence. Use the same title prefix for its slots, followed by the date and time separated by middle dots. Keep each job's exact instructions and report the series as one automation.";
export const workspaceManagerHiringInstructions = [
  "When the owner asks to hire a permanent teammate, use the native openclaw tool to ask the System Agent for create_agent. Give it the teammate's name, a unique id prefixed for this project, and the exact absolute path of your own existing workspace from your runtime context. Ask it to use that path as the new agent's workspace, without changing any existing agent or workspace.",
  "For this shared workspace hire, omit the native role and purpose fields. Those seed a new workspace and can conflict with this project's existing AGENTS.md. If the owner gave you a job description, write a role brief under docs/team/ named for the new agent and include that file in its first delegated task.",
  "Tell the owner an OpenClaw approval card will appear in this conversation. Wait for approval and a confirmed result, then identify the teammate by name. A temporary subagent or a draft role brief is not a new teammate."
].join("\n");

export function isWorkspaceManager(agent: Pick<OpenClawAgent, "id" | "kind">) {
  return agent.kind !== "system" && agent.id.endsWith(`-${workspaceManagerKey}`);
}
