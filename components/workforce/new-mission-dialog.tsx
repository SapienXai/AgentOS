"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { useSurfaceTheme } from "@/components/ui/surface-theme-provider";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { resolveEmployeeWorkReadiness } from "@/lib/openclaw/readiness";
import { modelsHref } from "@/lib/openclaw/domains/models-navigation";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import { useTaskDrafts, type TaskDraft } from "./task-drafts";

type TaskDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: MissionControlSnapshot;
  activeWorkspaceId: string | null;
  initialEmployee?: string;
  allowIsolation?: boolean;
  onSubmitted: (missionId: string) => Promise<void>;
};

export function NewMissionDialog(props: TaskDialogProps) {
  const key = JSON.stringify([props.activeWorkspaceId, props.initialEmployee ?? null]);
  return props.open ? <TaskForm key={key} {...props} draftKey={key} /> : null;
}

function TaskForm({ onOpenChange, snapshot, activeWorkspaceId, onSubmitted, initialEmployee, allowIsolation, draftKey }: TaskDialogProps & { draftKey: string }) {
  const { surfaceTheme } = useSurfaceTheme();
  const drafts = useTaskDrafts();
  const [draft, setDraft] = useState<TaskDraft>(() => drafts.get(draftKey) ?? {
    goal: "", expectedOutcome: "", acceptanceCriteria: "", agentId: initialEmployee ?? "", mode: "standard"
  });
  const { goal, expectedOutcome, acceptanceCriteria, agentId } = draft;
  const request = useRef(draft.request);
  const sending = useRef(false);
  function update(patch: Partial<TaskDraft>) {
    const next = { ...draft, request: request.current, ...patch };
    drafts.set(draftKey, next);
    setDraft(next);
  }
  const [submitting, setSubmitting] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eligibleAgents = snapshot.agents.filter((agent) => agent.status !== "offline" && (!activeWorkspaceId || agent.workspaceId === activeWorkspaceId));

  const assignee = agentId || (eligibleAgents.length === 1 ? eligibleAgents[0].id : "");
  const employee = eligibleAgents.find(agent => agent.id === assignee);
  const readiness = employee && resolveEmployeeWorkReadiness(snapshot, employee.modelId);
  const needsModel = readiness?.state === "needs-setup" && readiness.label === "Connect a model";
  const blocked = readiness?.state === "needs-setup" && (!needsModel || !employee?.modelId || employee.modelId === "unassigned");
  const mode = allowIsolation ? draft.mode : "standard";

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
    const intent = { mission, executionMode: mode, agentId: assignee, workspaceId, expectedOutcome: expectedOutcome.trim(), acceptanceCriteria: acceptanceCriteria.trim() };
    const signature = JSON.stringify(intent);
    if (request.current?.signature !== signature) {
      request.current = { signature, id: `task:${crypto.randomUUID()}` };
    }
    drafts.set(draftKey, { ...draft, request: request.current });
    const requestId = request.current.id;
    sending.current = true;
    setSubmitting(true);
    setError(null);
    try {
      let response: Response;
      let result: { dispatchId?: string; error?: string } = {};
      try {
        response = await fetch("/api/mission", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...intent, requestId })
        });
        result = await response.json();
        if (response.status >= 500) throw new Error("Unconfirmed task admission");
      } catch {
        // A lost reply does not mean the runtime rejected the task.
        setReconciling(true);
        response = await fetch("/api/mission?requestId=" + encodeURIComponent(requestId), { cache: "no-store" });
        if (!response.ok) throw new Error([result.error, "Task status is unconfirmed. Retry with the same draft to avoid duplicate work."].filter(Boolean).join(" "));
        result = await response.json();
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
      title="Assign task"
      description="Choose an employee and describe the result you need."
      footerInnerClassName="gap-2 sm:justify-end"
      footer={<>
        <Button className="h-11 flex-1 sm:flex-none" variant="secondary" disabled={submitting}
          onClick={() => { drafts.delete(draftKey); onOpenChange(false); }}>
          {goal || expectedOutcome || acceptanceCriteria ? "Discard draft" : "Cancel"}
        </Button>
        <Button className="h-11 flex-1 sm:flex-none" type="submit" form="workforce-assign-task"
          disabled={submitting || !employee || blocked || !goal.trim()}>
          {submitting ? <Loader2 className="mr-2 size-4 motion-safe:animate-spin" /> : <Plus className="mr-2 size-4" />}
          {submitting ? "Sending…" : "Start task"}
        </Button>
      </>}
    >
      <form id="workforce-assign-task" className="space-y-4 py-1" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <div>
          <Label htmlFor="mission-agent">Employee</Label>
          <select id="mission-agent" value={employee?.id ?? ""} onChange={event => update({ agentId: event.target.value })}
            disabled={submitting || !eligibleAgents.length || Boolean(initialEmployee && employee)} className="mt-2 h-11 w-full rounded-lg border border-border bg-background px-3 text-base sm:text-sm">
            <option value="">Choose an employee</option>
            {eligibleAgents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
          </select>
          {!eligibleAgents.length && <p role="status" className="mt-2 text-sm">No employees are available in this workspace.</p>}
          {readiness && readiness.state !== "ready" && <div className="mt-2 text-sm" role="status">
            {readiness.state === "needs-setup" ? <Link href={needsModel ? modelsHref("all", assignee) : "/settings#runtime"}
              className="inline-flex min-h-11 items-center text-primary underline">{readiness.label}</Link> : readiness.label}
            {!blocked && needsModel && <p>Employee access will be verified on start.</p>}
          </div>}
        </div>
        <div>
          <Label htmlFor="mission-goal">What should they do?</Label>
          <Textarea id="mission-goal" value={goal} onChange={event => update({ goal: event.target.value })} placeholder="Research our competitors and prepare a launch brief." className="mt-2 min-h-28 resize-y text-base sm:text-sm" disabled={submitting} />
        </div>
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
        <Link href="/missions?view=scheduled" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline">Set up recurring work</Link>
        {error && <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-[hsl(var(--status-danger-foreground))]">{error}</p>}
        <p className="text-xs text-muted-foreground" role="status">{reconciling ? "Checking whether OpenClaw received the task…" : submitting ? "Waiting for confirmation…" : "Closing keeps your draft in this tab."}</p>
      </form>
    </MissionControlDialogShell>
  );
}
