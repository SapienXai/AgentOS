import { useRef, useState } from "react";
import { ChevronDown, CornerDownRight, ListEnd, LoaderCircle, X } from "lucide-react";

import type { NativeChatQueue } from "@/lib/openclaw/domains/agent-chat-queue";
import { Button } from "@/components/ui/button";
import { observeAgentChatStop } from "@/components/mission-control/agent-chat-runner";

type PendingInput = NativeChatQueue["items"][number];
type Action = "steer" | "retry-steer" | "remove" | "dismiss";

function steerDelay(reason?: string) {
  switch (reason) {
    case "busy": return "Agent is busy. Still queued.";
    case "no_active_run":
    case "target_ended": return "The previous turn ended. Still queued.";
    case "incompatible": return "This run cannot accept steering. Still queued.";
    default: return "Steering unavailable. Still queued.";
  }
}

function describeInput(item: PendingInput) {
  if (item.state === "cancelled") return "Cancelled";
  if (item.state === "interrupted") return "Interrupted";

  if (item.steerNow?.status === "available") {
    const tools = item.steerNow.tools.join(", ");
    return tools ? `Steer now interrupts ${tools}.` : "Steer now interrupts the running tools.";
  }
  if (item.stuck) return "Waiting for a stalled run.";
  if (item.steerOutcome) return steerDelay(item.steerOutcome.reason);
  if (item.steerNow?.status === "blocked") return "Queued · Running tools cannot be interrupted.";
  return "Waiting for the current reply.";
}

