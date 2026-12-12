"use client";

import { taskRevision } from "@/hooks/use-task-count";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronRight, Loader2, Plus, Search, X, ChartNoAxesColumn } from "lucide-react";

import {
  EmptyState,
  PageHeader,
  SectionCard,
  StatusBadge
} from "@/components/operations/operations-ui";
import { HumanControlInbox } from "@/components/operations/human-control-inbox";
import { Button } from "@/components/ui/button";
import { EmployeeAvatar } from "./employee-avatar";
import { ActivityReport } from "./activity-report";
import { availableEmployees } from "@/lib/agentos/workforce/assignment";
import { NewMissionDialog } from "./new-mission-dialog";
import { taskAction } from "./task-action";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import type { WorkforceMissionListResponse, WorkforceMissionProjection } from "@/lib/agentos/workforce/types";
import { cn } from "@/lib/utils";

export function MissionListPage({
  initial,
  snapshot,
  activeWorkspaceId,
  connectionState,
  attentionRefreshGeneration,
  refresh,
  surfaceTheme,
  view
}: {
  initial: WorkforceMissionListResponse;
  snapshot: MissionControlSnapshot;
  activeWorkspaceId: string | null;
  connectionState: "connecting" | "live" | "retrying";
  attentionRefreshGeneration: number;
  refresh: () => Promise<void>;
  surfaceTheme: "light" | "dark";
  view: TaskView;
}) {
  const router = useRouter();
  const [payload, setPayload] = useState(initial);
  const [search, setSearch] = useState("");
  const [reportOpen, setReportOpen] = useState(false);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const revision = taskRevision(snapshot, activeWorkspaceId);
  const employees = useMemo(() => new Map(snapshot.agents.map(agent => [agent.id, agent])), [snapshot.agents]);
  const lostStream = useRef(false);
  useEffect(() => {
    if (connectionState === "retrying") lostStream.current = true;
    if (connectionState !== "live" || !lostStream.current) return;
    const settle = window.setTimeout(() => {
      lostStream.current = false;
      setRetry(value => value + 1);
    }, 350);
    return () => window.clearTimeout(settle);
  }, [connectionState]);

  useEffect(() => {
    // A stream outage must not prevent an initial HTTP read or a manual retry.
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (activeWorkspaceId) params.set("workspaceId", activeWorkspaceId);
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const response = await fetch(`/api/missions${params.size ? `?${params.toString()}` : ""}`, { cache: "no-store", signal: controller.signal });
        const next = (await response.json()) as WorkforceMissionListResponse & { error?: string };
        if (!response.ok || next.error) throw new Error(next.error || "Tasks could not be refreshed.");
        if (!controller.signal.aborted) setPayload(next);
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "Tasks could not be refreshed.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 140);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [activeWorkspaceId, attentionRefreshGeneration, revision, retry]);

  // All visible tasks are already present. Searching must not reload the runtime or inbox.
  const scoped = useMemo(() => payload.missions.filter(item =>
    !activeWorkspaceId || item.workspaceId === activeWorkspaceId), [payload.missions, activeWorkspaceId]);
  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return scoped.filter(item => {
      if (view === "progress" && !["starting", "running", "waiting-worker", "reconnecting", "queued"].includes(item.state)) return false;
      if (view === "needs-you" && !["waiting-human", "blocked", "failed"].includes(item.state)) return false;
      if (view === "completed" && !["completed", "cancelled"].includes(item.state)) return false;
      return !query || [item.title, item.goal, item.primaryAgentName, item.workspaceName]
        .some(value => value?.toLowerCase().includes(query));
    });
  }, [scoped, search, view]);

  const eligibleAgentCount = availableEmployees(snapshot.agents, activeWorkspaceId).length;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <PageHeader
        title="Tasks"
        primaryAction={{ label: "Assign task", icon: Plus, onClick: () => setNewTaskOpen(true), disabled: eligibleAgentCount === 0, title: eligibleAgentCount === 0 ? "Connect an available employee in this workspace before starting a task." : undefined }}
      />

      {reportOpen && <ActivityReport missions={scoped} asOf={payload.generatedAt} theme={surfaceTheme}
        stale={Boolean(loadError) || connectionState === "retrying"} onClose={() => setReportOpen(false)} />}
      <TaskViewNavigation view={view} attentionCount={payload.summary.needsYou} />
      {connectionState === "retrying" && !loadError && <div role="status" className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        Live updates paused. <Button type="button" variant="ghost" disabled={loading} onClick={() => setRetry(value => value + 1)}>Refresh tasks</Button>
      </div>}
      {view === "needs-you" ? <HumanControlInbox mode="section" surfaceTheme={surfaceTheme} attentionRefreshGeneration={attentionRefreshGeneration} /> : null}
      {loadError ? <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/25 p-3 text-sm">
        {loadError}<Button type="button" variant="secondary" onClick={() => setRetry(value => value + 1)}>Retry</Button>
      </div> : null}

      <div className="flex min-w-0 items-center gap-2">
      <div className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-card/45 px-3 focus-within:ring-2 focus-within:ring-ring">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search tasks"
          className="min-w-0 flex-1 bg-transparent text-base sm:text-sm text-foreground outline-none placeholder:text-muted-foreground"
          aria-label="Search tasks"
        />
        {search && <button type="button" aria-label="Clear search" className="-mr-3 grid size-11 place-items-center rounded-md"
          onClick={event => { event.currentTarget.parentElement?.querySelector("input")?.focus(); setSearch(""); }}><X className="size-4" /></button>}
        {loading ? <Loader2 className="h-4 w-4 motion-safe:animate-spin text-muted-foreground" aria-label="Refreshing tasks" /> : null}
      </div>

      {scoped.length > 0 && <Button variant="secondary" className="min-h-11 gap-1.5 px-3" onClick={() => setReportOpen(true)}>
        <ChartNoAxesColumn className="size-4" aria-hidden="true" />Report
      </Button>}
      </div>
      {!eligibleAgentCount && <p role="status" className="text-sm text-muted-foreground">
        No employees available. <Link className="font-medium text-primary underline" href="/team">Check your team</Link></p>}
      {visible.length > 0 && <SectionCard>
        <div className="divide-y divide-border">
          {visible.map(mission => <MissionCard key={mission.id} mission={mission} agent={employees.get(mission.primaryAgentId ?? "")} />)}
        </div>
      </SectionCard>}
      {visible.length === 0 && !loading && !loadError && (view !== "needs-you" || search.trim()) ? (
        <EmptyState title={view === "all" && !search ? "No tasks yet" : "No tasks match"}
          description={!eligibleAgentCount ? "An available employee is needed to start a task." : view === "all" && !search ? "Assign a task to an employee to get started." : "Change the search or select another view."} />
      ) : null}

      <NewMissionDialog
        open={newTaskOpen}
        onOpenChange={setNewTaskOpen}
        snapshot={snapshot}
        activeWorkspaceId={activeWorkspaceId}
        onSubmitted={async (missionId) => {
          router.push(`/missions/${encodeURIComponent(missionId)}`);
          void refresh().catch(() => undefined);
        }}
      />
    </div>
  );
}

