import type { AutomationCard, OperationJob } from "@/lib/agentos/operations/types";

export type AutomationGroup = AutomationCard & { jobs: OperationJob[] };

export function groupAutomationJobs(jobs: readonly OperationJob[]): AutomationGroup[] {
  const groups = new Map<string, OperationJob[]>();
  for (const job of jobs) {
    const key = job.series?.id ?? `job:${job.id}`;
    const group = groups.get(key) ?? [];
    group.push(job);
    groups.set(key, group);
  }

  return [...groups].flatMap(([id, members]) => {
    // A collision in the native declaration slots is ambiguous, so preserve every job.
    if (new Set(members.map((job) => job.series?.slot ?? job.id)).size !== members.length) {
      return members.map((job) => summarize(`job:${job.id}`, [job]));
    }
    return [summarize(id, members)];
  });
}

function summarize(id: string, members: OperationJob[]): AutomationGroup {
  const jobs = [...members].sort((left, right) => {
    const a = left.trigger?.kind === "at" ? Date.parse(left.trigger.at) : Infinity;
    const b = right.trigger?.kind === "at" ? Date.parse(right.trigger.at) : Infinity;
    return (a - b) || left.id.localeCompare(right.id);
  });
  const first = jobs[0];
  const status = jobs.some((job) => job.status === "running") ? "running"
    : jobs.some((job) => job.status === "failed" || job.health.degraded) ? "failed"
      : jobs.length === 1 ? first.status
        : jobs.some((job) => job.enabled) ? "scheduled"
          : jobs.every((job) => job.status === "completed") ? "completed" : "paused";
  return {
    id,
    name: id.startsWith("series:") ? jobs.find((job) => job.series?.label)?.series?.label ?? first.name : first.name,
    agentId: first.agentId,
    workspaceId: first.workspaceId,
    status,
    count: jobs.length,
    nextRunAt: jobs.flatMap((job) => job.enabled && job.nextRunAt ? [job.nextRunAt] : []).sort()[0] ?? null,
    jobs
  };
}

export function formatAutomationTime(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit"
  }).format(date);
}
