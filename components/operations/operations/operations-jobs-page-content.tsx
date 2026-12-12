"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Activity, Building2, CalendarClock, ChevronDown, CirclePause, Coins, History, Loader2, Pause, Play, Plus, RefreshCw, Settings2, Trash2, UserRound, Zap } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState, InspectorPanelFrame, KeyValue, OperationsPageLayout, PageHeader, SectionCard, StatusBadge } from "@/components/operations/operations-ui";
import type { OperationJob, OperationTrigger, OperationsSnapshot } from "@/lib/agentos/operations/types";
import { formatAutomationTime, groupAutomationJobs } from "@/lib/agentos/operations/automation-cards";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import { isWorkspaceManager } from "@/lib/openclaw/domains/workspace-manager";
import { reportTemplates } from "@/lib/agentos/workforce/report";
import { DEFAULT_TASK_THINKING } from "@/lib/openclaw/task-reasoning";
import { cn } from "@/lib/utils";
import { SuggestedWorkPanel } from "@/components/operations/operations/suggested-work-panel";

type JobAction = "run" | "pause" | "resume" | "delete";
const jobFilters = [
  { id: "all", label: "All" },
  { id: "enabled", label: "Enabled" },
  { id: "attention", label: "Needs attention" },
  { id: "paused", label: "Paused" }
] as const;