function MissionCard({ mission, agent }: { mission: WorkforceMissionProjection; agent?: MissionControlSnapshot["agents"][number] }) {
  const action = taskAction(mission);
  const extra = mission.activeWorkers.length - 1;
  const tone = mission.state === "failed" ? "danger" : ["waiting-human", "blocked"].includes(mission.state)
    ? "warning" : mission.state === "completed" ? "success" : mission.state === "cancelled" ? "muted" : mission.state === "queued" ? "purple" : "info";
  const direct = !["Open task", "View result"].includes(action.label);
  return (
    <Link href={action.href} prefetch={false} aria-label={action.label + " · " + mission.title + " · " + mission.primaryAgentName + " · " + mission.stateLabel}
      className="group flex w-full min-w-0 items-center gap-3 px-3 py-4 hover:bg-accent/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-safe:transition-colors sm:px-4 [content-visibility:auto] [contain-intrinsic-size:auto_78px]">
      <EmployeeAvatar agent={agent} name={mission.primaryAgentName} className="size-9 sm:size-10" />
      <div className="min-w-0 flex-1">
        <h3 className="line-clamp-2 text-sm font-semibold leading-5 [overflow-wrap:anywhere]">{mission.title}</h3>
        <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="truncate">{mission.primaryAgentName}</span>
          {extra > 0 && <span className="shrink-0">+{extra}</span>}
          <span className="shrink-0">· <TaskAge value={mission.updatedAt ?? mission.createdAt} /></span>
        </div>
        {mission.humanControlItems[0] && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {mission.humanControlItems[0].title}</p>}
      </div>
      <div className="flex max-w-[40%] flex-col items-end gap-1.5">
        <StatusBadge label={mission.stateLabel} tone={tone} className="text-left" />
        {direct && <span className="text-right text-xs font-semibold text-primary">{action.label}</span>}
      </div>
      <ChevronRight className="hidden size-4 text-muted-foreground sm:block" aria-hidden="true" />
    </Link>
  );
}

export type TaskView = "all" | "progress" | "needs-you" | "completed" | "scheduled";

export function TaskViewNavigation({ view, attentionCount }: { view: TaskView; attentionCount?: number }) {
  const views: Array<{ id: TaskView; label: string }> = [
    { id: "all", label: "All" },
    { id: "progress", label: "In progress" },
    { id: "needs-you", label: "Needs you" },
    { id: "completed", label: "Completed" },
    { id: "scheduled", label: "Scheduled" }
  ];
  return (
    <nav aria-label="Task views" className="flex justify-between border-b border-border sm:justify-start sm:gap-x-1">
      {views.map(({ id, label }) => (
        <Link key={id} href={id === "all" ? "/missions" : `/missions?view=${id}`} scroll={false}
          aria-label={label} aria-current={view === id ? "page" : undefined}
          className={cn("flex min-h-11 items-center gap-1 border-b-2 text-xs sm:gap-1.5 sm:px-3 sm:text-sm font-medium focus-visible:outline focus-visible:outline-ring",
            view === id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
          <span className="sm:hidden">{id === "completed" ? "Done" : id === "progress" ? "Active" : label}</span>
          <span className="hidden sm:inline">{label}</span>
          {id === "needs-you" && attentionCount ? <span className="hidden rounded-md bg-primary/10 px-1.5 text-xs text-primary min-[380px]:inline">{attentionCount}</span> : null}
        </Link>
      ))}
    </nav>
  );
}
const noSubscription = () => () => {};
function TaskAge({ value }: { value: string | null }) {
  const client = useSyncExternalStore(noSubscription, () => true, () => false);
  if (!client && value) return value.slice(0, 10);
  return formatAge(value);
}

function formatAge(value: string | null) {
  if (!value) return "No date";
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return "Recently updated";
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
