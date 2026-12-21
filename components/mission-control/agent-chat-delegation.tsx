import { ChevronUp, GitBranch } from "lucide-react";

import type { ChatDelegation } from "@/lib/openclaw/domains/agent-chat-delegation";
import { cn } from "@/lib/utils";

const order = ["running", "queued", "failed", "timed out", "interrupted", "paused", "unknown", "cancelled", "completed"];

function tone(state: string) {
  if (state === "running") return "text-primary";
  if (["failed", "timed out", "interrupted"].includes(state)) return "text-destructive";
  return "text-muted-foreground";
}

export function AgentChatDelegation({ work, refresh }: { work: ChatDelegation; refresh: () => void }) {
  const rows = [...work.items].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  const counts = new Map<string, number>();
  for (const { state } of rows) counts.set(state, (counts.get(state) ?? 0) + 1);
  const incomplete = work.partial || counts.has("unknown");

  return (
    <section aria-label="Delegated work" className="mb-2 rounded-xl border border-border bg-card px-3 text-sm">
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg py-2 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <GitBranch aria-hidden="true" className={cn("size-4 shrink-0", work.active ? "text-primary" : "text-muted-foreground")} />
          <span className="min-w-0 flex-1 font-medium">
            Delegated work
            <span role="status" aria-atomic="true" className="flex flex-wrap gap-x-2 text-xs leading-5">
              {work.active && !counts.has("running") && !counts.has("queued") && <span className="text-primary">Still active</span>}
              {[...counts].map(([state, count]) => <span key={state} className={tone(state)}>{count} {state}</span>)}
              {incomplete && <span className="text-muted-foreground">Some details unavailable</span>}
            </span>
          </span>
          <ChevronUp aria-hidden="true" className="size-4 shrink-0 rotate-180 text-muted-foreground group-open:rotate-0" />
        </summary>
        {rows.length > 0 && (
          <ul className="divide-y divide-border border-t border-border">
            {rows.map(item => (
              <li key={item.id} className="flex items-baseline justify-between gap-2 py-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {item.label}
                  {item.agent && item.label !== item.agent && <span className="block text-xs text-muted-foreground">{item.agent}</span>}
                </span>
                <span className={cn("shrink-0 text-xs font-medium capitalize", tone(item.state))}>{item.state}</span>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="min-h-10 text-xs font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring" onClick={refresh}>
          Check again
        </button>
      </details>
    </section>
  );
}
