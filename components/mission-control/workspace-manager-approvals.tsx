"use client";

import { useEffect, useState } from "react";
import { ClipboardCheck, MessageCircleQuestion, ShieldCheck } from "lucide-react";

import { QuestionAnswer } from "@/components/operations/human-control-inbox";
import { Button } from "@/components/ui/button";
import type { AttentionItem } from "@/lib/openclaw/types";

type Decision = "approve" | "deny" | "answer" | "accept" | "dismiss";

const confirmations: Record<Decision, string> = {
  approve: "Approved. OpenClaw is applying the change.",
  deny: "Change denied.",
  answer: "Answer delivered to OpenClaw.",
  accept: "Task approved in this conversation. Watch the chat for the result.",
  dismiss: "Task proposal dismissed."
};

export function WorkspaceManagerApprovals({ agentId, conversationId, active, onRefresh }: {
  agentId: string;
  conversationId?: string;
  active: boolean;
  onRefresh?: () => Promise<void>;
}) {
  const [items, setItems] = useState<AttentionItem[]>([]);
  const [decided, setDecided] = useState<string[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const query = conversationId ? `?conversation=${encodeURIComponent(conversationId)}` : "";
    let timer: number | undefined;
    const load = async () => {
      if (document.visibilityState !== "hidden") {
        try {
          const response = await fetch(`/api/agents/${encodeURIComponent(agentId)}/approvals${query}`, {
            cache: "no-store", signal: controller.signal
          });
          if (response.status === 401 || response.status === 403) {
            if (!controller.signal.aborted) setItems([]);
            return;
          }
          const data = response.ok ? await response.json() as { items: AttentionItem[] } : null;
          if (!controller.signal.aborted) {
            if (data) setItems(data.items);
            setUnavailable(!data);
          }
        } catch {
          if (!controller.signal.aborted) setUnavailable(true);
        }
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => void load(), active ? 2_000 : 8_000);
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [active, agentId, conversationId]);

  async function decide(itemId: string, action: Decision, answers: Record<string, string[]>) {
    setPending(itemId);
    setFeedback(null);
    try {
      const response = await fetch("/api/human-control/action", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId, action, chat: { agentId, conversationId },
          ...(action === "answer" ? { answers: { answers } } : {}) })
      });
      const result = await response.json() as { error?: string; code?: string };
      if (!response.ok) {
        if (result.code === "attention-mutation-uncertain") setDecided((current) => [...current, itemId]);
        throw new Error(result.error || "OpenClaw could not confirm your decision.");
      }
      setDecided((current) => [...current, itemId]);
      setFeedback({ text: confirmations[action] });
      void onRefresh?.().catch(() => {});
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "OpenClaw could not confirm your decision.", error: true });
    } finally {
      setPending(null);
    }
  }

  const decisions = items.filter((item) => !decided.includes(item.id));
  if (decisions.length === 0 && !feedback && !unavailable) return null;

  return (
    <div className="max-h-[40dvh] shrink-0 space-y-2 overflow-y-auto overscroll-contain border-t border-border/70 px-4 py-2 sm:px-6">
      {unavailable ? <p role="status" className="text-xs text-muted-foreground">Reconnecting to OpenClaw to verify pending decisions.</p> : null}
      {decisions.map((item) => (
        <DecisionCard key={item.id} item={item} disabled={pending !== null || unavailable} onDecide={decide} />
      ))}
      {feedback ? <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{feedback.text}</p> : null}
    </div>
  );
}

function DecisionCard({ item, disabled, onDecide }: {
  item: AttentionItem;
  disabled: boolean;
  onDecide: (id: string, action: Decision, answers: Record<string, string[]>) => Promise<void>;
}) {
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [reviewed, setReviewed] = useState(false);
  const Icon = item.proposal ? ClipboardCheck : item.question ? MessageCircleQuestion : ShieldCheck;
  const canAnswer = item.question?.every(({ questionId }) => answers[questionId]?.some((value) => value.trim()));

  return (
    <section aria-label={item.title} className="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/[0.06] p-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><Icon className="size-4 shrink-0 text-amber-600" aria-hidden="true" />{item.title}</h3>
      {item.question ? <QuestionAnswer item={item} answers={answers}
        onAnswerChange={(id, values) => setAnswers((current) => ({ ...current, [id]: values }))} /> : (
        <p className="whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">{item.summary}</p>
      )}
      {item.proposal ? <details onToggle={(event) => { if (event.currentTarget.open) setReviewed(true); }}>
        <summary className="flex min-h-11 cursor-pointer items-center text-xs font-medium text-foreground underline underline-offset-4">
          Review instructions
        </summary>
        <p className="max-h-40 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">{item.proposal.prompt}</p>
        {!item.availableActions.some(({ id }) => id === "accept") ?
          <p className="mt-2 text-xs text-muted-foreground">Ask the Manager for a shorter proposal without private information before approving.</p> : null}
      </details> : null}
      <div className="flex flex-wrap gap-2">
        {item.availableActions.flatMap(({ id, label }) =>
          id === "approve" || id === "deny" || id === "answer" || id === "accept" || id === "dismiss" ? [
            <Button key={id} type="button" size="sm" variant={id === "deny" || id === "dismiss" ? "secondary" : "default"}
              className="min-h-11 sm:min-h-9"
              disabled={disabled || (id === "answer" && !canAnswer) || (id === "accept" && !reviewed)}
              onClick={() => void onDecide(item.id, id, answers)}>{label}</Button>
          ] : [])}
      </div>
    </section>
  );
}
