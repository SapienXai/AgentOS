import type { WorkforceMissionProjection } from "./types";

export function canAcceptDelivery(mission: WorkforceMissionProjection) {
  const result = mission.deliverable;
  return Boolean(mission.state === "completed" && mission.rootTaskId && result?.version &&
    (result.outcome === "delivered" || result.outcome === "needs-review") &&
    (result.summary || result.artifactCount));
}