export function OperationsJobsPageContent({ snapshot, activeWorkspaceId, workspaceSelectionReady, surfaceTheme, refresh, scheduled = false, groupId, initialJob = null }: {
  initialJob?: string | null;
  scheduled?: boolean;
  groupId?: string;
  snapshot: MissionControlSnapshot;
  activeWorkspaceId: string | null;
  workspaceSelectionReady: boolean;
  surfaceTheme: "dark" | "light";
  refresh: () => Promise<void>;
}) {
  const [data, setData] = useState<OperationsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<typeof jobFilters[number]["id"]>("all");
  const [selected, setSelected] = useState<string | null>(initialJob);
  const [expanded, setExpanded] = useState<string | null>(initialJob);
  const [deleteTarget, setDeleteTarget] = useState<OperationJob | null>(null);
  const [form, setForm] = useState<"new" | OperationJob | null>(null);
  const [busyAction, setBusyAction] = useState<{ jobId: string; action: JobAction } | null>(null);
  const newButtonRef = useRef<HTMLButtonElement>(null);
  const formOpener = useRef<HTMLButtonElement | null>(null);
  const workspace = snapshot.workspaces.find((entry) => entry.id === activeWorkspaceId);
  const manager = activeWorkspaceId ? snapshot.agents.find((agent) => agent.workspaceId === activeWorkspaceId && isWorkspaceManager(agent)) : null;

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await fetch(groupId ? `/api/operations?group=${encodeURIComponent(groupId)}` : "/api/operations", { cache: "no-store", signal });
      const result = await response.json() as OperationsSnapshot & { error?: string };
      if (!response.ok || result.error) throw new Error(result.error || "Unable to load automations.");
      if (!signal?.aborted) setData(result);
    } catch (error) {
      if (!signal?.aborted) setLoadError(error instanceof Error ? error.message : "Unable to load automations.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const jobs = useMemo(() => {
    if (!workspaceSelectionReady) return [];
    const workspaceByAgent = new Map(snapshot.agents.map((agent) => [agent.id, agent.workspaceId]));
    return (data?.jobs ?? []).flatMap((job) => {
      const workspaceId = (job.agentId ? workspaceByAgent.get(job.agentId) : null) ?? job.workspaceId;
      return activeWorkspaceId && workspaceId !== activeWorkspaceId ? [] : [{ ...job, workspaceId }];
    });
  }, [activeWorkspaceId, data, snapshot.agents, workspaceSelectionReady]);
  const groups = useMemo(() => groupAutomationJobs(jobs), [jobs]);
  const deepLink = useRef(initialJob);
  useEffect(() => {
    const id = deepLink.current;
    if (!id || !jobs.some(job => job.id === id)) return;
    const row = document.getElementById("scheduled-" + id);
    if (!row) return;
    deepLink.current = null;
    const parent = row.closest("details");
    if (parent) parent.open = true;
    row.scrollIntoView({ block: "nearest" });
    row.focus({ preventScroll: true });
  }, [jobs]);
  const shownGroups = groups.filter(({ jobs }) => jobs.some((job) => {
    if (filter === "enabled") return job.enabled;
    if (filter === "attention") return job.status === "failed" || job.lastRunStatus === "error" || job.health.degraded;
    if (filter === "paused") return job.status === "paused";
    return true;
  }));
  const current = shownGroups.flatMap(({ jobs }) => jobs).find((job) => job.id === selected) ?? shownGroups[0]?.jobs[0] ?? null;
  const available = data?.scheduler.state === "available";
  const createDisabled = !workspaceSelectionReady || !available || !data?.scheduler.mutable ||
    !snapshot.agents.some((agent) => !activeWorkspaceId || agent.workspaceId === activeWorkspaceId);
  const next = jobs.filter((job) => job.enabled && job.nextRunAt).sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!))[0];

  async function perform(action: JobAction, job: OperationJob) {
    if (busyAction) return;
    setBusyAction({ jobId: job.id, action });
    try {
      await postOperation({ action, jobId: job.id });
      const confirmation = { delete: "Automation deleted.", run: "Run requested in OpenClaw.", pause: "Automation paused.", resume: "Automation resumed." };
      toast.success(confirmation[action]);
      if (action === "delete") {
        setDeleteTarget(null);
        setSelected((value) => value === job.id ? null : value);
        setExpanded((value) => value === job.id ? null : value);
      }
      await load();
      if (groupId) await refresh();
    } catch (error) {
      toast.error("Automation could not be updated.", { description: error instanceof Error ? error.message : undefined });
    } finally {
      setBusyAction(null);
    }
  }

  function edit(job: OperationJob, trigger: HTMLButtonElement) {
    formOpener.current = trigger;
    setForm(job);
  }

  const notices = data?.notices ?? [];
  return <OperationsPageLayout reserveInspector={!groupId} main={<>
    {!groupId ? <PageHeader title="Automations" subtitle={workspace ? `Scheduled work in ${workspace.name}` : "Scheduled work across workspaces"} actions={<>
      <Button type="button" variant="secondary" className="min-h-11" disabled={loading} onClick={() => void load()}>
        <RefreshCw className={cn("mr-2 size-4", loading && "motion-safe:animate-spin")} aria-hidden="true" /> Refresh
      </Button>
      <Button type="button" ref={newButtonRef} className="min-h-11" disabled={createDisabled} onClick={(event) => {
        formOpener.current = event.currentTarget;
        setForm("new");
      }}><Plus className="mr-2 size-4" aria-hidden="true" /> New automation</Button>
    </>} /> : null}
    {loadError ? <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
      {loadError}{data ? " Showing the last loaded information." : ""}
    </div> : null}
    {notices.map((notice) => <div key={notice.title} className="rounded-xl border border-[hsl(var(--status-warning)/0.25)] bg-[hsl(var(--status-warning)/0.08)] p-4 text-sm text-muted-foreground">
      <p className="font-medium text-foreground">{notice.title}</p><p className="mt-1">{notice.detail}</p>
    </div>)}
    {!data && loading && !groupId && <div className="flex min-h-[72px] items-center gap-3 rounded-xl border bg-card px-4 text-sm text-muted-foreground">
      <span aria-hidden className="size-10 rounded-lg bg-muted motion-safe:animate-pulse" />
      Checking OpenClaw scheduler…
    </div>}
    {available && !groupId ? <div className="flex items-start gap-3 rounded-xl border border-border bg-card px-4 py-3.5">
      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><CalendarClock className="size-5" aria-hidden="true" /></span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground">{data.scheduler.enabled === false ? "OpenClaw scheduler is disabled" : data.scheduler.enabled ? "OpenClaw scheduler is running" : "Scheduler status unavailable"}</p>
        <p className="mt-0.5 text-sm text-muted-foreground">{!data.scheduler.mutable ? "Schedule changes are unavailable on this Gateway." :
          data.scheduler.enabled === false ? "Saved schedules will wait until the Gateway scheduler is enabled." :
          next?.nextRunAt ? `Next: ${next.name} · ${formatDateTime(next.nextRunAt)}` : "No upcoming runs in this view."}</p>
      </div>
    </div> : null}
    {manager && available && !groupId ? <div className="flex flex-wrap items-center justify-between gap-x-3 rounded-xl border border-border px-4 py-1.5">
      <p className="py-1 text-sm text-muted-foreground">For Telegram or another connected app, set up delivery with your Workspace Manager.</p>
      <Link href={`/chat?employee=${encodeURIComponent(manager.id)}`} className="inline-flex min-h-11 items-center rounded-md text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Open manager chat</Link>
    </div> : null}
    {groupId ? <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      {!workspaceSelectionReady || (loading && !data) ? (
        <p role="status" className="flex min-h-24 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" /> Loading schedule…
        </p>
      ) : available && current ? <>
        {jobs.length > 1 && <label className="block text-sm font-medium">
          Scheduled time
          <span className="relative mt-1.5 block">
          <select className={cn(selectClassName, "h-11 min-w-0 appearance-none pr-9")} value={current.id} onChange={event => setSelected(event.target.value)}>
            {shownGroups.flatMap(group => group.jobs).map((job, index) => (
              <option key={job.id} value={job.id}>{index + 1}. {job.trigger?.kind === "at" ? formatAutomationTime(job.trigger.at) : humanSchedule(job)}</option>
            ))}
          </select>
          <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-3.5 size-4" />
          </span>
        </label>}
        {data.scheduler.enabled === false && <p className="text-sm text-muted-foreground">The OpenClaw scheduler is disabled. Future runs are on hold.</p>}
        <OperationJobRow key={current.id} job={current} runs={data.runs.filter(run => run.jobId === current.id)}
          snapshot={snapshot} surfaceTheme={surfaceTheme} inDialog expanded selected busyAction={busyAction}
          onAction={perform} onEdit={edit} onDelete={() => setDeleteTarget(current)} />
      </> : !loadError && <EmptyState title={available ? "Automation unavailable" : "Scheduler unavailable"}
        description={available ? "OpenClaw no longer lists this automation in the workspace." : "The schedule could not be read from OpenClaw."} />}
      {(loadError || (!loading && (!available || !current))) && <Button type="button" variant="secondary" className="min-h-11" disabled={loading} onClick={() => void load()}>
        <RefreshCw className="mr-2 size-4" aria-hidden="true" /> Retry
      </Button>}
    </div> : <SectionCard title="Schedules">
      {!workspaceSelectionReady || (loading && !data) ? <p role="status" className="p-4 text-sm text-muted-foreground">Loading automations…</p> : null}
      {available && workspaceSelectionReady ? <div className="space-y-3 p-3 sm:p-4">
        {jobs.length > 0 ? <div role="group" aria-label="Filter schedules" className="flex flex-wrap items-center gap-1.5">
          {jobFilters.map(({ id, label }) => <Button key={id} type="button" variant={filter === id ? "secondary" : "ghost"}
            className={cn("min-h-11 rounded-lg px-3 text-sm", filter === id && "ring-1 ring-inset ring-border")} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</Button>)}
        </div> : null}
        {shownGroups.length > 0 ? <div className="space-y-2">{shownGroups.map((group) => {
          const occurrences = group.jobs.map((job) => <div key={job.id} id={"scheduled-" + job.id} tabIndex={-1} className="scroll-mt-20"><OperationJobRow job={job}
            occurrence={group.count > 1} runs={(data?.runs ?? []).filter((run) => run.jobId === job.id)} snapshot={snapshot} surfaceTheme={surfaceTheme}
            expanded={expanded === job.id} selected={current?.id === job.id} busyAction={busyAction} onToggle={() => {
              setSelected(job.id);
              setExpanded((value) => value === job.id ? null : job.id);
            }} onAction={perform} onEdit={edit} onDelete={() => setDeleteTarget(job)} /></div>);
          return group.count > 1 ? <details className="group/series rounded-xl border border-border bg-card" key={group.id}>
            <summary className="flex min-h-[76px] cursor-pointer list-none items-center gap-3 rounded-xl p-3 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring [&::-webkit-details-marker]:hidden sm:px-4">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><CalendarClock className="size-4" aria-hidden="true" /></span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="break-words text-sm font-semibold text-foreground">{group.name}</span>
                  <StatusBadge label={group.status} tone={tone(group.status)} />
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {group.count} scheduled times{group.nextRunAt ? ` · Next ${formatAutomationTime(group.nextRunAt)}` : ""}
                </span>
              </span>
              <ChevronDown className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-open/series:rotate-180" aria-hidden="true" />
            </summary>
            <div className="divide-y divide-border/70 border-t border-border px-2.5 sm:px-3">{occurrences}</div>
          </details> : occurrences[0];
        })}</div> : <EmptyState
          title={jobs.length ? "No matching automations" : "No automations yet"}
          description={jobs.length ? "Choose another filter to see more schedules." : "Ask your Workspace Manager to schedule recurring work, or create a schedule here."} />}
      </div> : null}
    </SectionCard>}
    {!groupId && !scheduled && snapshot.nativeWork ? <details className="rounded-xl border border-border bg-card p-4">
      <summary className="min-h-8 cursor-pointer text-sm font-medium text-foreground">Suggested work</summary>
      <div className="mt-3"><SuggestedWorkPanel nativeWork={snapshot.nativeWork} refresh={refresh} /></div>
    </details> : null}
    {form ? <AutomationForm schedulerDisabled={data?.scheduler.enabled === false} snapshot={snapshot} activeWorkspaceId={activeWorkspaceId} job={form === "new" ? null : form}
      onClose={() => setForm(null)} restoreFocus={() => {
        const trigger = formOpener.current;
        if (trigger?.isConnected) trigger.focus();
        else newButtonRef.current?.focus();
      }} onSaved={async (jobId) => {
        setForm(null);
        if (jobId) { setSelected(jobId); setFilter("all"); }
        await load();
        if (groupId) await refresh();
      }} /> : null}
    <DeleteOperationDialog job={deleteTarget} busy={Boolean(deleteTarget && busyAction?.jobId === deleteTarget.id)} onClose={() => setDeleteTarget(null)} onConfirm={(job) => perform("delete", job)} />
  </>} inspector={current && !groupId ? <div className="hidden xl:block">
    <InspectorPanelFrame title="Automation details"><JobDetail job={current} runs={(data?.runs ?? []).filter((run) => run.jobId === current.id)} /></InspectorPanelFrame>
  </div> : null} />;
}

