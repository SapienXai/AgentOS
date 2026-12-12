import "server-only";

import type { AgentOsActorContext } from "@/lib/security/agentos-actor";
import { canAgentOsActorUseProductPermission } from "@/lib/security/agentos-product-authorization";
import type { WorkforceMissionProjection } from "@/lib/agentos/workforce/types";

export function scopeMissionActions(mission: WorkforceMissionProjection, actor?: AgentOsActorContext | null) {
  const canReview = Boolean(actor && canAgentOsActorUseProductPermission(actor, "runtime.inspect"));
  const canDownload = Boolean(actor && canAgentOsActorUseProductPermission(actor, "workspace.manage"));
  const actions = mission.availableActions;
  return { ...mission, availableActions: {
    ...actions, canDownload, canReview, canCancel: canReview && actions.canCancel,
    canResume: canReview && actions.canResume, canRevise: canReview && actions.canRevise
  } };
}
