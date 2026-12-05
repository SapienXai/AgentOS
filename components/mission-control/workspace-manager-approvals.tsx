"use client";

import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { AttentionItem } from "@/lib/openclaw/types";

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
          if (response.status === 401 || response.status === 403) return;
          if (response.ok) {
            const data = await response.json() as { items: AttentionItem[] };
            if (!controller.signal.aborted) setItems(data.items);
          }
        } catch {
          // The next poll reconciles a temporary Gateway or network interruption.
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

  async function decide(itemId: string, action: "approve" | "deny") {
    setPending(itemId);
    setFeedback(null);
    try {
      const response = await fetch("/api/human-control/action", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId, action })
      });
      const result = await response.json() as { error?: string; code?: string };
      if (!response.ok) {
        if (result.code === "attention-mutation-uncertain") setDecided((current) => [...current, itemId]);
        throw new Error(result.error || "OpenClaw could not confirm your decision.");
      }
      setDecided((current) => [...current, itemId]);
      setFeedback({ text: action === "approve" ? "Approved. OpenClaw is applying the change." : "Change denied." });
      void onRefresh?.().catch(() => {});
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : "OpenClaw could not confirm your decision.", error: true });
    } finally {
      setPending(null);
    }
  }

  const approvals = items.filter((item) => !decided.includes(item.id));
  if (approvals.length === 0 && !feedback) return null;
  return (
    <div className="space-y-2 border-t border-border/70 px-4 py-2 sm:px-6">
      {approvals.map((item) => (
        <section key={item.id} aria-label={item.title} className="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/[0.06] p-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="size-4 text-amber-600" aria-hidden="true" />{item.title}</h3>
          <p className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">{item.summary}</p>
          <div className="flex flex-wrap gap-2">
            {item.availableActions.flatMap(({ id, label }) => id === "approve" || id === "deny" ? [
              <Button key={id} type="button" size="sm" variant={id === "deny" ? "secondary" : "default"}
                className="min-h-11 sm:min-h-9" disabled={pending !== null} onClick={() => void decide(item.id, id)}>{label}</Button>
            ] : [])}
          </div>
        </section>
      ))}
      {feedback ? <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{feedback.text}</p> : null}
    </div>
  );
}
