import "server-only";

import { z } from "zod";
import { workspaceManagerKey, workspaceManagerRole } from "@/lib/openclaw/domains/workspace-manager";
import type { WorkspaceCreateInput } from "@/lib/openclaw/types";

const publicSourceUrl = z.string().trim().max(2048).url().refine((value) => {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}, "Enter a link without credentials.");

export const workspaceManagerCreationSchema = z.object({
  experience: z.literal("manager-first"),
  name: z.string().trim().min(1).max(44),
  brief: z.string().trim().max(4000).optional(),
  website: publicSourceUrl.optional(),
  repository: publicSourceUrl.optional(),
  requestId: z.string().uuid()
}).strict();

export function buildWorkspaceManagerCreationInput(
  input: z.infer<typeof workspaceManagerCreationSchema>
): WorkspaceCreateInput {
  const createdAt = new Date().toISOString();
  const knowledgeSources: NonNullable<WorkspaceCreateInput["knowledgeSources"]> = [];
  if (input.website) {
    knowledgeSources.push({
      id: "project-website",
      kind: "website",
      label: "Project website",
      summary: "Website supplied by the workspace owner.",
      locator: { kind: "website", url: input.website },
      details: [],
      createdAt,
      provenance: "operator",
      status: "ready"
    });
  }
  if (input.repository) {
    knowledgeSources.push({
      id: "project-repository",
      kind: "repository",
      label: "Project repository",
      summary: "Repository supplied by the workspace owner.",
      locator: { kind: "repository", remoteUrl: input.repository },
      details: [],
      createdAt,
      provenance: "operator",
      status: "ready"
    });
  }
  return {
    name: input.name,
    brief: input.brief,
    directory: `project-${input.requestId}`,
    materialization: { mode: "empty" },
    creation: { source: "manager-first", idempotencyKey: input.requestId },
    teamPreset: "solo",
    rules: { workspaceOnly: true, generateStarterDocs: true, generateMemory: true, kickoffMission: false },
    agents: [{
      id: workspaceManagerKey,
      name: workspaceManagerRole,
      role: workspaceManagerRole,
      theme: "violet",
      isPrimary: true,
      enabled: true,
      heartbeat: { enabled: false },
      policy: {
        preset: "worker",
        fileAccess: "workspace-only",
        installScope: "none",
        missingToolBehavior: "ask-setup",
        networkAccess: "enabled"
      }
    }],
    knowledgeSources
  };
}
