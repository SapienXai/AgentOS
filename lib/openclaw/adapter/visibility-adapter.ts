import path from "node:path";

import { isWorkspaceManager } from "@/lib/openclaw/domains/workspace-manager";
import type { WorkspaceProjectManifest } from "@/lib/openclaw/domains/workspace-manifest";
import type { AgentConfigPayload } from "@/lib/openclaw/client/types";
import type {
  OpenClawAgent,
  RelationshipRecord,
  RuntimeRecord,
  WorkspaceProject
} from "@/lib/openclaw/types";

export function isWorkspaceHiddenFromProduct(input: {
  workspacePath: string;
  stateRoot: string;
  agents: ReadonlyArray<Pick<OpenClawAgent, "id" | "kind"> & { isDefault?: boolean }>;
  config: AgentConfigPayload;
  manifest?: WorkspaceProjectManifest;
}) {
  if (input.manifest?.hidden) return true;
  const manager = input.agents.find(isWorkspaceManager);
  if (manager) {
    const tools = input.config.find((agent) => agent.id === manager.id)?.tools;
    if (!tools?.fs?.workspaceOnly || !tools.allow?.includes("read")) return true;
  }
  const nativeBootstrap = input.agents.length === 1 && input.agents[0].id === "main" && input.agents[0].isDefault &&
    path.dirname(path.resolve(input.workspacePath)) === path.resolve(input.stateRoot);
  return Boolean(nativeBootstrap && !input.manifest?.name && !input.manifest?.template);
}

export function buildVisibleSnapshotCollections(input: {
  workspaces: WorkspaceProject[];
  agents: OpenClawAgent[];
  runtimes: RuntimeRecord[];
  relationships: RelationshipRecord[];
  isWorkspaceHidden: (workspace: WorkspaceProject) => boolean;
}) {
  const hiddenWorkspaceIds = new Set(
    input.workspaces
      .filter((workspace) => input.isWorkspaceHidden(workspace))
      .map((workspace) => workspace.id)
  );
  const visibleAgents = input.agents.filter((agent) => !hiddenWorkspaceIds.has(agent.workspaceId));
  const hiddenAgentIds = new Set(
    input.agents
      .filter((agent) => hiddenWorkspaceIds.has(agent.workspaceId))
      .map((agent) => agent.id)
  );
  const visibleRuntimes = input.runtimes.filter(
    (runtime) =>
      !(runtime.agentId && hiddenAgentIds.has(runtime.agentId)) &&
      !(runtime.workspaceId && hiddenWorkspaceIds.has(runtime.workspaceId))
  );
  const hiddenRuntimeIds = new Set(
    input.runtimes
      .filter(
        (runtime) =>
          (runtime.agentId && hiddenAgentIds.has(runtime.agentId)) ||
          (runtime.workspaceId && hiddenWorkspaceIds.has(runtime.workspaceId))
      )
      .map((runtime) => runtime.id)
  );
  const hiddenNodeIds = new Set<string>([
    ...hiddenWorkspaceIds,
    ...hiddenAgentIds,
    ...hiddenRuntimeIds
  ]);
  const visibleRelationships = input.relationships.filter(
    (relationship) =>
      !hiddenNodeIds.has(relationship.sourceId) &&
      !hiddenNodeIds.has(relationship.targetId)
  );
  const visibleWorkspaces = input.workspaces.filter((workspace) => !hiddenWorkspaceIds.has(workspace.id));

  return {
    visibleWorkspaces,
    visibleAgents,
    visibleRuntimes,
    visibleRelationships
  };
}
