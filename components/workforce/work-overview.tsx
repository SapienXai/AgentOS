"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Bell, ChevronRight, RefreshCw } from "lucide-react";

import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { Button } from "@/components/ui/button";
import type { OperationJob } from "@/lib/agentos/operations/types";
import { groupHumanControlItems } from "@/components/operations/human-control-inbox.utils";
import type { AttentionItem, MissionControlSnapshot } from "@/lib/agentos/contracts";
import type { WorkforceMissionListResponse, WorkforceMissionProjection } from "@/lib/agentos/workforce/types";
import { taskRevision } from "@/hooks/use-task-count";
import { EmployeeAvatar } from "./employee-avatar";
import { taskAction } from "./task-action";

type Props = {
  snapshot: MissionControlSnapshot;
  workspaceId: string | null;
  theme: "light" | "dark";
  summary?: WorkforceMissionListResponse["summary"];
  generation: number;
  disconnected: boolean;
  iconOnly?: boolean;
};

export function WorkOverview(props: Props) {
  const { summary, theme, workspaceId, snapshot, disconnected } = props;
  const [open, setOpen] = useState(false);
  const active = (summary?.running ?? 0) + (summary?.queued ?? 0);
  const label = !disconnected && summary?.needsYou ? summary.needsYou + (summary.needsYou === 1 ? " needs you" : " need you")
    : !disconnected && active ? active + " active" : "Overview";
  const name = workspaceId ? snapshot.workspaces.find(w => w.id === workspaceId)?.name ?? "Workspace" : "All workspaces";
  return <MissionControlDialogShell open={open} onOpenChange={setOpen} title="Work overview"
    surfaceTheme={theme} description={name} variant="quiet"
    contentClassName="sm:max-w-xl sm:h-auto sm:max-h-[85dvh]"
    trigger={<button type="button" aria-label={"Work overview · " + label} data-tauri-drag-region="false"
      className="pointer-events-auto ml-auto inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-border bg-card px-3 text-sm font-semibold text-foreground shadow-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
      <Bell aria-hidden className="size-4" />
      <span className={props.iconOnly ? "sr-only" : "max-[360px]:sr-only"}>{label}</span>
      {Boolean(summary?.needsYou) && !disconnected && <span className="size-2 rounded-full bg-primary" />}
    </button>}
    footer={<Button asChild variant="secondary" className="min-h-11 w-full">
      <Link prefetch={false} href="/missions">All tasks</Link>
    </Button>}>
    {open && <OverviewBody key={workspaceId ?? "all"} {...props} />}
  </MissionControlDialogShell>;
}

type JobUpdate = Pick<OperationJob, "id" | "agentId" | "name" | "workspaceId" | "lastRunStatus" | "lastRunAt" | "status">;

function useOverviewRead<T>(path: string, revision: string, select: (value: T) => boolean) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    const timeout = setTimeout(() => controller.abort(), 15000);
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(path, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const value: T = await response.json();
        if (!select(value)) throw new Error();
        if (!disposed) {
          setData(value);
          setError(false);
        }
      } catch {
        if (!disposed) setError(true);
      } finally {
        clearTimeout(timeout);
      }
    }, 120);
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(timeout);
      controller.abort();
    };
  }, [path, revision, select]);
  return { data, error };
}

const hasTasks = (value: WorkforceMissionListResponse) => Array.isArray(value?.missions);
const hasRequests = (value: { items: AttentionItem[] }) => Array.isArray(value?.items);
const hasJobs = (value: { jobs: JobUpdate[]; scheduler: { state: string } }) =>
  value?.scheduler?.state === "available" && Array.isArray(value.jobs);

