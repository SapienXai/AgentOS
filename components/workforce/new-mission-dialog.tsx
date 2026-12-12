"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { Loader2, ArrowUpRight, Users } from "lucide-react";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { useSurfaceTheme } from "@/components/ui/surface-theme-provider";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { resolveEmployeeWorkReadiness } from "@/lib/openclaw/readiness";
import { modelsHref } from "@/lib/openclaw/domains/models-navigation";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import { availableEmployees, suggestEmployee } from "@/lib/agentos/workforce/assignment";
import { useTaskDrafts, type TaskDraft } from "./task-drafts";

type TaskDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: MissionControlSnapshot;
  activeWorkspaceId: string | null;
  initialEmployee?: string;
  review?: { source: string; version: string; author: string; brief: string };
  allowIsolation?: boolean;
  onSubmitted: (missionId: string) => Promise<void>;
};

export function NewMissionDialog(props: TaskDialogProps) {
  const key = JSON.stringify([props.activeWorkspaceId, props.initialEmployee ?? null, props.review?.source, props.review?.version]);
  return props.open ? <TaskForm key={key} {...props} draftKey={key} /> : null;
}

function TaskForm({ onOpenChange, snapshot, activeWorkspaceId, onSubmitted, initialEmployee, review, allowIsolation, draftKey }: TaskDialogProps & { draftKey: string }) {
  const { surfaceTheme } = useSurfaceTheme();
  const drafts = useTaskDrafts();
  const [draft, setDraft] = useState<TaskDraft>(() => drafts.get(draftKey) ?? {
    goal: review?.brief ?? "", expectedOutcome: "", acceptanceCriteria: "", agentId: initialEmployee ?? "", mode: "standard"
  });
  const { goal, expectedOutcome, acceptanceCriteria, agentId } = draft;
  const request = useRef(draft.request);
  const sending = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  function update(patch: Partial<TaskDraft>) {
    const next = { ...draft, request: request.current, ...patch };
    drafts.set(draftKey, next);
    setDraft(next);
  }
  const [submitting, setSubmitting] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eligibleAgents = useMemo(() => availableEmployees(snapshot.agents, activeWorkspaceId, review?.author),
    [snapshot.agents, activeWorkspaceId, review?.author]);
  const suggestion = useMemo(() => !review && !agentId && eligibleAgents.length > 1
    ? suggestEmployee(eligibleAgents, goal, Boolean(draft.coordinateTeam)) : null,
    [eligibleAgents, goal, agentId, draft.coordinateTeam, review]);
  const assignee = agentId || (eligibleAgents.length === 1 ? eligibleAgents[0].id : suggestion?.id ?? "");
  const employee = eligibleAgents.find(agent => agent.id === assignee);
  const readiness = employee && resolveEmployeeWorkReadiness(snapshot, employee.modelId);
  const needsModel = readiness?.state === "needs-setup" && readiness.label === "Connect a model";
  const blocked = readiness?.state === "needs-setup" && (!needsModel || !employee?.modelId || employee.modelId === "unassigned");
  const mode = allowIsolation ? draft.mode : "standard";

  async function sendRequest(url: string, init: RequestInit, timeout: number) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      const result = await response.json() as { dispatchId?: string; error?: string };
      return { response, result };
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function submit() {
    const mission = goal.trim();
    if (!mission) {
      setError("Describe what you want this employee to accomplish.");
      return;
    }
    if (eligibleAgents.length === 0) {
      setError("Select an available employee in the current workspace.");
      return;
    }
    if (!assignee || !eligibleAgents.some((agent) => agent.id === assignee)) {
      setError("Choose an employee for this task.");
      return;
    }
    if (submitting || sending.current || blocked) return;
    const workspaceId = activeWorkspaceId ?? eligibleAgents.find((agent) => agent.id === assignee)?.workspaceId;
    const intent = { mission, coordinateTeam: draft.coordinateTeam || undefined, executionMode: mode, agentId: assignee, workspaceId, expectedOutcome: expectedOutcome.trim(), acceptanceCriteria: acceptanceCriteria.trim() };
    const signature = JSON.stringify(intent);
    if (request.current?.signature !== signature) {
      request.current = { signature, id: `task:${crypto.randomUUID()}` };
    }
    // Lock the confirmed recipient while a lost response is being reconciled.
    update({ agentId: assignee });
    const requestId = request.current.id;
    sending.current = true;
    setSubmitting(true);
    setError(null);
    try {
      let response: Response;
      let result: { dispatchId?: string; error?: string } = {};
      try {
        ({ response, result } = await sendRequest("/api/mission", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...intent, requestId })
        }, 45_000));
        if (response.status >= 500) throw new Error("Unconfirmed task admission");
      } catch {
        // A lost reply does not mean the runtime rejected the task.
        setReconciling(true);
        const check = await sendRequest("/api/mission?requestId=" + encodeURIComponent(requestId),
          { cache: "no-store" }, 12_000).catch(() => null);
        if (!check?.response.ok) throw new Error([result.error, "Task status is unconfirmed. Retry with the same draft to avoid duplicate work."].filter(Boolean).join(" "));
        ({ response, result } = check);
      }
      if (!response.ok || result.error) throw new Error(result.error || "Task could not be started.");
      if (!result.dispatchId) throw new Error("OpenClaw accepted the request without returning a task reference.");
      drafts.delete(draftKey);
      onOpenChange(false);
      void onSubmitted(result.dispatchId).catch(() => {
        toast.message("Task accepted. Refresh Tasks to see the latest status.");
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Task could not be started.");
    } finally {
      sending.current = false;
      setSubmitting(false);
      setReconciling(false);
    }
  }

  return (
    <MissionControlDialogShell
      open
      surfaceTheme={surfaceTheme}
      variant="quiet"
      onOpenChange={value => { if (!submitting) onOpenChange(value); }}
      showCloseButton={!submitting}
      contentClassName="sm:max-w-xl sm:h-auto sm:max-h-[85dvh]"
      title={review ? "Ask a teammate" : "Assign task"}
      onOpenAutoFocus={event => {
        event.preventDefault();
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        document.getElementById("mission-goal")?.focus({ preventScroll: true });
      }}
      onCloseAutoFocus={event => {
        if (opener.current?.isConnected) {
          event.preventDefault();
          opener.current.focus({ preventScroll: true });
        }
      }}
      description={review ? "Check what you’ll share. This starts a separate review in the same workspace." : "Describe the result you need."}
      footerInnerClassName="gap-2 sm:justify-end"
      footer={<>
        <Button className="h-11 flex-1 sm:flex-none" variant="secondary" disabled={submitting}
          onClick={() => { drafts.delete(draftKey); onOpenChange(false); }}>
          {goal || expectedOutcome || acceptanceCriteria ? "Discard draft" : "Cancel"}
        </Button>
        <Button className="h-11 flex-1 sm:flex-none" type="submit" form="workforce-assign-task"
          disabled={submitting || !employee || blocked || !goal.trim()}>
          {submitting ? <Loader2 className="mr-2 size-4 motion-safe:animate-spin" /> : <ArrowUpRight aria-hidden="true" className="mr-2 size-4" />}
          {submitting ? "Sending…" : review ? "Start review" : "Start task"}
        </Button>
      </>}
    >
      <form id="workforce-assign-task" aria-label={review ? "Request peer review" : "Assign task"} className="space-y-4 py-1" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <div>
          <Label htmlFor="mission-goal">{review ? "Review brief" : "What should they do?"}</Label>
          <Textarea id="mission-goal" name="goal" required value={goal}
            onChange={event => update({ goal: event.target.value })}
            placeholder="Prepare a launch brief with three recommendations."
            className="mt-2 min-h-28 resize-y text-base leading-relaxed sm:text-sm" disabled={submitting} />
        </div>
        <div>
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="mission-agent">{review ? "Reviewer" : "Employee"}</Label>
            <span className="text-xs text-muted-foreground" role="status">{suggestion ? "Suggested · " + suggestion.reason : null}</span>
          </div>
          <select id="mission-agent" name="employee" required value={employee?.id ?? ""} onChange={event => update({ agentId: event.target.value })}
            disabled={submitting || !eligibleAgents.length || Boolean(initialEmployee && employee)} className="mt-2 h-11 w-full rounded-lg border border-border bg-background px-3 text-base sm:text-sm">
            <option value="">{suggestion ? "Use suggestion" : "Choose an employee"}</option>
            {eligibleAgents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
          </select>
          {!eligibleAgents.length && <p role="status" className="mt-2 text-sm">No employees are available in this workspace.</p>}
          {readiness && readiness.state !== "ready" && <div className="mt-2 text-sm" role="status">
            {readiness.state === "needs-setup" && blocked ? <Link href={needsModel ? modelsHref("all", assignee) : "/settings#runtime"}
              className="inline-flex min-h-11 items-center text-primary underline">{readiness.label}</Link> : needsModel ? "Model access will be verified on start." : readiness.label}
          </div>}
        </div>
        {!review && (eligibleAgents.length > 1 || draft.coordinateTeam) && (
          <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-border p-3 has-[:checked]:border-primary/50 has-[:checked]:bg-primary/5">
            <Users className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="flex-1 text-sm font-medium">Work as a team
              <span className="mt-1 block text-xs font-normal leading-5 text-muted-foreground">Ask the lead to split the work and get a second opinion where permitted.</span>
            </span>
            <input name="coordinateTeam" className="mt-1 size-4 accent-primary" type="checkbox" checked={Boolean(draft.coordinateTeam)}
              disabled={submitting} onChange={event => update({ coordinateTeam: event.target.checked })} />
          </label>
        )}
          <details open={Boolean(expectedOutcome || acceptanceCriteria) || undefined} className="workforce-disclosure">
            <summary>Result details <span className="text-muted-foreground">(optional)</span></summary>
            <div className="space-y-3 pt-3">
              <div>
                <Label htmlFor="mission-outcome">Expected outcome</Label>
                <Textarea id="mission-outcome" className="mt-2 min-h-16 text-base sm:text-sm" value={expectedOutcome}
                  onChange={(event) => update({ expectedOutcome: event.target.value })} maxLength={500} disabled={submitting} />
              </div>
              <div>
                <Label htmlFor="mission-criteria">How to check the result</Label>
                <Textarea id="mission-criteria" className="mt-2 min-h-16 text-base sm:text-sm" value={acceptanceCriteria}
                  onChange={(event) => update({ acceptanceCriteria: event.target.value })} maxLength={1500} disabled={submitting} />
              </div>
            </div>
          </details>
        {allowIsolation && <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={mode === "isolated-worktree"} disabled={submitting}
            onChange={event => update({ mode: event.target.checked ? "isolated-worktree" : "standard" })} />
          Run in an isolated worktree
        </label>}
        {!review && !submitting && <Link href="/missions?view=scheduled" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline">Set up recurring work</Link>}
        {error && <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-[hsl(var(--status-danger-foreground))]">{error}</p>}
        <p className="text-xs text-muted-foreground" role="status">{reconciling ? "Checking whether OpenClaw received the task…" : submitting ? "Waiting for confirmation…" : "Closing keeps your draft in this tab."}</p>
      </form>
    </MissionControlDialogShell>
  );
}
