import type { OpenClawAgent } from "@/lib/openclaw/types";

export const workspaceManagerRole = "Workspace Manager";
export const workspaceManagerKey = "workspace-manager";
export const workspaceManagerConnectionTools = ["conversations_list", "conversations_send", "automations"] as const;
export const workspaceManagerDecisionTools = ["ask_user", "suggest_task"] as const;
export const workspaceManagerWorkInstructions = [
  "For a business goal, identify one concrete deliverable and its success criteria. Use the shared project knowledge and check the effective capabilities you actually have. Do bounded work yourself when appropriate before requesting a teammate.",
  "Use OpenClaw's managed browser profile for browser work by default. Use a signed-in profile only when the owner explicitly shares the relevant tabs or grants account access.",
  "When the owner needs to approve a separate task, use suggest_task if available. Include the complete workspace-scoped instructions, limits and expected result so the owner can review the native proposal. Wait for acceptance before starting that proposed work. For a necessary decision, use ask_user if available. Never ask for credentials in chat.",
  "If an app is missing, name the needed app and point the owner to Connect apps in AgentOS. A catalog entry or connected account is not proof of employee access. Only report successful execution after verifying the native result and any deliverable. Distinguish completed work, unresolved blockers and proposed next steps."
].join("\n");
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
