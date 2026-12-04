import type {
  AgentSurfaceBadge,
  CanvasNode,
  PersistedNodePosition,
  SpringVelocity
} from "@/components/mission-control/canvas-types";
import type { AgentRecord } from "@/lib/agentos/contracts";

const surfaceModuleSpringStiffness = 220;
const surfaceModuleSpringDamping = 20;
const surfaceModuleSettlingThreshold = 0.35;

export function mergeSurfaceModulePositions(
  nodes: CanvasNode[],
  positions: ReadonlyMap<string, PersistedNodePosition>
) {
  let didUpdate = false;
  const nextNodes = nodes.map((node) => {
    if (node.type !== "surface-module") {
      return node;
    }

    const position = positions.get(node.id);
    if (
      !position ||
      (node.position.x === position.x && node.position.y === position.y)
    ) {
      return node;
    }

    didUpdate = true;
    return {
      ...node,
      position
    };
  });

  return didUpdate ? nextNodes : nodes;
}

export function toSurfaceTetherNodeId(agent: AgentRecord, provider: AgentSurfaceBadge["provider"] | string) {
  return `surface-module-v1:${agent.workspaceId}:${agent.id}:${provider}`;
}

export function toAccountTetherNodeId(agent: AgentRecord, accountId: string) {
  return `account-module-v1:${agent.workspaceId}:${agent.id}:${accountId}`;
}

export function toSurfaceActionNodeId(agent: AgentRecord) {
  return `surface-add-v1:${agent.workspaceId}:${agent.id}`;
}

export function resolveSurfaceModuleAnchorPosition(
  agentPosition: PersistedNodePosition,
  index: number,
  agentWidth = 272,
  compact = false
) {
  if (compact) {
    const column = index === 0 ? 1 : index === 1 ? 0 : index % 3;
    return {
      x: agentPosition.x + column * 94,
      y: agentPosition.y + 458 + Math.floor(index / 3) * 91
    };
  }
  return {
    x: agentPosition.x + agentWidth + 34 + Math.floor(index / 4) * 92,
    y: agentPosition.y + 24 + (index % 4) * 91
  };
}

export function stepSurfaceModuleSpring(
  currentPosition: PersistedNodePosition,
  targetPosition: PersistedNodePosition,
  velocity: SpringVelocity,
  dtSeconds: number
) {
  const forceX =
    (targetPosition.x - currentPosition.x) * surfaceModuleSpringStiffness -
    velocity.x * surfaceModuleSpringDamping;
  const forceY =
    (targetPosition.y - currentPosition.y) * surfaceModuleSpringStiffness -
    velocity.y * surfaceModuleSpringDamping;

  velocity.x += forceX * dtSeconds;
  velocity.y += forceY * dtSeconds;

  const nextPosition = {
    x: currentPosition.x + velocity.x * dtSeconds,
    y: currentPosition.y + velocity.y * dtSeconds
  };

  const settled =
    Math.abs(targetPosition.x - nextPosition.x) < surfaceModuleSettlingThreshold &&
    Math.abs(targetPosition.y - nextPosition.y) < surfaceModuleSettlingThreshold &&
    Math.abs(velocity.x) < surfaceModuleSettlingThreshold &&
    Math.abs(velocity.y) < surfaceModuleSettlingThreshold;

  if (settled) {
    velocity.x = 0;
    velocity.y = 0;

    return {
      position: targetPosition,
      settled: true
    };
  }

  return {
    position: nextPosition,
    settled: false
  };
}
