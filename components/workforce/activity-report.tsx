"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { CalendarClock } from "lucide-react";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { Button } from "@/components/ui/button";
import { activityReport } from "@/lib/agentos/workforce/report";
import type { WorkforceMissionProjection } from "@/lib/agentos/workforce/types";
import { taskAction } from "./task-action";

export function ActivityReport({ missions, asOf, theme, onClose, stale }: {
  missions: WorkforceMissionProjection[];
  asOf: string;
  theme: "light" | "dark";
  onClose: () => void;
  stale: boolean;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const [days, setDays] = useState<1 | 7>(1);
  const groups = activityReport(missions, asOf, days);
  return (
    <MissionControlDialogShell open surfaceTheme={theme} variant="quiet" title="Work report"
      description={"Visible tasks as of " + new Date(asOf).toLocaleString()}
      contentClassName="sm:max-w-xl sm:h-auto sm:max-h-[85dvh]"
      onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
      onCloseAutoFocus={event => {
        if (opener.current?.isConnected) {
          event.preventDefault();
          opener.current.focus({ preventScroll: true });
        }
      }}
      onOpenChange={open => { if (!open) onClose(); }}
      footer={<Button asChild variant="secondary" className="min-h-11 w-full gap-2">
        <Link href="/missions?view=scheduled"><CalendarClock className="size-4" />Manage scheduled reports</Link>
      </Button>}>
      {stale && <p role="status" className="mb-3 text-sm">Showing the last confirmed report.</p>}
      <div className="flex gap-1 rounded-lg bg-muted p-1" role="group" aria-label="Reporting period">
        {([1, 7] as const).map(value => <Button key={value} type="button" aria-pressed={days === value}
          onClick={() => setDays(value)} variant="ghost"
          className="min-h-11 flex-1 aria-pressed:bg-background aria-pressed:shadow-sm">
          {value === 1 ? "Last 24 hours" : "Last 7 days"}
        </Button>)}
      </div>
      {groups.map(group => <section className="mt-5" key={group.title}>
        <h3 className="text-sm font-semibold">{group.title} <span className="ml-1 font-normal text-muted-foreground">{group.items.length}</span></h3>
        <ul className="mt-1 divide-y divide-border">{group.items.map(item =>
          <li key={item.id}><Link href={taskAction(item).href} prefetch={false}
            className="block min-h-11 rounded-md py-2 text-sm hover:text-primary">
            <span className="line-clamp-2 [overflow-wrap:anywhere]">{item.title}</span>
            <span className="block truncate text-xs text-muted-foreground">{item.primaryAgentName} · {item.stateLabel}</span>
          </Link></li>)}</ul>
      </section>)}
    </MissionControlDialogShell>
  );
}
