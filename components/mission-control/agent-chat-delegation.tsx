import { Activity, Check, ChevronDown, CircleAlert, Dot } from "lucide-react";

import { EmployeeAvatar } from "@/components/workforce/employee-avatar";
import type { ChatDelegation } from "@/lib/openclaw/domains/agent-chat-delegation";
import { cn } from "@/lib/utils";

const order = ["running", "queued", "failed", "timed out", "interrupted", "paused", "unknown", "cancelled", "completed"];

function tone(state: string) {
  if (state === "running") return "text-primary";
  if (state === "completed") return "text-emerald-700 dark:text-emerald-400";
  if (["failed", "timed out", "interrupted"].includes(state)) return "text-destructive";
  if (["paused", "unknown"].includes(state)) return "text-amber-700 dark:text-amber-300";
  return "text-muted-foreground";
}

export function AgentChatDelegation({ work, activity, refresh }: {
  work?: ChatDelegation;
  activity: string[];
  refresh: () => void;
}) {
  const rows = [...(work?.items ?? [])].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  const counts = new Map<string, number>();
  for (const { state } of rows) counts.set(state, (counts.get(state) ?? 0) + 1);
  const agents = new Set(rows.map(row => row.agent).filter(Boolean)).size;
  const steps = rows.length + activity.length;
  const incomplete = work?.partial || counts.has("unknown");

  return (
    <section aria-label={work ? "Delegated work" : "Recent activity"} className="text-sm">
      <details className="group" open={activity.length > 0}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <Activity aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 font-medium">
            <span>{steps ? `${steps} ${steps === 1 ? "step" : "steps"}` : "Recent activity"}</span>
            {agents > 0 && <span className="text-muted-foreground">· {agents} {agents === 1 ? "agent" : "agents"}</span>}
            <span role="status" aria-atomic="true" className="flex flex-wrap gap-x-2 text-xs leading-5">
              {work?.active && !counts.has("running") && !counts.has("queued") && <span className="text-primary">Still active</span>}
              {[...counts].map(([state, count]) => <span key={state} className={tone(state)}>{count} {state}</span>)}
              {incomplete && <span className="text-muted-foreground">Some details unavailable</span>}
            </span>
          </span>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
        </summary>
        <ol className="ml-2 border-l border-border pl-4">
          {activity.map((line, index) => (
            <li key={index} className="relative py-2 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
              <Dot aria-hidden className="absolute -left-[25px] top-2 size-4 rounded-full bg-background" />{line}
            </li>
          ))}
          {rows.map(item => {
            const failed = ["failed", "timed out", "interrupted"].includes(item.state);
            const Icon = item.state === "completed" ? Check : failed ? CircleAlert : Dot;
            const row = (
              <>
                <Icon aria-hidden className={cn("absolute -left-[25px] size-4 rounded-full bg-background", tone(item.state))} />
                {item.agent && <EmployeeAvatar name={item.agent} className="size-6 rounded-full" />}
                <span className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">
                  {item.label}
                  {item.agent && item.label !== item.agent && <span className="block text-xs font-normal text-muted-foreground">{item.agent}</span>}
                </span>
                <span className={cn("shrink-0 text-xs font-semibold capitalize", tone(item.state))}>{item.state}</span>
              </>
            );
            return (
              <li key={item.id}>
                {failed ? (
                  <details className="group/item" aria-label={`${item.label} · ${item.state}`}>
                    <summary className="relative flex min-h-11 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
                      {row}
                      <ChevronDown aria-hidden className="size-3.5 shrink-0 group-open/item:rotate-180" />
                    </summary>
                    <p className="rounded-lg bg-muted p-3 text-[13px]">
                      No failure details in this session update. Check the delegated run before retrying.
                    </p>
                  </details>
                ) : <div className="relative flex min-h-10 items-center gap-2">{row}</div>}
              </li>
            );
          })}
        </ol>
        {work && <button type="button" className="min-h-10 text-xs font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring" onClick={refresh}>
          Check again
        </button>}
      </details>
    </section>
  );
}