function OverviewBody({ snapshot, workspaceId, generation, disconnected }: Props) {
  const [retry, setRetry] = useState(0);
  const stamp = [generation, retry, disconnected].join("-");
  const query = workspaceId ? "?workspaceId=" + encodeURIComponent(workspaceId) : "";
  const tasks = useOverviewRead("/api/missions" + query, stamp + taskRevision(snapshot, workspaceId), hasTasks);
  const requests = useOverviewRead("/api/human-control", stamp, hasRequests);
  const [tick, setTick] = useState(0);
  const schedules = useOverviewRead("/api/operations?summary=1", [retry, disconnected, tick].join("-"), hasJobs);
  const data = tasks.data;
  const missing = [tasks.error && "tasks", requests.error && "requests", schedules.error && "schedules"].filter(Boolean);
  const employeeIds = new Set(snapshot.agents.filter(a => a.workspaceId === workspaceId).map(a => a.id));
  const linked = new Set(data?.missions.flatMap(m => m.humanControlItems.map(i => i.id)));
  const pending = groupHumanControlItems((requests.data?.items ?? []).filter(item =>
    item.status === "pending" && !linked.has(item.id) &&
    (!workspaceId || (item.worker.id && employeeIds.has(item.worker.id)))));
  const jobs = (schedules.data?.jobs ?? []).filter(job => !workspaceId ||
    (job.agentId ? employeeIds.has(job.agentId) : job.workspaceId === workspaceId))
    .sort((a, b) => Number(b.status === "running") - Number(a.status === "running") ||
      (b.lastRunAt ?? "").localeCompare(a.lastRunAt ?? "")).slice(0, 3);
  const running = jobs.some(job => job.status === "running");
  useEffect(() => {
    if (!running || disconnected || schedules.error) return;
    const refresh = () => { if (!document.hidden) setTick(n => n + 1); };
    const timer = setTimeout(refresh, 12000);
    document.addEventListener("visibilitychange", refresh);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [running, disconnected, schedules.data, schedules.error]);
  const groups: Record<"needs-you" | "progress" | "completed", WorkforceMissionProjection[]> = {
    "needs-you": [], progress: [], completed: []
  };
  for (const item of data?.missions ?? []) {
    if (item.state === "cancelled" || (workspaceId && item.workspaceId !== workspaceId)) continue;
    const key = ["waiting-human", "failed", "blocked"].includes(item.state) ? "needs-you"
      : item.state === "completed" ? "completed" : "progress";
    groups[key].push(item);
  }
  groups.completed.sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  return <div className="space-y-5">
    {(missing.length > 0 || disconnected) && <div className="flex items-center justify-between gap-2 text-sm" role="status">
      {missing.length ? "Couldn’t refresh " + missing.join(", ") + "." : "Live updates paused."}
      <Button variant="secondary" className="min-h-11 gap-2" onClick={() => setRetry(n => n + 1)}>
        <RefreshCw className="size-4" /> Retry
      </Button>
    </div>}
    {(!data && !tasks.error || !requests.data && !requests.error || !schedules.data && !schedules.error) &&
      <p role="status" className="text-sm text-muted-foreground">Checking updates…</p>}
    {pending.length > 0 && <section>
      <h3 className="text-sm font-semibold">Requests</h3>
      {pending.slice(0, 3).map(({ item }) => <Link key={item.id} prefetch={false}
        href={item.mission?.id ? "/human-control?missionId=" + encodeURIComponent(item.mission.id) : "/human-control"}
        className="flex min-h-14 items-center justify-between gap-2 border-b border-border py-2 text-sm hover:underline">
        <span className="min-w-0 break-words">{item.title}
          <span className="block text-xs text-muted-foreground">{item.worker.label ?? "Workspace"} · Review request</span>
        </span><ChevronRight className="size-4 shrink-0" />
      </Link>)}
      {pending.length > 3 && <Link className="inline-flex min-h-11 items-center text-sm underline" href="/human-control">All requests</Link>}
    </section>}
    {data && (["needs-you", "progress", "completed"] as const).map(key => {
      const items = groups[key];
      const title = { "needs-you": "Needs you", progress: "In progress", completed: "Latest results" }[key];
      return <section key={key}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold">{title}
            <span className="text-xs tabular-nums text-muted-foreground">{items.length}</span></h3>
          {items.length > 3 && <Link prefetch={false} className="inline-flex min-h-11 items-center text-sm underline" href={"/missions?view=" + key}>View all</Link>}
        </div>
        {!items.length && <p className="mt-1 text-sm text-muted-foreground">
          {key === "needs-you" ? "No tasks need a decision." : key === "progress" ? "No active tasks." : "No results yet."}
        </p>}
        <ul className="divide-y divide-border">{items.slice(0, 3).map(item => {
          const action = taskAction(item);
          const extra = item.activeWorkers.length - 1;
          return <li key={item.id}>
            <Link href={action.href} prefetch={false} className="flex min-h-14 items-center gap-3 rounded-lg py-3 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
              <EmployeeAvatar name={item.primaryAgentName} agent={snapshot.agents.find(a => a.id === item.primaryAgentId)} className="size-9 shrink-0 rounded-xl" />
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 break-words text-sm font-medium">{item.title}</p>
                <p className="mt-1 truncate text-xs text-muted-foreground">{item.primaryAgentName}{extra > 0 ? " +" + extra : ""} · {key === "progress" ? item.stateLabel : action.label}</p>
              </div>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>;
        })}</ul>
      </section>;
    })}
    {jobs.length > 0 && <section>
      <h3 className="text-sm font-semibold">Scheduled updates</h3>
      {jobs.map(job => <Link key={job.id} prefetch={false} href={"/missions?view=scheduled&job=" + encodeURIComponent(job.id)}
        className="flex min-h-14 items-center justify-between gap-2 border-b border-border py-2 text-sm hover:underline">
        <span className="min-w-0 break-words">{job.name}
          <span className="block text-xs text-muted-foreground">
            {job.status === "running" ? "Running now" : job.lastRunStatus === "error" || job.status === "failed" ? "Review failure" : "Last run · " + (job.lastRunStatus ?? "Unknown")}
            {job.status !== "running" && job.lastRunAt && " · " + new Date(job.lastRunAt).toLocaleString()}
          </span>
        </span><ChevronRight className="size-4 shrink-0" />
      </Link>)}
    </section>}
  </div>;
}
