"use client";

import { RememberNote } from "./remember-note";

import { canAcceptDelivery } from "@/lib/agentos/workforce/delivery";
import { Textarea } from "@/components/ui/textarea";
import { taskAction } from "./task-action";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { availableEmployees, reviewBrief } from "@/lib/agentos/workforce/assignment";
import { NewMissionDialog } from "./new-mission-dialog";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, Ban, ChevronRight, Clock3, Download, FileText, Play, RefreshCw, ShieldAlert } from "lucide-react";

import { KeyValue, SectionCard, StatusBadge } from "@/components/operations/operations-ui";
import { Button } from "@/components/ui/button";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import type { WorkforceDeliverable, WorkforceMissionProjection, WorkforceTimelineEvent } from "@/lib/agentos/workforce/types";
import { cn } from "@/lib/utils";

const ResultContent = dynamic(() => import("@/components/mission-control/agent-chat-message-content")
  .then(module => module.AgentChatMessageContent), {
    loading: () => <p role="status" className="text-sm text-muted-foreground">Loading result…</p>
  });

export function MissionDetailPage({
  initial,
  snapshot,
  connectionState,
  attentionRefreshGeneration,
  refresh
}: {
  initial: WorkforceMissionProjection;
  snapshot: MissionControlSnapshot;
  connectionState: "connecting" | "live" | "retrying";
  attentionRefreshGeneration: number;
  refresh: () => Promise<void>;
}) {
  const router = useRouter();
  const [peerVersion, setPeerVersion] = useState<string>();
  const [mission, setMission] = useState(initial);
  const action = taskAction(mission, true);
  const disconnected = connectionState === "retrying" || mission.connection === "reconnecting";
  const taskActionPath = "/missions/" + encodeURIComponent(mission.id);
  const [loading, setLoading] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRead = useRef<AbortController | null>(null);
  const currentWorkSignature = useMemo(() => {
    const root = snapshot.tasks.find((task) => task.id === mission.rootTaskId || task.dispatchId === mission.id);
    const parentSessionKey = root?.metadata.openClawSessionKey;
    const knownTasks = new Set(mission.workTree.map((item) => item.taskId));
    return snapshot.tasks.filter((task) => task.id === root?.id || knownTasks.has(task.id) ||
      (typeof parentSessionKey === "string" && task.metadata.requesterSessionKey === parentSessionKey))
      .map((task) => `${task.id}:${task.updatedAt}:${task.status}:${task.artifactCount}:${task.warningCount}`)
      .sort().join("|");
  }, [snapshot.tasks, mission.id, mission.rootTaskId, mission.workTree]);

  const loadMission = useCallback(async () => {
    const controller = new AbortController();
    pendingRead.current?.abort();
    pendingRead.current = controller;
    setLoading(true);
    try {
      const response = await fetch(`/api/missions/${encodeURIComponent(initial.id)}`, {
        cache: "no-store",
        signal: controller.signal
      });
      const next = (await response.json()) as WorkforceMissionProjection & { error?: string };
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(next.error || "Mission details are unavailable.");
      setMission(next);
      setError(null);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Mission details are unavailable.");
    } finally {
      if (pendingRead.current === controller) {
        pendingRead.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, [initial.id]);

  useEffect(() => {
    if (connectionState === "retrying") return;
    const scheduledRead = window.setTimeout(() => void loadMission(), 170);
    return () => window.clearTimeout(scheduledRead);
  }, [attentionRefreshGeneration, connectionState, currentWorkSignature, loadMission]);

  useEffect(() => () => pendingRead.current?.abort(), [initial.id]);

  const waitingForReply = mission.deliverable?.awaitingRevision;
  const watching = waitingForReply || ["starting", "running", "waiting-worker", "queued", "reconnecting"].includes(mission.state);
  useEffect(() => {
    if (!watching || connectionState === "retrying") return;
    let delay = waitingForReply ? 5000 : 15000;
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      if (!pendingRead.current) void loadMission();
      delay = Math.min(delay * 2, 60000);
      timer = window.setTimeout(check, delay);
    };
    // The stream is primary. A sparse read catches a late transcript even after a long background tab suspension.
    if (document.visibilityState === "visible") timer = window.setTimeout(check, delay);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [watching, waitingForReply, connectionState, loadMission, currentWorkSignature]);

  const useGoal = mission.goal.length <= 112 && mission.goal.startsWith(mission.title.replace(/…$/, ""));
  const delivery = mission.deliverable;
  const peerAvailable = mission.availableActions.canReview && canAcceptDelivery(mission) &&
    delivery?.summary && delivery.version && mission.primaryAgentId && mission.workspaceId &&
    availableEmployees(snapshot.agents, mission.workspaceId, mission.primaryAgentId).length > 0;

  async function cancelMission() {
    if (!mission.availableActions.canCancel || actionPending) return;
    if (!window.confirm("Stop this task and its current runtime work?")) return;
    const targetId = mission.rootTaskId ?? mission.dispatchId;
    if (!targetId) return;
    setActionPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(targetId)}/abort`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dispatchId: mission.dispatchId, reason: "Stopped from Workforce mission control." })
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok || result.error) throw new Error(result.error || "The task could not be stopped.");
      await refresh();
      await loadMission();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The task could not be stopped.");
    } finally {
      setActionPending(false);
    }
  }

  async function resumeMission() {
    if (!mission.availableActions.canResume || actionPending || !mission.rootTaskId) return;
    setActionPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(mission.rootTaskId)}/control`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "continue",
          message: "Continue from the last confirmed runtime state.",
          dispatchId: mission.dispatchId,
          idempotencyKey: `mission:${mission.id}:continue`
        })
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok || result.error) throw new Error(result.error || "The task could not be continued.");
      await refresh();
      await loadMission();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The task could not be continued.");
    } finally {
      setActionPending(false);
    }
  }

  async function requestRevision(message: string) {
    if (!mission.rootTaskId || actionPending || !mission.deliverable?.version || disconnected) return false;
    setActionPending(true);
    setError(null);
    setReceipt(null);
    try {
      const response = await fetch("/api/tasks/" + encodeURIComponent(mission.rootTaskId) + "/control", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "continue", dispatchId: mission.dispatchId,
          message, revisionOf: mission.deliverable.version })
      });
      const result = await response.json();
      if (!response.ok || result.error) {
        setError(result.error || "Check task status before retrying.");
        return false;
      }
      setReceipt(result.historyPersistenceWarning || "Changes requested.");
      await loadMission();
      return true;
    } catch {
      setError("The reply was lost. Refresh before retrying the same request.");
      return false;
    } finally {
      setActionPending(false);
    }
  }

  async function acceptDeliverable() {
    if (!mission.rootTaskId || actionPending) return;
    setActionPending(true);
    setError(null);
    try {
      const response = await fetch("/api/task-reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskId: mission.rootTaskId,
          dispatchId: mission.dispatchId,
          version: mission.deliverable?.version,
          status: "accepted",
          action: "Accepted the deliverable."
        })
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "The review could not be saved.");
      setReceipt(null);
      await loadMission();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The review could not be saved.");
    } finally {
      setActionPending(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/missions" className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Tasks
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => void loadMission()} disabled={loading} className="h-11 rounded-lg px-2.5 text-sm sm:h-9 sm:text-xs">
            <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loading && "motion-safe:animate-spin")} aria-hidden="true" /> Refresh
          </Button>
          {mission.availableActions.canResume ? <Button variant="secondary" size="sm" onClick={() => void resumeMission()} disabled={actionPending || disconnected} className="h-11 rounded-lg px-2.5 text-sm sm:h-9 sm:text-xs"><Play className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> {actionPending ? "Continuing…" : "Continue task"}</Button> : null}
          {mission.availableActions.canCancel ? <Button variant="secondary" size="sm" onClick={() => void cancelMission()} disabled={actionPending || disconnected} className="h-11 rounded-lg px-2.5 text-sm sm:h-9 sm:text-xs text-[hsl(var(--status-danger-foreground))]"><Ban className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> {actionPending ? "Requesting stop…" : "Stop task"}</Button> : null}
        </div>
      </div>

      <header className="min-w-0 space-y-2 pb-1">
        <h1 className="text-balance font-display text-xl font-semibold leading-tight text-foreground [overflow-wrap:anywhere] sm:text-2xl">
          {useGoal ? mission.goal : mission.title}
        </h1>
        {!useGoal && mission.title !== mission.goal &&
          <details className="text-sm text-muted-foreground">
            <summary className="min-h-11 cursor-pointer py-3 font-medium">Task instructions</summary>
            <p className="whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]">{mission.goal}</p>
          </details>}
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge label={mission.stateLabel} tone={waitingForReply ? "info" : stateTone(mission.state)} />
          <span className="text-xs text-muted-foreground">{mission.primaryAgentName}</span>
          {mission.workspaceName ? <span className="text-xs text-muted-foreground">· {mission.workspaceName}</span> : null}
          {mission.connection === "reconnecting" ? <span className="text-xs text-[hsl(var(--status-warning-foreground))]">· Runtime reconnecting</span> : null}
        </div>
      </header>

      {mission.expectedOutcome || mission.acceptanceCriteria ? (
        <details className="rounded-lg border border-border bg-card/45 px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold">Expected result</summary>
          {mission.expectedOutcome ? <p className="mt-2 whitespace-pre-wrap break-words text-sm">{mission.expectedOutcome}</p> : null}
          {mission.acceptanceCriteria ? (
            <div className="mt-2">
              <p className="text-xs font-semibold text-muted-foreground">Acceptance criteria</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm">{mission.acceptanceCriteria}</p>
            </div>
          ) : null}
        </details>
      ) : null}

      {disconnected && <p role="status" className="text-sm text-muted-foreground">Reconnecting. Showing the last confirmed result. Actions will resume when connected.</p>}
      {receipt && <p role="status" className="text-sm text-muted-foreground">{receipt}</p>}
      {error ? <div className="rounded-lg border border-[hsl(var(--status-danger)/0.30)] bg-[hsl(var(--status-danger)/0.08)] p-3 text-sm text-[hsl(var(--status-danger-foreground))]" role="alert">{error} <Button variant="secondary" size="sm" disabled={loading} onClick={() => void loadMission()}>Refresh task</Button></div> : null}

      {mission.state !== "completed" ? <section className={cn("rounded-xl border p-4", mission.state === "waiting-human" || mission.state === "blocked" || mission.state === "failed" ? "border-[hsl(var(--status-warning)/0.35)] bg-[hsl(var(--status-warning)/0.08)]" : "border-border bg-card/55")}>
        <div className="flex items-start gap-3">
          {mission.state === "waiting-human" || mission.state === "blocked" || mission.state === "failed" ? <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-[hsl(var(--status-warning-foreground))]" aria-hidden="true" /> : <Clock3 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />}
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">{currentStateTitle(mission)}</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{currentStateDetail(mission)}</p>
            {action.href !== taskActionPath ? <Link href={action.href} className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">{action.label} <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" /></Link> : null}
          </div>
        </div>
      </section> : null}

      {peerVersion && (!peerAvailable || peerVersion !== delivery?.version) &&
        <p role="alert" className="text-sm">The task or team changed. Check the latest result before sharing.</p>}
      {peerAvailable && peerVersion && peerVersion === delivery?.version && delivery.summary && mission.primaryAgentId &&
        <NewMissionDialog open snapshot={snapshot} activeWorkspaceId={mission.workspaceId}
          review={{ author: mission.primaryAgentId, source: mission.id, version: peerVersion,
            brief: reviewBrief(mission.title, mission.acceptanceCriteria, delivery.summary) }}
          onOpenChange={open => { if (!open) setPeerVersion(undefined); }}
          onSubmitted={async id => router.push("/missions/" + encodeURIComponent(id))} />}
      {mission.deliverable ? <MissionDeliverable mission={mission}
        onPeer={peerAvailable ? () => setPeerVersion(delivery?.version) : undefined} actionPending={actionPending || disconnected} onRevise={requestRevision} onAccept={() => void acceptDeliverable()} /> : null}

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-3">
          {mission.workTree.some(item => item.relationship === "delegated") &&
            <SectionCard title="Team progress">
              <div className="divide-y divide-border">
                {mission.workTree.map(item => (
                  <div key={item.id} className="flex min-w-0 items-center gap-3 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{item.agentName}</p>
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {mission.activeWorkers.find(worker => worker.taskId && worker.taskId === item.taskId)?.activity || item.title}
                      </p>
                    </div>
                    <StatusBadge label={item.state === "waiting-worker" ? "Waiting" : item.state.replace("-", " ")}
                      className="capitalize" tone={stateTone(item.state)} />
                  </div>
                ))}
              </div>
            </SectionCard>}

          {mission.timeline.length > 0 && <details className="rounded-lg border border-border bg-card/45">
            <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-medium">Activity ({mission.timeline.length})</summary>
            <div className="divide-y divide-border border-t border-border">{mission.timeline.map(event => <TimelineRow key={event.id} event={event} />)}</div>
          </details>}
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <SectionCard title="Execution summary">
            <div className="px-3 py-1"><KeyValue label="Started" value={<TaskDate value={mission.startedAt} />} /><KeyValue label="Duration" value={formatDuration(mission.durationMs)} /><KeyValue label="Worker" value={mission.primaryAgentName} /><KeyValue label="Runtime state" value={mission.connection === "reconnecting" ? "Reconnecting" : mission.stateLabel} /></div>
          </SectionCard>
          <details className="rounded-lg border border-border bg-card/45 p-3">
            <summary className="cursor-pointer list-none text-xs font-semibold text-foreground">Technical details</summary>
            <div className="mt-3 space-y-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]"><p>Mission reference: <span className="font-mono text-foreground">{mission.id}</span></p><p>Dispatch: <span className="font-mono text-foreground">{mission.runtime.dispatchId ?? "Not bound"}</span></p><p>Tasks: <span className="font-mono text-foreground">{mission.runtime.taskIds.join(", ") || "None"}</span></p><p>Sessions: <span className="font-mono text-foreground">{mission.runtime.sessionIds.join(", ") || "None"}</span></p><p>Runtimes: <span className="font-mono text-foreground">{mission.runtime.runtimeIds.join(", ") || "None"}</span></p></div>
          </details>
        </div>
      </div>
    </div>
  );
}