export function AgentChatQueue({ queue, compact, endpoint, sessionId, chatKey, conversationId, refresh, focusComposer }: {
  queue: NativeChatQueue;
  compact?: boolean;
  endpoint: string;
  sessionId: string | null;
  chatKey: string;
  conversationId?: string;
  refresh: () => void;
  focusComposer: () => void;
}) {
  // Bridge stale reads until the next native history reflects the acknowledgement.
  const details = useRef<HTMLDivElement>(null);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const items = queue.items.filter(item => item.state === "queued" || !dismissed.includes(item.id));
  const total = queue.total - (queue.items.length - items.length);
  const [expanded, setExpanded] = useState(() =>
    !compact && (typeof window === "undefined" || !window.matchMedia("(max-height: 640px)").matches)
  );
  const [pending, setPending] = useState<{ id: string; action: Action }>();
  const [notice, setNotice] = useState("");
  const update = async (item: PendingInput, action: Action) => {
    if (pending || !sessionId || (!item.runId && action !== "dismiss")) return;
    setPending({ id: item.id, action });
    setNotice("");
    const request = async () => {
      const target = action === "dismiss" ? { inputId: item.id } : { runId: item.runId };
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ action, conversationId, sessionId, ...target })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw new Error(result?.error || "Queue update unconfirmed. Check the queue again.");
      return result;
    };
    try {
      if (action === "remove" && item.runId) {
        const removed = await observeAgentChatStop(chatKey, item.runId, async () => {
          const result = await request();
          if (typeof result.aborted !== "boolean") throw new Error("Removal unconfirmed. Check the queue again.");
          return result.aborted;
        });
        setNotice(removed ? "Removed from queue." : "This message is no longer waiting.");
      } else {
        const result = await request();
        if (action === "dismiss") {
          if (!Array.isArray(result.dismissedIds) || !result.dismissedIds.includes(item.id)) {
            setNotice("Dismissal unconfirmed.");
            return;
          }
          setDismissed(ids => [...ids, item.id].slice(-100));
          setNotice("Input dismissed.");
          if (total === 1 && details.current && (document.activeElement === document.body || details.current.contains(document.activeElement))) focusComposer();
        } else {
          switch (result.status) {
            case "accepted": setNotice("Steering accepted."); break;
            case "queued": setNotice(steerDelay(result.reason)); break;
            case "interrupted": setNotice("OpenClaw interrupted the running tools."); break;
            case "blocked": setNotice("The running tools cannot be interrupted."); break;
            case "settled": setNotice("This input is no longer pending."); break;
            case "idle": setNotice("No tools to interrupt."); break;
            default: setNotice("Steering unconfirmed. Check the queue again.");
          }
        }
      }
    } catch (error) {
      setNotice(error instanceof Error && error.name === "Error" ? error.message : "Queue update unconfirmed. Check the queue again.");
    } finally {
      setPending(undefined);
      refresh();
    }
  };

  const control = (item: PendingInput, action: Action, label: string) => {
    const busy = pending?.id === item.id && pending.action === action;
    return (
      <Button type="button" size="sm" variant={action === "remove" ? "ghost" : "secondary"}
        className="min-h-10 min-w-10 px-2 text-xs" disabled={!sessionId || Boolean(pending)}
        aria-label={label} title={label} aria-busy={busy} onClick={() => void update(item, action)}>
        {busy ? <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" /> :
          action === "remove" ? <X aria-hidden="true" className="size-4" /> : label}
      </Button>
    );
  };
  if (total <= 0) return null;
  const single = total === 1 && items.length === 1 ? items[0] : undefined;
  const simple = single?.state === "queued" && single.queued && single.runId && !single.steerNow && !single.steerOutcome && !single.stuck;
  return (
    <div ref={details} className="chat-queue">
      {single && simple ? (
        <div className="flex min-w-0 items-center gap-2 pl-3 text-[13px]">
          <ListEnd aria-hidden className="size-4 shrink-0" />
          <span className="sr-only">Pending inputs (1)</span>
          <span className="shrink-0 font-medium text-muted-foreground">1 queued</span>
          <span className="flex-1 truncate border-l border-border pl-2" title={single.text}>{single.text || "Pending message"}</span>
          {control(single, "remove", "Remove from queue")}
        </div>
      ) : (
        <details open={expanded} onToggle={event => setExpanded(event.currentTarget.open)} className="px-3 text-sm">
          <summary className="min-h-10 cursor-pointer py-2.5 font-medium">
            Pending inputs ({total})
            {queue.queuedCount !== undefined && <span className="ml-2 text-xs text-muted-foreground">{queue.queuedCount} queued</span>}
          </summary>
          <ul className="max-h-[min(22dvh,11rem)] divide-y divide-border overflow-y-auto overscroll-contain">
            {items.map(item => (
              <li key={item.id} className="flex flex-wrap items-center gap-x-2 py-1">
                <div className="min-w-24 flex-1 [overflow-wrap:anywhere]">
                  <p className="line-clamp-2" title={item.text}>{item.text || "Pending message"}</p>
                  <p className="text-xs text-muted-foreground">{describeInput(item)}</p>
                </div>
                <div className="ml-auto flex flex-wrap items-center gap-1">
                  {item.state !== "queued" ? control(item, "dismiss", "Dismiss") : item.runId && (
                    <>
                      {item.steerNow?.status === "available" ? control(item, "steer", "Steer now") :
                        item.queued && item.steerOutcome && control(item, "retry-steer", "Retry steering")}
                      {item.queued && control(item, "remove", "Remove from queue")}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {total > items.length && <p className="pb-2 text-xs text-muted-foreground">Showing {items.length} of {total} inputs.</p>}
        </details>
      )}
      <p role="status" className="text-xs text-muted-foreground empty:hidden px-3 py-2">
        {sessionId ? notice : "Waiting for OpenClaw to confirm this session."}
      </p>
    </div>
  );
}

export function ChatDeliveryChoice({ id, steering, onChange }: {
  id: string;
  steering: boolean;
  onChange: (steer: boolean) => void;
}) {
  return (
    <div className="relative flex min-h-10 shrink-0 items-center gap-1 rounded-lg border border-border px-2 text-xs font-medium">
      {steering ? <CornerDownRight aria-hidden className="size-4" /> : <ListEnd aria-hidden className="size-4" />}
      {steering ? "Steer" : "Queue"}<ChevronDown aria-hidden className="size-3" />
      <select aria-label="Send next message as" aria-describedby={id + "-hint"} value={steering ? "steer" : "followup"}
        className="absolute inset-0 size-full cursor-pointer overflow-hidden opacity-0 appearance-none" onChange={event => onChange(event.target.value === "steer")}>
        <option value="followup">Queue · Ask after this reply</option>
        <option value="steer">Steer · Guide this reply</option>
      </select>
      <span id={id + "-hint"} className="sr-only">
        {steering ? "Guide the current reply. If busy, OpenClaw may queue it." : "Send as a separate question after this reply."}
      </span>
    </div>
  );
}
