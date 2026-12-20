"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronRight, Inbox, Loader2, ShieldAlert, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AttentionAction, AttentionItem, HumanControlInbox as HumanControlInboxPayload } from "@/lib/agentos/contracts";
import {
  groupHumanControlItems,
  HUMAN_CONTROL_INBOX_REFRESH_DEBOUNCE_MS,
  preserveQuestionAnswers,
  runtimeImpact,
  shouldScheduleHumanControlRefresh
} from "@/components/operations/human-control-inbox.utils";
import { resolveAttentionDestination } from "@/lib/agentos/attention-destinations";
import { cn } from "@/lib/utils";

type SurfaceTheme = "dark" | "light";

type InboxProps = {
  surfaceTheme: SurfaceTheme;
  attentionRefreshGeneration: number;
  mode?: "card" | "page" | "section";
  missionId?: string | null;
  prefetch?: boolean;
  onSummaryChange?: (summary: HumanControlInboxPayload["summary"] | null) => void;
};

export function HumanControlInbox(props: InboxProps) {
  // Never carry pending requests, answers or recovery details across mission scopes.
  return <ScopedInbox key={props.missionId ?? ""} {...props} />;
}

function ScopedInbox({
  surfaceTheme,
  attentionRefreshGeneration,
  mode = "card",
  missionId = null,
  prefetch = false,
  onSummaryChange
}: InboxProps) {
  const [open, setOpen] = useState(false);
  const [payload, setPayload] = useState<HumanControlInboxPayload | null>(null);
  const [checkResult, setCheckResult] = useState<{ message: string; unresolved?: AttentionItem } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const refreshGenerationRef = useRef(attentionRefreshGeneration);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferredRefreshRef = useRef(false);
  const openRef = useRef(open);
  const loadingRef = useRef(loading);
  const pendingIdRef = useRef(pendingId);
  const loadInboxRef = useRef<() => Promise<void>>(async () => {});

  const visible = mode !== "card" || open;
  const shouldLoad = visible || prefetch;
  openRef.current = shouldLoad;
  loadingRef.current = loading;
  pendingIdRef.current = pendingId;

  useEffect(() => {
    if (!shouldLoad || payload || loading || error) return;
    void loadInboxRef.current();
  }, [error, loading, mode, missionId, payload, shouldLoad]);

  async function loadInbox(check?: AttentionItem) {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (missionId) params.set("missionId", missionId);
      if (check) {
        setCheckResult(null);
        params.set("recheck", "1");
        if (check.source.taskId) params.set("taskId", check.source.taskId);
      }
      const query = params.size ? "?" + params : "";
      const response = await fetch(`/api/human-control${query}`, { cache: "no-store" });
      const nextPayload = (await response.json()) as HumanControlInboxPayload & { error?: string };
      if (!response.ok || nextPayload.error) throw new Error(nextPayload.error || "Human Control is unavailable.");
      if (!check) setCheckResult(previous => previous?.unresolved ? previous : null);
      if (check && nextPayload.recheck) {
        const { doctor, task } = nextPayload.recheck;
        const detail = {
          "confirmed-output": "OpenClaw recorded a completed run with output.",
          active: "OpenClaw reports an active run. Completion is pending.",
          unverified: "Task recovery is unverified. Check the original run before retrying.",
          "not-requested": "This check only verifies service health."
        }[task];
        setCheckResult({
          message: `${check.mission?.title || check.title} · Doctor ${doctor}. ${detail} No work was resubmitted.`,
          unresolved: task === "unverified" ? check : undefined
        });
      }
      setPayload(nextPayload);
      setAnswers((current) => preserveQuestionAnswers(nextPayload.items, current));
      onSummaryChange?.(nextPayload.summary);
    } catch (reason) {
      onSummaryChange?.(null);
      setError(reason instanceof Error ? reason.message : "Human Control is unavailable.");
    } finally {
      setLoading(false);
    }
  }

  loadInboxRef.current = loadInbox;

  const scheduleInboxRefresh = useCallback(() => {
    if (refreshTimerRef.current) return;
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      if (!openRef.current) return;
      if (!shouldScheduleHumanControlRefresh({
        open: openRef.current,
        loading: loadingRef.current,
        pendingAction: Boolean(pendingIdRef.current)
      })) {
        deferredRefreshRef.current = true;
        return;
      }
      void loadInboxRef.current();
    }, HUMAN_CONTROL_INBOX_REFRESH_DEBOUNCE_MS);
  }, []);

  useEffect(() => {
    if (refreshGenerationRef.current === attentionRefreshGeneration) return;
    refreshGenerationRef.current = attentionRefreshGeneration;
    if (!shouldLoad) return;
    if (pendingId || loading) {
      deferredRefreshRef.current = true;
      return;
    }
    scheduleInboxRefresh();
  }, [attentionRefreshGeneration, loading, mode, pendingId, scheduleInboxRefresh, shouldLoad]);

  useEffect(() => {
    if (!shouldLoad || pendingId || loading || !deferredRefreshRef.current) return;
    deferredRefreshRef.current = false;
    scheduleInboxRefresh();
  }, [loading, pendingId, scheduleInboxRefresh, shouldLoad]);

  useEffect(() => () => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
  }, []);

  useEffect(() => {
    if (!visible || !payload || error) return;
    const now = Date.now();
    let next = Infinity;
    for (const { recovery } of payload.items) {
      if (recovery?.reason !== "cooldown" || !recovery.cooldownUntil) continue;
      const deadline = Date.parse(recovery.cooldownUntil);
      if (deadline > now) next = Math.min(next, deadline);
    }
    if (!Number.isFinite(next) || next - now > 2_147_483_647) return;
    // Coalesce simultaneous expiries with Gateway events. No Doctor probe or resubmission.
    const refresh = () => {
      if (document.hidden) return;
      document.removeEventListener("visibilitychange", refresh);
      scheduleInboxRefresh();
    };
    const timer = setTimeout(() => {
      if (document.hidden) document.addEventListener("visibilitychange", refresh);
      else refresh();
    }, next - now);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [visible, payload, error, scheduleInboxRefresh]);

  async function runAction(item: AttentionItem, action: AttentionAction["id"], actionPayload?: { answers: { answers: Record<string, string[]> } }) {
    setPendingId(item.id);
    setError(null);
    try {
      const response = await fetch("/api/human-control/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, itemId: item.id, ...actionPayload })
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok || result.error) throw new Error(result.error || "The action could not be completed.");
      setPayload(null);
      setAnswers({});
      deferredRefreshRef.current = false;
      await loadInbox();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The action could not be completed.");
    } finally {
      setPendingId(null);
    }
  }

  const summary = payload?.summary;
  const impact = payload && runtimeImpact(payload.items);
  const unresolved = checkResult?.unresolved;
  const inboxContent = (
    <div className={cn("flex min-h-0 flex-col gap-3", mode !== "card" ? "" : "max-h-[min(88dvh,760px)] overflow-hidden")}>
      <p role="status" className="text-xs leading-5 text-muted-foreground empty:hidden">{checkResult?.message}</p>
      {unresolved && !payload?.items.some(item => item.source.taskId === unresolved.source.taskId && item.recovery) ?
        <Button variant="secondary" className="self-start" disabled={loading || !!pendingId} onClick={() => void loadInbox(unresolved)}>Recheck original task</Button> : null}
      {impact ? <p className="text-sm font-semibold text-foreground">{impact}</p> : null}
      {payload?.issues?.length ? <div className="rounded-lg border border-[hsl(var(--status-warning)/0.30)] bg-[hsl(var(--status-warning)/0.08)] p-3 text-xs leading-5 text-[hsl(var(--status-warning-foreground))]" role="status"><div className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><div><p className="font-semibold">Some OpenClaw attention state could not be verified.</p><ul className="mt-1 list-disc space-y-0.5 pl-4">{payload.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul></div></div></div> : null}
      {loading && !payload ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading current attention…</div>
      ) : error ? (
        <div className="rounded-lg border border-[hsl(var(--status-danger)/0.30)] bg-[hsl(var(--status-danger)/0.08)] p-3 text-sm text-[hsl(var(--status-danger-foreground))]" role="alert">{error}<Button variant="secondary" size="sm" className="mt-3 h-8 rounded-lg text-xs" onClick={() => { setPayload(null); void loadInbox(); }}>Try again</Button></div>
      ) : payload?.items.length ? (
        <div className={cn("space-y-2", mode !== "card" ? "" : "min-h-0 overflow-y-auto pr-1")}>{groupHumanControlItems(payload.items).map((group) => <AttentionRow key={group.key} item={group.item} group={group} pending={pendingId === group.item.id} checking={loading || !!pendingId} onCheck={() => void loadInbox(group.item)} answers={answers} onAnswerChange={(questionId, values) => setAnswers((current) => ({ ...current, [questionId]: values }))} onAction={(action, actionPayload) => void runAction(group.item, action, actionPayload)} />)}</div>
      ) : (
        unresolved ? null : payload?.sources.runtime === "unavailable" || payload?.issues?.length ? (
          <p role="status" className="text-sm text-muted-foreground">Current work could not be verified. Refresh when OpenClaw is reachable.</p>
        ) : <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border p-10 text-center"><Check className="h-7 w-7 text-[hsl(var(--status-success-foreground))]" aria-hidden="true" /><p className="mt-3 text-sm font-semibold text-foreground">Nothing needs your attention</p><p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{payload?.issues?.length ? "No verified pending items are currently available." : "OpenClaw has no current approvals, questions, suggestions, or actionable blockers."}</p></div>
      )}
    </div>
  );

  if (mode === "section") {
    return <section aria-label="Decisions and approvals" className="space-y-3">
      <div><h2 className="text-base font-semibold">Decisions and approvals</h2><p className="mt-1 text-sm text-muted-foreground">Pending decisions across this OpenClaw installation.</p></div>
      {inboxContent}
    </section>;
  }

  if (mode === "page") {
    return <section className="flex min-w-0 flex-col gap-3"><div className="flex items-start gap-2.5"><div className="mt-0.5 rounded-lg border border-[hsl(var(--status-warning)/0.25)] bg-[hsl(var(--status-warning)/0.10)] p-2 text-[hsl(var(--status-warning-foreground))]"><Inbox className="h-4 w-4" aria-hidden="true" /></div><div><h1 className="font-display text-[1.48rem] font-semibold leading-tight text-foreground">Needs you</h1><p className="mt-1.5 text-xs leading-5 text-muted-foreground">Every unresolved approval, question, blocker, and recovery decision in one operator queue.</p></div></div>{summary ? <InboxSummary summary={summary} /> : null}{inboxContent}</section>;
  }

  const hasPending = Boolean(summary?.totalPending);
  const unverified = !!unresolved || payload?.sources.runtime === "unavailable" || !!payload?.issues?.length || !!error;
  const queueIconClass = !summary || unverified
    ? "border-border bg-muted text-muted-foreground"
    : hasPending
      ? "border-[hsl(var(--status-warning)/0.25)] bg-[hsl(var(--status-warning)/0.10)] text-[hsl(var(--status-warning-foreground))]"
      : "border-[hsl(var(--status-success)/0.25)] bg-[hsl(var(--status-success)/0.10)] text-[hsl(var(--status-success-foreground))]";
  const queueTitle = unverified && !hasPending ? "Queue status unverified" : !summary ? "Checking operator queue" : hasPending ? "Needs your attention" : "Operator queue clear";

  return <section className={cn("cockpit-panel rounded-xl border p-3", surfaceTheme === "dark" ? "border-border/80" : "border-border")}><div className="flex items-start justify-between gap-3"><div className="flex min-w-0 items-start gap-2.5"><div className={cn("mt-0.5 rounded-lg border p-2", queueIconClass)}><Inbox className="h-4 w-4" aria-hidden="true" /></div><div className="min-w-0"><p className="text-sm font-semibold text-foreground">{queueTitle}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">{summary ? hasPending ? `${summary.totalPending} pending item${summary.totalPending === 1 ? "" : "s"}.` : unverified ? "Open the queue to review connection issues." : "No verified approvals, questions, or blockers." : "Checking approvals, questions, and active blockers."}</p></div></div><Button size="sm" variant="secondary" className="h-8 shrink-0 rounded-lg px-2.5 text-xs" onClick={() => setOpen(true)}>{summary ? "View all" : "Open queue"}<ChevronRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" /></Button></div>{summary ? <InboxSummary summary={summary} /> : null}<Dialog open={open} onOpenChange={(nextOpen) => { setOpen(nextOpen); if (nextOpen) { setPayload(null); setError(null); setAnswers({}); } }}><DialogContent className="flex max-h-[min(88dvh,760px)] max-w-2xl flex-col gap-3 overflow-hidden rounded-[18px] p-4 sm:p-5"><DialogHeader className="pr-8"><DialogTitle className="text-lg">Needs your attention</DialogTitle><DialogDescription className="text-xs leading-5">Current OpenClaw items that need an operator decision or action.</DialogDescription></DialogHeader>{inboxContent}</DialogContent></Dialog></section>;
}