const outcomeLabel: Record<WorkforceDeliverable["outcome"], string> = {
  delivered: "Delivered",
  partial: "Partial result",
  "needs-review": "Needs review",
  unverified: "Unverified",
  failed: "No deliverable"
};

function MissionDeliverable({ mission, actionPending, onAccept, onRevise, onPeer }: {
  onPeer?: () => void;
  onRevise: (message: string) => Promise<boolean>;
  mission: WorkforceMissionProjection;
  actionPending: boolean;
  onAccept: () => void;
}) {
  const [revision, setRevision] = useState<string | null>(null);
  const [editingVersion, setEditingVersion] = useState<string>();
  const deliverable = mission.deliverable;
  if (!deliverable) return null;
  const accepted = deliverable.review?.status === "accepted";
  const canAccept = canAcceptDelivery(mission);
  const { canReview, canRevise, canDownload } = mission.availableActions;
  const changed = editingVersion !== deliverable.version;

  return (
    <SectionCard
      title="Deliverable"
      action={<StatusBadge label={outcomeLabel[deliverable.outcome]} tone={deliverable.outcome === "delivered" ? "success" : "warning"} />}
    >
      <div id="deliverable" className="scroll-mt-4 space-y-4 px-4 py-4 sm:px-5">
        {deliverable.summary ? (
          <ResultContent text={deliverable.summary} className="max-w-prose text-sm leading-relaxed [overflow-wrap:anywhere]" />
        ) : (
          <p className="text-sm text-muted-foreground">
            {deliverable.artifactCount ? "The work produced the files below." : "There is no saved result for this run."}
          </p>
        )}
        {deliverable.evidence.length > 0 ? (
          <ul className="list-disc space-y-1 pl-4 text-sm text-[hsl(var(--status-warning-foreground))]">
            {deliverable.evidence.map((item) => <li key={item}>{item}</li>)}
          </ul>
        ) : null}
        {mission.artifacts.length > 0 ? (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
            {mission.artifacts.map((artifact) => (
              <li key={artifact.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <FileText className="size-4 shrink-0 text-primary" aria-hidden="true" />
                <div className="min-w-[min(12rem,70%)] flex-1">
                  <p className="break-words text-sm font-medium text-foreground">{artifact.displayPath}</p>
                  <p className="text-xs text-muted-foreground">
                    {artifact.bytes !== null ? formatFileSize(artifact.bytes) : "File unavailable"}
                  </p>
                </div>
                {artifact.availability === "available" && canDownload ? (
                  <Button asChild variant="secondary" size="sm" className="min-h-10">
                    <a
                      href={`/api/missions/${encodeURIComponent(mission.id)}?artifact=${artifact.id}`}
                      aria-label={`Download ${artifact.displayPath}`}
                    >
                      <Download className="size-3.5" aria-hidden="true" /> Download
                    </a>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {accepted ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground" role="status">Accepted <TaskDate value={deliverable.review?.reviewedAt ?? null} /></p>
            {mission.workspaceId && <RememberNote key={mission.workspaceId} workspaceId={mission.workspaceId} workspaceName={mission.workspaceName || "this workspace"} />}
          </div>
        ) : mission.state === "completed" && !canReview ? (
          <p className="text-sm text-muted-foreground">An operator can review this result and request changes.</p>
        ) : mission.state === "completed" && revision !== null ? (
          <form className="space-y-3" onSubmit={async event => {
            event.preventDefault();
            if (!changed && revision.trim() && await onRevise(revision.trim())) setRevision(null);
          }}>
            <label htmlFor="revision-note" className="text-sm font-medium">What should {mission.primaryAgentName} change?</label>
            <Textarea id="revision-note" autoFocus className="min-h-24 text-base sm:text-sm" maxLength={3000}
              value={revision} onChange={event => setRevision(event.target.value)} disabled={actionPending}
              placeholder="Describe what’s missing or what to correct." />
            {changed && <p role="alert" className="text-sm">The result changed. Check the latest version before continuing.</p>}
            <div className="flex flex-wrap gap-2">
              {changed ? <Button type="button" onClick={() => setEditingVersion(deliverable.version)}>Use latest result</Button> :
                <Button type="submit" className="min-h-11" disabled={actionPending || !revision.trim()}>Send changes</Button>}
              <Button type="button" variant="secondary" className="min-h-11" disabled={actionPending} onClick={() => setRevision(null)}>Cancel</Button>
            </div>
          </form>
        ) : mission.state === "completed" && (
          <div className="flex flex-wrap items-center gap-2">
            {canAccept && <Button type="button" className="min-h-11" disabled={actionPending} onClick={onAccept}>Accept result</Button>}
            {canRevise && deliverable.version ? (
              <Button type="button" variant="secondary" className="min-h-11" disabled={actionPending}
                onClick={() => { setEditingVersion(deliverable.version); setRevision(""); }}>Request changes</Button>
            ) : deliverable.awaitingRevision ? null : <p className="text-xs text-muted-foreground">Changes require a confirmed task session.</p>}
            {onPeer && <Button type="button" variant="ghost" className="min-h-11" disabled={actionPending} onClick={onPeer}>Ask a teammate</Button>}
          </div>
        )}
        {!canDownload && mission.artifacts.length > 0 && <p className="text-xs text-muted-foreground">File downloads require workspace access.</p>}
      </div>
    </SectionCard>
  );
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function TimelineRow({ event }: { event: WorkforceTimelineEvent }) {
  return <div className="flex gap-3 px-3 py-3"><span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", event.kind === "failed" || event.kind === "blocked" ? "bg-[hsl(var(--status-danger))]" : event.kind === "approval" ? "bg-[hsl(var(--status-warning))]" : event.kind === "completed" ? "bg-[hsl(var(--status-success))]" : "bg-primary")} aria-hidden="true" /><div className="min-w-0 flex-1"><div className="flex flex-wrap items-baseline justify-between gap-2"><p className="text-xs font-semibold text-foreground">{event.title}</p><time dateTime={event.at} className="text-[0.65rem] text-muted-foreground"><TaskDate value={event.at} /></time></div>{event.detail ? <p className="mt-1 line-clamp-3 break-words text-xs leading-5 text-muted-foreground">{event.detail}</p> : null}{event.workerLabel ? <p className="mt-1 text-[0.65rem] text-muted-foreground">{event.workerLabel}</p> : null}</div></div>;
}

function currentStateTitle(mission: WorkforceMissionProjection) {
  if (mission.admission === "unknown" && mission.state === "starting") return "Confirming delivery to OpenClaw";
  if (mission.state === "waiting-human") return "Waiting for your decision";
  if (mission.state === "waiting-worker") return "Waiting for a delegated worker";
  if (mission.state === "reconnecting") return "OpenClaw is reconnecting";
  if (mission.state === "failed") return "Task needs recovery";
  if (mission.state === "blocked") return "Task is blocked";
  if (mission.state === "cancelled") return "Task stopped";
  if (mission.state === "completed") return "Task done";
  if (mission.state === "queued") return "Task queued";
  if (mission.state === "starting") return "Task is starting";
  return `${mission.primaryAgentName} is working`;
}

function currentStateDetail(mission: WorkforceMissionProjection) {
  if (mission.humanControlItems[0]) return mission.humanControlItems[0].summary;
  if (mission.admission === "unknown" && mission.state === "starting") return "Refresh to check the original request. Starting a new task could repeat the work.";
  if (mission.error) return mission.error;
  if (mission.state === "waiting-worker") return "The assigned employee is waiting for a teammate’s result.";
  if (mission.state === "reconnecting") return "AgentOS will refresh this task when the Gateway reconnects.";
  if (mission.state === "completed") return "The run has finished. Review the saved result and available files below.";
  if (mission.state === "cancelled") return "No more work is scheduled for this run.";
  if (mission.state === "queued") return "Waiting for the assigned employee to start.";
  if (mission.state === "starting") return "Waiting for confirmation from OpenClaw.";
  if (mission.summary && !/dispatch runner|deliverables\//i.test(mission.summary)) return mission.summary;
  return "You can leave this page. The result will appear in Tasks.";
}

function stateTone(state: WorkforceMissionProjection["state"] | "idle") {
  if (state === "completed") return "success" as const;
  if (state === "failed" || state === "blocked") return "danger" as const;
  if (state === "waiting-human") return "warning" as const;
  if (state === "waiting-worker" || state === "reconnecting" || state === "queued") return "purple" as const;
  return "info" as const;
}

const noSubscription = () => () => {};
function TaskDate({ value }: { value: string | null }) {
  const client = useSyncExternalStore(noSubscription, () => true, () => false);
  if (!value) return "Not available";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available";
  if (!client) return date.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  return date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function formatDuration(value: number | null) {
  if (value === null) return "Not available";
  const totalMinutes = Math.floor(value / 60_000);
  if (totalMinutes < 1) return "Less than a minute";
  if (totalMinutes < 60) return `${totalMinutes}m`;
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`;
}