async function postOperation(body: Record<string, unknown>) {
  const response = await fetch("/api/operations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const result = await response.json() as { jobId?: string; error?: string };
  if (!response.ok || result.error) throw new Error(result.error || "OpenClaw rejected the automation change.");
  return result;
}

function OperationJobRow({ job, runs, snapshot, surfaceTheme, expanded, selected, busyAction, onToggle, onAction, onEdit, onDelete, occurrence, inDialog }: {
  job: OperationJob;
  runs: OperationsSnapshot["runs"];
  snapshot: MissionControlSnapshot;
  surfaceTheme: "dark" | "light";
  expanded: boolean;
  selected: boolean;
  busyAction: { jobId: string; action: JobAction } | null;
  onToggle?: () => void;
  onAction: (action: JobAction, job: OperationJob) => Promise<void>;
  onEdit: (job: OperationJob, trigger: HTMLButtonElement) => void;
  onDelete: () => void;
  occurrence?: boolean;
  inDialog?: boolean;
}) {
  const agent = snapshot.agents.find((entry) => entry.id === job.agentId) ?? null;
  const workspace = snapshot.workspaces.find((entry) => entry.id === job.workspaceId) ?? null;
  const sortedRuns = [...runs].sort((left, right) => Date.parse(right.startedAt ?? "") - Date.parse(left.startedAt ?? ""));
  const activeRun = sortedRuns.find((run) => run.status === "running" || run.status === "queued") ?? null;
  const firstRun = [...runs].filter((run) => run.startedAt).sort((left, right) => Date.parse(left.startedAt!) - Date.parse(right.startedAt!))[0] ?? null;
  const latestRun = sortedRuns[0] ?? null;
  const tokenValues = runs.map((run) => run.tokens).filter((value): value is number => typeof value === "number");
  const totalTokens = tokenValues.reduce((total, value) => total + value, 0);
  const isBusy = busyAction?.jobId === job.id;
  const running = Boolean(activeRun) || job.status === "running";
  const runDisabled = Boolean(busyAction) || !job.capabilities.mutable || running;
  const mutableReason = job.capabilities.mutable ? undefined : job.capabilities.reason ?? "OpenClaw cron mutations are unavailable.";
  const pauseTitle = job.enabled
    ? running
      ? "Pause future runs. The current OpenClaw run will continue because run cancellation is unsupported."
      : "Pause future scheduled runs"
    : "Resume this schedule";

  const actionClass = inDialog ? "h-11 w-full gap-2 rounded-lg border border-border px-3 text-sm" : "size-11 rounded-lg p-0";
  const actions = <TooltipProvider delayDuration={140}>
        <div className={inDialog
          ? "grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]"
          : cn("items-center justify-end gap-1 border-t border-border/70 px-2 py-1 sm:flex sm:shrink-0 sm:border-0 sm:p-0", expanded ? "flex" : "hidden")}>
          <JobActionTooltip label={running ? "Run unavailable" : "Run once now"} detail={running ? "This job already has an active OpenClaw run." : mutableReason ?? "Start one immediate run without changing the schedule."}>
            <Button type="button" variant={inDialog ? "default" : "ghost"} className={actionClass} disabled={runDisabled} aria-label={`Run ${job.name} once now`} onClick={() => void onAction("run", job)}>{isBusy && busyAction?.action === "run" ? <Loader2 className="size-4 motion-safe:animate-spin" /> : <Zap className="size-4" />}{inDialog && "Run now"}</Button>
          </JobActionTooltip>
          <JobActionTooltip label={job.enabled ? "Pause schedule" : "Resume schedule"} detail={mutableReason ?? pauseTitle}>
            <Button type="button" variant="ghost" className={actionClass} disabled={Boolean(busyAction) || !job.capabilities.mutable} aria-label={job.enabled ? `Pause ${job.name}` : `Resume ${job.name}`} onClick={() => void onAction(job.enabled ? "pause" : "resume", job)}>{isBusy && (busyAction?.action === "pause" || busyAction?.action === "resume") ? <Loader2 className="size-4 motion-safe:animate-spin" /> : job.enabled ? <Pause className="size-4" /> : <Play className="size-4" />}{inDialog && (job.enabled ? "Pause" : "Resume")}</Button>
          </JobActionTooltip>
          <JobActionTooltip label="Edit automation" detail={mutableReason ?? "Edit the OpenClaw schedule and instructions."}>
            <Button type="button" variant="ghost" className={actionClass} disabled={Boolean(busyAction) || !job.capabilities.mutable} aria-label={`Edit automation ${job.name}`} onClick={(event) => onEdit(job, event.currentTarget)}><Settings2 className="size-4" />{inDialog && "Edit"}</Button>
          </JobActionTooltip>
          <JobActionTooltip label="Delete job" detail={mutableReason ?? "Permanently remove this job from OpenClaw after confirmation."}>
            <Button type="button" variant="ghost" className={cn(actionClass, "text-muted-foreground hover:bg-destructive/10 hover:text-destructive")} disabled={Boolean(busyAction) || !job.capabilities.mutable} aria-label={`Delete ${job.name}`} onClick={onDelete}><Trash2 className="size-4" />{inDialog && "Delete"}</Button>
          </JobActionTooltip>
        </div>
      </TooltipProvider>;

  if (inDialog) {
    const status = running ? activeRun?.status === "queued" ? "Queued" : "Running"
      : job.status === "active" ? "Scheduled" : job.status;
    const lastRunAt = latestRun?.startedAt ?? job.lastRunAt;
    const schedule = humanSchedule(job);
    const timezone = job.trigger?.kind === "cron" ? job.trigger.timezone : null;
    return <article aria-busy={isBusy} className="min-w-0 space-y-4">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold tracking-tight">{schedule}</h2>
          <StatusBadge label={status} tone={tone(status.toLowerCase())} className={cn("capitalize", status === "scheduled" && scheduledJobBadgeClassName(surfaceTheme))} />
        </div>
        {timezone && !schedule.includes(timezone) && <p className="text-xs text-muted-foreground">{timezone}</p>}
        {actions}
        {mutableReason && <p className="text-sm text-muted-foreground">{mutableReason}</p>}
        {job.reauthorizationRequired && <p className="text-sm text-muted-foreground">Reauthorize in the owning conversation to continue.</p>}
        {running && <p className="text-sm text-muted-foreground">{job.enabled ? "Pausing affects future runs only." : "Future runs are paused."}</p>}
        {job.lastRunStatus === "error" && <p className="text-sm font-medium text-destructive">Last run failed</p>}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4 rounded-xl border border-border bg-card p-4 text-sm">
        <div><dt className="text-xs text-muted-foreground">Next run</dt><dd className="mt-1 font-medium">{job.status === "completed" ? "Completed" : !job.enabled ? "Paused" : job.nextRunAt ? formatDateTime(job.nextRunAt) : "Not scheduled"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Last run</dt><dd className="mt-1 font-medium">{lastRunAt ? formatDateTime(lastRunAt) : job.capabilities.runHistory ? "No runs yet" : "Unavailable"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Runs</dt><dd className="mt-1 font-medium">{job.capabilities.runHistory ? runs.length : "Unavailable"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Token usage</dt><dd className="mt-1 font-medium">{tokenValues.length ? formatCompactNumber(totalTokens) : "Not reported"}</dd></div>
      </dl>
      {job.prompt && <details className="rounded-xl border border-border bg-card px-4">
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Instructions</summary>
        <p className="whitespace-pre-wrap pb-4 text-sm leading-relaxed text-muted-foreground">{job.prompt}</p>
      </details>}
      {job.latestOutput && !runs.length && <div>
        <h3 className="mb-1 text-sm font-semibold">Latest result</h3>
        <p className="whitespace-pre-wrap text-sm leading-relaxed">{job.latestOutput}</p>
      </div>}
      {job.capabilities.runHistory && <JobRunHistory runs={runs} latestOutput={job.latestOutput} />}
      <SchedulerDetails job={job} agentName={agent?.name} workspaceName={workspace?.name} className="text-sm" />
    </article>;
  }

  return <article aria-busy={isBusy} className={cn(
    "group overflow-hidden rounded-xl border bg-card transition-colors motion-reduce:transition-none",
    occurrence ? "rounded-none border-x-0 border-y-transparent" :
      selected ? "border-primary/30 shadow-[0_8px_28px_hsl(var(--primary)/0.09)] ring-1 ring-primary/10" : "border-border hover:border-primary/20 hover:shadow-sm"
  )}>
    <div className="flex flex-col sm:flex-row sm:items-center sm:pr-2">
      <button type="button" className={cn("flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-4",
        occurrence ? "min-h-11 py-2" : "min-h-16 py-2.5")} onClick={onToggle} aria-expanded={expanded}>
        <span className={cn("relative flex shrink-0 items-center justify-center rounded-xl border", occurrence ? "size-8" : "size-10", statusIconTone(job.status))}>
          {job.status === "running" ? <Activity className="h-4 w-4" /> : job.enabled ? <CalendarClock className="h-4 w-4" /> : <CirclePause className="h-4 w-4" />}
          {job.status === "running" ? <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-card bg-[hsl(var(--status-success))] motion-safe:animate-pulse" /> : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="break-words text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{occurrence && job.trigger?.kind === "at" ? formatAutomationTime(job.trigger.at) : job.name}</span>
            <StatusBadge
              label={job.status === "active" ? "Scheduled" : job.status}
              tone={tone(job.status)}
              className={job.status === "scheduled" ? scheduledJobBadgeClassName(surfaceTheme) : undefined}
            />
            {job.status !== "failed" && job.lastRunStatus === "error" ? <StatusBadge label="Last run failed" tone="danger" /> : null}
          </span>
          {!occurrence ? <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className="truncate">{agent?.name ?? job.agentId ?? "Unbound agent"}</span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{humanSchedule(job)}</span>
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            <span className="hidden truncate sm:inline">{job.nextRunAt ? `Next ${formatDateTime(job.nextRunAt)}` : job.status === "paused" ? "Schedule paused" : ""}</span>
          </span> : null}
        </span>
        <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", expanded && "rotate-180")} />
      </button>

      {actions}
    </div>

    {expanded ? <div>
      <div className="min-h-0 overflow-hidden">
        <div className="border-t border-border bg-muted/[0.22] px-3 py-3 sm:px-4">
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            <JobMetric icon={UserRound} label="Owner" value={agent?.name ?? job.agentId ?? "Unbound"} detail={job.model ?? agent?.modelId ?? "Default model"} />
            <JobMetric icon={Building2} label="Workspace" value={workspace?.name ?? job.workspaceId ?? "Unknown"} detail={workspace?.path ?? "Workspace path unavailable"} />
            <JobMetric icon={History} label="Runs" value={job.capabilities.runHistory ? String(runs.length) : "Unavailable"} detail={activeRun?.startedAt ? `Active since ${formatDateTime(activeRun.startedAt)}` : firstRun?.startedAt ? `First ${formatDateTime(firstRun.startedAt)}` : "Never observed"} />
            <JobMetric icon={Coins} label="Token usage" value={tokenValues.length ? formatCompactNumber(totalTokens) : "Not reported"} detail={tokenValues.length ? `Across ${tokenValues.length} reported run${tokenValues.length === 1 ? "" : "s"}` : "Gateway usage unavailable"} />
          </div>

          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <InlineDetail label="Current state" value={running ? activeRun?.status === "queued" ? "Queued in OpenClaw" : "Running now" : job.enabled ? job.status === "failed" ? "Failed — recovery needed" : "Waiting for next run" : "Paused"} tone={job.status === "failed" ? "danger" : running ? "live" : "default"} />
            <InlineDetail label="Next run" value={job.nextRunAt ? formatDateTime(job.nextRunAt) : job.enabled ? "Not reported by Gateway" : "Paused"} />
            <InlineDetail label="Last run" value={latestRun?.startedAt ? `${formatDateTime(latestRun.startedAt)} · ${latestRun.status}` : job.lastRunAt ? formatDateTime(job.lastRunAt) : "No run history"} />
          </div>
          {job.reauthorizationRequired ? <p className="mt-2 text-xs text-muted-foreground">OpenClaw requires reauthorization in the owning conversation.</p> : null}
          {job.prompt ? <details className="mt-2 rounded-lg border border-border bg-card px-3">
            <summary className="min-h-10 cursor-pointer py-2.5 text-xs font-medium">Instructions</summary>
            <p className="pb-3 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">{job.prompt}</p>
          </details> : null}
          <SchedulerDetails job={job} className="mt-2 xl:hidden" />

          {latestRun?.error || latestRun?.output || job.latestOutput ? <div className={cn("mt-2 rounded-lg border px-3 py-2 text-[11px] leading-5", latestRun?.error ? "border-destructive/20 bg-destructive/[0.05] text-destructive" : "border-border bg-card text-muted-foreground")}><span className="mr-2 font-semibold uppercase tracking-[0.12em]">{latestRun?.error ? "Latest error" : "Latest result"}</span><span className="line-clamp-2">{latestRun?.error ?? latestRun?.output ?? job.latestOutput}</span></div> : null}
          <div className="mt-3 xl:hidden"><JobRunHistory runs={runs} /></div>
        </div>
      </div>
    </div> : null}
  </article>;
}

function JobMetric({ icon: Icon, label, value, detail }: { icon: typeof UserRound; label: string; value: string; detail: string }) { return <div className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/[0.08] text-primary"><Icon className="h-3.5 w-3.5" /></span><span className="min-w-0"><span className="block text-[9px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{label}</span><span className="mt-0.5 block truncate text-xs font-semibold text-foreground">{value}</span><span className="mt-0.5 block truncate text-[10px] text-muted-foreground">{detail}</span></span></div>; }
function InlineDetail({ label, value, tone: detailTone = "default" }: { label: string; value: string; tone?: "default" | "live" | "danger" }) { return <div className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2"><span className="shrink-0 text-[9px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{label}</span><span className={cn("truncate text-right text-[11px] font-medium", detailTone === "live" ? "text-[hsl(var(--status-success))]" : detailTone === "danger" ? "text-destructive" : "text-foreground")}>{value}</span></div>; }
function JobActionTooltip({ label, detail, children }: { label: string; detail: string; children: React.ReactNode }) { return <Tooltip><TooltipTrigger asChild><span className="inline-flex">{children}</span></TooltipTrigger><TooltipContent side="top" className="max-w-[240px] px-3 py-2"><p className="text-[11px] font-semibold text-foreground">{label}</p><p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">{detail}</p></TooltipContent></Tooltip>; }

function DeleteOperationDialog({ job, busy, onClose, onConfirm }: { job: OperationJob | null; busy: boolean; onClose: () => void; onConfirm: (job: OperationJob) => Promise<void> }) { return <Dialog open={Boolean(job)} onOpenChange={(open) => { if (!open && !busy) onClose(); }}><DialogContent className="w-[calc(100vw-24px)] max-w-[440px] gap-0 overflow-x-hidden overflow-y-auto rounded-[20px] border-border bg-popover p-0 [&_button]:min-h-11 [&_p]:[overflow-wrap:anywhere]"><div className="border-b border-border px-5 py-4 pr-16"><div className="flex items-start gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-destructive/20 bg-destructive/10 text-destructive"><Trash2 className="h-4 w-4" /></span><DialogHeader className="space-y-1"><DialogTitle className="text-base">Delete operation?</DialogTitle><DialogDescription>This permanently removes the job from OpenClaw and clears its AgentOS operation metadata.</DialogDescription></DialogHeader></div></div><div className="px-5 py-4"><p className="text-sm font-semibold text-foreground">{job?.name}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">Historical runtime evidence already held by OpenClaw may remain available through its session history. Future scheduled runs will stop.</p></div><div className="flex justify-end gap-2 border-t border-border bg-muted/25 px-5 py-3.5"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button type="button" variant="destructive" disabled={!job || busy} onClick={() => { if (job) void onConfirm(job); }}>{busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Trash2 className="mr-1.5 h-3.5 w-3.5" />}{busy ? "Deleting…" : "Delete job"}</Button></div></DialogContent></Dialog>; }

function JobDetail({ job, runs }: {
  job: OperationJob;
  runs: OperationsSnapshot["runs"];
}) {
  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-semibold text-foreground">{job.name}</p>
        {job.description ? <p className="mt-1 text-xs text-muted-foreground">{job.description}</p> : null}
      </div>
      <div className="space-y-2">
        <KeyValue label="Owner" value={job.agentId ?? "Unknown"} />
        <KeyValue label="Schedule" value={schedule(job)} />
        <KeyValue label="Last run" value={job.lastRunAt ? formatDateTime(job.lastRunAt) : "No run reported"} />
        <KeyValue label="Next run" value={job.nextRunAt ? formatDateTime(job.nextRunAt) : job.enabled ? "Unavailable" : "Paused"} />
        <KeyValue label="Health" value={job.health.degraded ? "Degraded" : job.health.successRate === null ? "No completed runs" : `${Math.round(job.health.successRate * 100)}% success`} />
      </div>
      <JobRunHistory runs={runs} />
      <SchedulerDetails job={job} />
    </div>
  );
}

function SchedulerDetails({ job, className, agentName, workspaceName }: { job: OperationJob; className?: string; agentName?: string; workspaceName?: string }) {
  return <details className={cn("text-xs text-muted-foreground", className)}>
    <summary className="min-h-10 cursor-pointer py-2.5 font-medium">Scheduler details</summary>
    {agentName && <KeyValue label="Owner" value={agentName} />}
    {workspaceName && <KeyValue label="Workspace" value={workspaceName} />}
    {agentName && <KeyValue label="Model" value={job.model ?? "Default model"} />}
    <KeyValue label="Concurrency" value={job.safety?.concurrency ?? "Managed by OpenClaw"} />
    <KeyValue label="Session" value={job.sessionTarget ?? "Managed by OpenClaw"} />
    <KeyValue label="Delivery" value={job.deliveryMode ?? "Not reported"} />
    <KeyValue label="Transport" value={job.capabilities.mutable ? "Native Gateway" : job.capabilities.reason ?? "Read-only"} />
  </details>;
}

function JobRunHistory({ runs, latestOutput }: { runs: OperationsSnapshot["runs"]; latestOutput?: string | null }) {
  const ordered = [...runs].sort((left, right) =>
    Date.parse(right.startedAt ?? right.endedAt ?? "") - Date.parse(left.startedAt ?? left.endedAt ?? "")
  );

  return (
    <SectionCard title="Run history">
      {ordered.length ? (
        <div className="divide-y divide-border">
          {ordered.slice(0, 12).map((run, index) => (
            <details key={run.id} open={index === 0 || undefined} className="group/run px-3 py-1.5">
              <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-2 text-xs [&::-webkit-details-marker]:hidden">
                <span className="flex items-center gap-1.5 font-medium">
                  <ChevronDown className="size-3.5 -rotate-90 text-muted-foreground group-open/run:rotate-0" aria-hidden="true" />
                  {index === 0 ? "Latest run" : run.startedAt ? formatDateTime(run.startedAt) : "Previous run"}
                </span>
                <StatusBadge label={run.status} tone={tone(run.status)} />
              </summary>
              <p className={cn("whitespace-pre-wrap break-words pb-1 text-sm leading-relaxed", run.error ? "text-destructive" : "text-muted-foreground")}>
                {run.error || run.output || (index === 0 && !["running", "queued"].includes(run.status) && latestOutput) || "The scheduler has no saved result for this run."}
              </p>
            </details>
          ))}
        </div>
      ) : <p className="p-3 text-sm text-muted-foreground">No run history is available yet.</p>}
    </SectionCard>
  );
}

const frequencyOptions = [
  ["weekdays", "Weekdays"],
  ["daily", "Every day"],
  ["weekly", "Every Monday"],
  ["hourly", "Every hour"],
  ["every", "Fixed interval"],
  ["at", "Run once"],
  ["custom", "Custom cron"]
] as const;
type Frequency = typeof frequencyOptions[number][0];

function AutomationForm({ schedulerDisabled, snapshot, activeWorkspaceId, job, onClose, restoreFocus, onSaved }: {
  schedulerDisabled: boolean;
  snapshot: MissionControlSnapshot;
  activeWorkspaceId: string | null;
  job: OperationJob | null;
  onClose: () => void;
  restoreFocus: () => void;
  onSaved: (jobId?: string) => Promise<void>;
}) {
  const agents = snapshot.agents.filter((agent) => !activeWorkspaceId || agent.workspaceId === activeWorkspaceId);
  const [agentId, setAgentId] = useState(() => agents.find(isWorkspaceManager)?.id ?? agents[0]?.id ?? "");
  const [name, setName] = useState(job?.name ?? "");
  const [prompt, setPrompt] = useState(job?.prompt ?? "");
  const [model, setModel] = useState(job?.model ?? "");
  const [description, setDescription] = useState(job?.description ?? "");
  const [thinking, setThinking] = useState(job?.thinking ?? "");
  const [paused, setPaused] = useState(schedulerDisabled);
  const [riskReview, setRiskReview] = useState(false);
  const existing = job?.trigger;
  const preset = existing?.kind === "cron" ? existing.expression.match(/^(\d+) (\d+) \* \* (\*|1-5|1)$/) : null;
  const [frequency, setFrequency] = useState<Frequency>(() => {
    if (!existing) return "weekdays";
    if (existing.kind !== "cron") return existing.kind;
    if (existing.expression === "0 * * * *") return "hourly";
    return preset ? preset[3] === "1-5" ? "weekdays" : preset[3] === "1" ? "weekly" : "daily" : "custom";
  });
  const [time, setTime] = useState(() => preset ? `${preset[2].padStart(2, "0")}:${preset[1].padStart(2, "0")}` : "09:00");
  const [timezone, setTimezone] = useState(() => existing?.kind === "cron"
    ? existing.timezone ?? ""
    : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [expression, setExpression] = useState(existing?.kind === "cron" ? existing.expression : "0 9 * * 1-5");
  const [interval, setInterval] = useState(existing?.kind === "every" ? String(existing.everyMs / 1_000) : "3600");
  const [runAt, setRunAt] = useState(existing?.kind === "at" ? localDateTimeValue(existing.at) : "");
  const scheduleFields = { frequency, time, timezone, expression, interval, runAt };
  const initialSchedule = useRef(JSON.stringify(scheduleFields));
  const canEditInstructions = !job || job.payloadKind === "agentTurn";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const agent = agents.find((entry) => entry.id === agentId);
    if (!job && (!agent || !name.trim() || !prompt.trim())) return;
    setSaving(true);
    setError(null);
    try {
      const trigger = !job || (existing && initialSchedule.current !== JSON.stringify(scheduleFields))
        ? automationTrigger(scheduleFields) : undefined;
      const changes = job ? {
        ...(trigger ? { trigger } : {}),
        ...(name.trim() !== job.name ? { name: name.trim() } : {}),
        ...(description.trim() !== (job.description ?? "") ? { description: description.trim() } : {}),
        ...(canEditInstructions && prompt !== (job.prompt ?? "") ? { prompt } : {}),
        ...(canEditInstructions && model.trim() !== (job.model ?? "") ? { model: model.trim() || null } : {}),
        ...(canEditInstructions && thinking !== (job.thinking ?? "") ? { thinking: thinking || null } : {})
      } : null;
      if (job && !Object.keys(changes ?? {}).length) {
        onClose();
        return;
      }
      const result = await postOperation(job
        ? { action: "update", jobId: job.id, expectedConfigRevision: job.configRevision ?? undefined, ...changes }
        : {
            action: "create", name: name.trim(), description: description.trim() || null, prompt: prompt.trim(),
            workspaceId: agent!.workspaceId, agentId, model: model.trim() || null, enabled: !paused,
            thinking: DEFAULT_TASK_THINKING, trigger
          });
      toast.success(job ? "Automation updated." : paused ? "Automation created and paused." : "Automation scheduled.");
      await onSaved(job?.id ?? result.jobId);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "";
      setError(/no model is configured/i.test(detail)
        ? "Choose a model under Advanced options or connect a model for this employee first."
        : detail || "Unable to save the schedule.");
    } finally {
      setSaving(false);
    }
  }

  const showTimezone = frequency !== "at" && frequency !== "every";
  return <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
    <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
      className="inset-0 block h-dvh max-h-dvh w-full max-w-none translate-x-0 translate-y-0 overflow-hidden rounded-none border-0 p-0 sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:max-w-[38rem] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border"
      closeClassName="right-[max(0.75rem,env(safe-area-inset-right))] top-[max(0.75rem,env(safe-area-inset-top))] grid size-11 place-items-center">
      <form onSubmit={submit} className="flex h-full max-h-[inherit] flex-col">
        <div className="shrink-0 border-b border-border px-5 pb-4 pt-[max(1rem,env(safe-area-inset-top))] pr-16 sm:px-6 sm:pt-5 sm:pr-16">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><CalendarClock className="size-5" aria-hidden="true" /></span>
            <DialogHeader className="min-w-0 space-y-1 [&_p]:line-clamp-2 [&_p]:[overflow-wrap:anywhere]">
              <DialogTitle>{job ? "Edit automation" : "New automation"}</DialogTitle>
              <DialogDescription>{job?.name ?? "Choose what an agent should do and when it should run."}</DialogDescription>
            </DialogHeader>
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
          <>
            {!job && !name && !prompt && (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Report templates">
                {(["daily", "weekly", "risks"] as const).map(period => (
                  <Button key={period} type="button" variant="secondary" className="min-h-11 min-w-[7rem] flex-1"
                    onClick={() => {
                      setName(reportTemplates[period].name);
                      setPrompt(reportTemplates[period].prompt);
                      setRiskReview(period === "risks");
                      if (period === "risks") {
                        setAgentId("");
                        setPaused(true);
                      }
                      setFrequency(period === "risks" ? "weekdays" : period);
                      document.getElementById("schedule-name")?.focus();
                    }}>{reportTemplates[period].name}</Button>
                ))}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name"><Input id="schedule-name" className="min-h-11 text-base sm:text-sm" value={name} maxLength={160} onChange={(event) => setName(event.target.value)} placeholder="Morning workspace brief" required /></Field>
              {!job ? <Field label="Agent"><select value={agentId} onChange={(event) => setAgentId(event.target.value)} className={selectClassName} required>
                {riskReview && <option value="">Choose an employee</option>}
                {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}{!activeWorkspaceId ? " · " + (snapshot.workspaces.find(w => w.id === agent.workspaceId)?.name ?? agent.workspaceId) : ""}</option>)}
              </select></Field> : null}
            </div>
            {riskReview && <p className="text-sm leading-5 text-muted-foreground">
              This check asks the employee to report risks and suggest next steps. It uses their existing tools and permissions.
              Review the instructions before enabling runs. Results appear in Scheduled.
            </p>}
            {canEditInstructions ? <Field label="Instructions"><Textarea value={prompt} maxLength={20_000} onChange={(event) => setPrompt(event.target.value)}
              placeholder="Summarize new project notes and flag open decisions." className="min-h-24 resize-y text-base sm:text-sm" required /></Field> : null}
          </>
          {!job || existing ? <fieldset className="space-y-3 rounded-xl border border-border bg-muted/25 p-3.5">
            <legend className="px-1.5 text-sm font-semibold text-foreground">Schedule</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Frequency"><select value={frequency} className={selectClassName} onChange={(event) => setFrequency(event.target.value as Frequency)}>
                {frequencyOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select></Field>
              {frequency === "weekdays" || frequency === "daily" || frequency === "weekly" ? <Field label="Time"><Input className="min-h-11 text-base sm:text-sm" type="time" value={time} onChange={(event) => setTime(event.target.value)} required /></Field> : null}
              {frequency === "custom" ? <Field label="Cron expression"><Input className="min-h-11 font-mono text-base sm:text-sm" value={expression} onChange={(event) => setExpression(event.target.value)} required /></Field> : null}
              {frequency === "every" ? <Field label="Interval in seconds"><Input className="min-h-11 text-base sm:text-sm" type="number" min={10} step="0.001" value={interval} onChange={(event) => setInterval(event.target.value)} required /></Field> : null}
              {frequency === "at" ? <Field label="Date and time on this device"><Input className="min-h-11 text-base sm:text-sm" type="datetime-local" step="1" value={runAt} onChange={(event) => setRunAt(event.target.value)} required /></Field> : null}
              {showTimezone ? <Field label="Time zone"><Input className="min-h-11 text-base sm:text-sm" value={timezone} onChange={(event) => setTimezone(event.target.value)} placeholder="Gateway time zone" /></Field> : null}
            </div>
            {frequency === "hourly" ? <p className="text-xs text-muted-foreground">Runs at the start of each hour.</p> : null}
          </fieldset> : <p className="text-sm text-muted-foreground">This schedule type is managed in OpenClaw.</p>}
          <>
            <details className="rounded-xl border border-border px-3.5">
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Advanced options</summary>
              <div className="grid gap-3 pb-3.5 sm:grid-cols-2">
                <Field label="Description"><Input className="min-h-11 text-base sm:text-sm" maxLength={2_000} value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
                {canEditInstructions ? <Field label="Model override"><Input className="min-h-11 text-base sm:text-sm" maxLength={200} value={model} onChange={(event) => setModel(event.target.value)} placeholder="Use agent default" /></Field> : null}
                {job && canEditInstructions ? <Field label="Thinking level"><select className={selectClassName} value={thinking} onChange={(event) => setThinking(event.target.value)}>
                  <option value="">Use agent default</option>
                  {[...new Set(["off", "minimal", "low", "medium", "high", "xhigh", ...(job.thinking ? [job.thinking] : [])])].map((level) =>
                    <option key={level} value={level}>{level}</option>)}
                </select></Field> : null}
              </div>
            </details>
            {!job && <p className="text-sm text-muted-foreground" role="status">
              {schedulerDisabled && "The scheduler is off. "}
              {paused ? "No automatic runs until you resume this schedule." : frequency === "at" && runAt
                ? "Scheduled for " + runAt.replace("T", " ") + " local time." : "OpenClaw confirms the next run after saving."}
            </p>}
            {!job ? <label className="flex min-h-11 items-center gap-2.5 text-sm font-medium text-foreground">
              <input type="checkbox" checked={paused} onChange={(event) => setPaused(event.target.checked)} className="size-4 accent-primary" />
              Save paused
            </label> : null}
          </>
          {error ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</p> : null}
        </div>
        <div className="grid shrink-0 grid-cols-2 gap-2 border-t border-border bg-popover px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex sm:justify-end sm:px-6">
          <Button type="button" variant="secondary" className="min-h-11" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button type="submit" className="min-h-11" disabled={saving || (!job && !agents.some(agent => agent.id === agentId))}>
            {saving ? <Loader2 className="mr-2 size-4 motion-safe:animate-spin" aria-hidden="true" /> : null}
            {saving ? "Saving…" : job ? "Save changes" : paused ? "Save paused" : "Create automation"}
          </Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

const selectClassName = "min-h-11 w-full rounded-lg border border-input bg-card px-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:text-sm";
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block min-w-0 space-y-1.5"><span className="block text-sm font-medium text-foreground">{label}</span>{children}</label>;
}
function localDateTimeValue(iso: string) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}
function automationTrigger({ frequency, time, timezone, expression, interval, runAt }: {
  frequency: Frequency; time: string; timezone: string; expression: string; interval: string; runAt: string;
}): OperationTrigger {
  if (frequency === "at") {
    const date = new Date(runAt);
    if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now()) throw new Error("Choose a date and time in the future.");
    return { kind: "at", at: date.toISOString() };
  }
  if (frequency === "every") {
    const everyMs = Math.round(Number(interval) * 1_000);
    if (!Number.isSafeInteger(everyMs) || everyMs < 10_000) throw new Error("Enter an interval of at least 10 seconds.");
    return { kind: "every", everyMs };
  }
  const zone = timezone.trim() || null;
  if (zone) {
    try { new Intl.DateTimeFormat("en", { timeZone: zone }); }
    catch { throw new Error("Enter a valid time zone such as Europe/Istanbul."); }
  }
  if (frequency === "custom") return { kind: "cron", expression: expression.trim(), timezone: zone };
  if (frequency === "hourly") return { kind: "cron", expression: "0 * * * *", timezone: zone };
  const [hour, minute] = time.split(":").map(Number);
  return { kind: "cron", expression: `${minute} ${hour} * * ${frequency === "weekdays" ? "1-5" : frequency === "weekly" ? "1" : "*"}`, timezone: zone };
}
function describeCron(expression: string) { const normalized = expression.trim(); if (normalized === "0 9 * * 1-5") return "Every weekday at 09:00"; if (normalized === "0 9 * * *") return "Every day at 09:00"; if (normalized === "0 * * * *") return "Every hour, on the hour"; return normalized ? `Custom schedule (${normalized})` : "Enter a schedule"; }
function schedule(job: OperationJob) { if (!job.trigger) return "Unknown schedule"; return job.trigger.kind === "cron" ? `${job.trigger.expression} · ${job.trigger.timezone ?? "Gateway local time"}` : job.trigger.kind === "every" ? `Every ${Math.round(job.trigger.everyMs / 60000)} min` : `Once at ${new Date(job.trigger.at).toLocaleString()}`; }
function humanSchedule(job: OperationJob) { if (!job.trigger) return "Schedule unavailable"; if (job.trigger.kind === "every") return `Every ${formatDuration(job.trigger.everyMs)}`; if (job.trigger.kind === "at") return `Once · ${formatDateTime(job.trigger.at)}`; const description = describeCron(job.trigger.expression); return description.startsWith("Custom schedule") ? `${job.trigger.expression} · ${job.trigger.timezone ?? "Gateway timezone"}` : description; }
function formatDateTime(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? "Unknown" : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date); }
function formatDuration(milliseconds: number) { if (milliseconds < 60_000) return `${Math.round(milliseconds / 1_000)} sec`; if (milliseconds < 3_600_000) return `${Math.round(milliseconds / 60_000)} min`; if (milliseconds < 86_400_000) return `${Math.round(milliseconds / 3_600_000)} hr`; return `${Math.round(milliseconds / 86_400_000)} day`; }
function formatCompactNumber(value: number) { return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value); }
function scheduledJobBadgeClassName(surfaceTheme: "dark" | "light") { return surfaceTheme === "light" ? "border-blue-300/70 bg-blue-50 text-blue-700 [&>span]:bg-blue-500" : "border-blue-300/25 bg-blue-300/10 text-blue-100 [&>span]:bg-blue-300"; }
function statusIconTone(status: OperationJob["status"]) { return status === "failed" ? "border-destructive/20 bg-destructive/[0.07] text-destructive" : status === "running" ? "border-[hsl(var(--status-success)/0.25)] bg-[hsl(var(--status-success)/0.08)] text-[hsl(var(--status-success))]" : status === "paused" ? "border-border bg-muted text-muted-foreground" : "border-primary/20 bg-primary/[0.08] text-primary"; }
function tone(status: string) { return status === "failed" || status === "error" ? "danger" : status === "running" || status === "queued" ? "warning" : status === "completed" || status === "ok" || status === "active" ? "success" : "muted" as const; }