function InboxSummary({ summary }: { summary: HumanControlInboxPayload["summary"] }) {
  const values = [
    ["Approvals", summary.approvals],
    ["Questions", summary.questions],
    ["Suggested work", summary.suggestedWork],
    ["Setup / blockers", summary.setupAndBlockers],
    ["Runtime issues", summary.runtimeIssues]
  ] as const;
  return <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">{values.map(([label, value]) => <div key={label} className="rounded-lg border border-border/70 bg-background/30 px-2.5 py-2"><p className="text-[0.58rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{label}</p><p className="mt-1 text-sm font-semibold text-foreground">{value}</p></div>)}</div>;
}

function AttentionRow({
  item,
  group,
  pending,
  checking,
  onCheck,
  answers,
  onAnswerChange,
  onAction
}: {
  item: AttentionItem;
  group: ReturnType<typeof groupHumanControlItems>[number];
  pending: boolean;
  checking: boolean;
  onCheck: () => void;
  answers: Record<string, string[]>;
  onAnswerChange: (questionId: string, values: string[]) => void;
  onAction: (action: AttentionAction["id"], payload?: { answers: { answers: Record<string, string[]> } }) => void;
}) {
  const typeLabel = item.type === "suggested-work" ? "Suggested work" : item.type === "runtime-issue" ? "Runtime issue" : item.type === "needs-setup" ? "Needs setup" : item.type === "blocked" ? "Blocked" : item.type === "approval" ? "Approval" : "Question";
  const isQuestion = item.type === "question";
  const primaryAction = item.availableActions.find((action) => ["approve", "answer", "accept", "open-setup", "review-policy", "inspect"].includes(action.id));
  const secondaryActions = item.availableActions.filter((action) => action !== primaryAction && ["deny", "dismiss", "review"].includes(action.id));
  const canAnswer = isQuestion && item.question?.every((question) => (answers[question.questionId] ?? []).length > 0);
  const destination = primaryAction ? resolveAttentionDestination(item, primaryAction.id) : null;

  return (
    <article className="rounded-xl border border-border/80 bg-card/55 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={cn("rounded-full px-2 py-0.5 text-[0.58rem] font-semibold uppercase tracking-[0.12em]", item.severity === "critical" ? "bg-[hsl(var(--status-danger)/0.13)] text-[hsl(var(--status-danger-foreground))]" : item.severity === "high" ? "bg-[hsl(var(--status-warning)/0.13)] text-[hsl(var(--status-warning-foreground))]" : "bg-muted text-muted-foreground")}>{typeLabel}</span>
            {item.worker.label ? <span className="truncate text-[0.68rem] font-medium text-muted-foreground">{item.worker.label}</span> : null}
            {group.items.length > 1 ? <span className="rounded-full bg-muted px-2 py-0.5 text-[0.58rem] font-medium text-muted-foreground">Seen in {group.items.length} active contexts</span> : null}
          </div>
          <h3 className="mt-2 text-sm font-semibold text-foreground">{item.title}</h3>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{item.summary}</p>
          {item.worker.id || item.evidence?.capabilityId || item.source.sessionKey ? <p className="mt-1 text-[0.68rem] text-muted-foreground">{item.worker.label ? `Worker ${item.worker.label}` : "Worker context unavailable"}{item.evidence?.capabilityId ? ` · Capability ${item.evidence.capabilityId}` : ""}{item.source.sessionKey ? ` · Session ${shortId(item.source.sessionKey)}` : ""}</p> : null}
          {item.mission?.title ? <p className="mt-1 text-[0.68rem] text-muted-foreground">Mission: {item.mission.title}{item.recovery && item.source.taskId ? ` · Task ${shortId(item.source.taskId)}` : ""}</p> : null}
          {item.recovery ? <RecoveryDetail recovery={item.recovery} /> : null}
          {item.createdAt ? <p className="mt-1 text-xs text-muted-foreground">{formatAttentionTime(item.createdAt)}</p> : null}
        </div>
        {item.type === "runtime-issue" ? <AlertTriangle className="mt-1 h-4 w-4 shrink-0 text-[hsl(var(--status-warning-foreground))]" aria-hidden="true" /> : item.type === "approval" ? <ShieldAlert className="mt-1 h-4 w-4 shrink-0 text-[hsl(var(--status-warning-foreground))]" aria-hidden="true" /> : null}
      </div>
      {isQuestion ? <QuestionAnswer item={item} answers={answers} onAnswerChange={onAnswerChange} /> : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {item.recovery ? <Button size="sm" variant="secondary" aria-disabled={checking} aria-busy={checking} onClick={() => { if (!checking) onCheck(); }}
          aria-label={`Recheck ${item.mission?.title || item.title}${item.source.taskId ? " · " + shortId(item.source.taskId) : ""}`}>Recheck</Button> : null}
        {primaryAction?.id === "approve" || primaryAction?.id === "answer" || primaryAction?.id === "accept" ? (
          <Button size="sm" className="h-8 rounded-lg px-3 text-xs" disabled={pending || (primaryAction.id === "answer" && !canAnswer)} onClick={() => onAction(primaryAction.id, primaryAction.id === "answer" ? { answers: { answers } } : undefined)}>
            {pending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
            {pending ? "Resolving…" : primaryAction.label}
          </Button>
        ) : primaryAction && ["open-setup", "review-policy", "inspect"].includes(primaryAction.id) && destination ? (
          <Button asChild size="sm" variant="secondary" className="h-8 rounded-lg px-3 text-xs"><Link href={destination.href} title={destination.reason}>{destination.label}</Link></Button>
        ) : null}
        {secondaryActions.map((action) => action.id === "review" ? <Button key={action.id} asChild size="sm" variant="ghost" className="h-8 rounded-lg px-2.5 text-xs"><Link href={resolveAttentionDestination(item, action.id).href}>{resolveAttentionDestination(item, action.id).label}</Link></Button> : <Button key={action.id} size="sm" variant="ghost" className="h-8 rounded-lg px-2.5 text-xs" disabled={pending} onClick={() => onAction(action.id)}>{action.id === "deny" ? <X className="mr-1 h-3.5 w-3.5" aria-hidden="true" /> : null}{action.label}</Button>)}
      </div>
    </article>
  );
}

function RecoveryDetail({ recovery }: { recovery: NonNullable<AttentionItem["recovery"]> }) {
  const guidance = {
    unconfirmed: "Check the original destination before deciding whether to resend. No automatic retry.",
    authorization: "Review access and renew the affected connection before continuing.",
    cooldown: "OpenClaw has not confirmed progress. Check the cooldown before retrying.",
    gateway: "Check Gateway health, then verify each affected task.",
    doctor: "Review the OpenClaw Doctor findings before authorizing a repair.",
    review: "Check the last run and its output before retrying."
  };
  return <div className="mt-2 space-y-1 break-words text-xs leading-5">
    <p>{guidance[recovery.reason]}</p>
    <p className="text-muted-foreground">
      {recovery.profile ? `Profile ${recovery.profile} · ` : recovery.reason === "authorization" || recovery.reason === "cooldown" ? "Profile unverified · " : null}
      {typeof recovery.elapsedMs === "number" ? `Total wait at last check ${Math.floor(recovery.elapsedMs / 60000)}m ${Math.floor(recovery.elapsedMs / 1000) % 60}s` : "Wait time unknown"}
    </p>
    {typeof recovery.humanWaitMs === "number" ? <p>Awaiting review since last report · {Math.floor(recovery.humanWaitMs / 60000)}m {Math.floor(recovery.humanWaitMs / 1000) % 60}s</p> : null}
    {recovery.activeFallback ? <p>OpenClaw fallback · {recovery.activeFallback}</p> : null}
    {recovery.cooldownUntil ? <p>{recovery.cooldownSource} cooldown ends <time dateTime={recovery.cooldownUntil}>{new Date(recovery.cooldownUntil).toLocaleString()}</time></p> : null}
    {recovery.lastProgressAt ? <p>Last task update · <time dateTime={recovery.lastProgressAt}>{new Date(recovery.lastProgressAt).toLocaleString()}</time></p> : null}
  </div>;
}

export function QuestionAnswer({ item, answers, onAnswerChange }: { item: AttentionItem; answers: Record<string, string[]>; onAnswerChange: (questionId: string, values: string[]) => void }) {
  return <div className="mt-3 space-y-3">{item.question?.map((question) => {
    const selected = answers[question.questionId] ?? [];
    return <div key={question.questionId} className="space-y-2"><p className="text-xs font-medium text-foreground">{question.text}</p>{question.options.length > 0 ? <div className="flex flex-wrap gap-1.5">{question.options.map((option) => { const active = selected.includes(option.label); return <button key={option.label} type="button" className={cn("rounded-lg border px-2.5 py-1.5 text-xs transition-colors", active ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-muted hover:text-foreground")} onClick={() => onAnswerChange(question.questionId, question.multiSelect ? active ? selected.filter((value) => value !== option.label) : [...selected, option.label] : [option.label])}>{option.label}</button>; })}</div> : null}{question.options.length === 0 || question.isOther ? question.isSecret ? <Input type="password" value={selected[0] ?? ""} onChange={(event) => onAnswerChange(question.questionId, [event.target.value])} placeholder="Enter a private answer…" className="text-xs" aria-label={`Private answer: ${question.text}`} /> : <Textarea value={selected[0] ?? ""} onChange={(event) => onAnswerChange(question.questionId, [event.target.value])} placeholder="Type your answer…" className="min-h-20 text-xs" aria-label={`Answer: ${question.text}`} /> : null}</div>;
  })}</div>;
}

function shortId(value: string) {
  return value.length > 18 ? `${value.slice(0, 10)}…${value.slice(-4)}` : value;
}

function formatAttentionTime(value: string) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
