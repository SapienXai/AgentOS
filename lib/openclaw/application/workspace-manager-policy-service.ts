import "server-only";

import { constants } from "node:fs";
import { appendFile, readFile, realpath } from "node:fs/promises";
import path from "node:path";

import { buildAgentPolicySkillId } from "@/lib/openclaw/domains/agent-config";
import { isWorkspaceManager, workspaceManagerAutomationInstructions, workspaceManagerHiringInstructions, workspaceManagerWorkInstructions } from "@/lib/openclaw/domains/workspace-manager";

const managerPolicyAnchor = "You are the Workspace Manager for this project.";

/** Bring existing generated Manager skills up to date without replacing local notes. */
export async function refreshWorkspaceManagerPolicy(agentId: string, workspacePath: string) {
  if (!isWorkspaceManager({ id: agentId, kind: undefined }) || !path.isAbsolute(workspacePath)) return;
  const canonicalWorkspace = await realpath(workspacePath);
  const filePath = path.join(canonicalWorkspace, "skills", buildAgentPolicySkillId(agentId), "SKILL.md");
  const resolved = await realpath(filePath).catch(() => null);
  if (resolved !== filePath) return;
  const content = await readFile(filePath, "utf8");
  if (!content.includes(managerPolicyAnchor)) return;
  const missing = [workspaceManagerHiringInstructions, workspaceManagerAutomationInstructions, workspaceManagerWorkInstructions]
    .filter((instructions) => !content.includes(instructions));
  if (!missing.length) return;
  await appendFile(filePath, `\n\n${missing.join("\n\n")}\n`, {
    encoding: "utf8",
    flag: constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW
  });
}
