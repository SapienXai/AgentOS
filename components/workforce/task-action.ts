import type { WorkforceMissionProjection } from "@/lib/agentos/workforce/types";
import { resolveAttentionDestination } from "@/lib/agentos/attention-destinations";
import { modelsHref } from "@/lib/openclaw/domains/models-navigation";

export function taskAction(mission: WorkforceMissionProjection, detail = false) {
  const id = encodeURIComponent(mission.id);
  const task = { href: `/missions/${id}`, label: mission.state === "completed" ? "View result" : "Open task" };
  const item = mission.humanControlItems.find(entry => entry.status === "pending");
  if (item?.type === "question" || item?.type === "approval" || item?.type === "suggested-work") {
    const canAnswer = item.type === "question" && item.availableActions.some(action => action.id === "answer");
    return { href: `/human-control?missionId=${id}`, label: canAnswer ? "Answer" : item.type === "approval" ? "Review approval" : "Review request" };
  }
  if (item?.type === "needs-setup" || item?.type === "blocked") {
    const action = item.availableActions.find(({ id }) => id === "open-setup" || id === "review-policy");
    if (action || item.evidence?.capabilityId) return resolveAttentionDestination(item, action?.id);
  }
  if (mission.state === "blocked" || mission.state === "failed" || item?.type === "runtime-issue") {
    const evidence = [mission.error, item?.summary].filter(Boolean).join(" ");
    if (/no model (?:is )?(?:connected|configured)|model connection|connect a model|model setup is incomplete/i.test(evidence)) {
      return { href: modelsHref("all", item?.worker.id || mission.primaryAgentId) + "&mission=" + id, label: "Connect model" };
    }
    return detail
      ? { href: "/settings#diagnostics", label: "Review runtime diagnostics" }
      : { ...task, label: "Review failure" };
  }
  return task;
}
