"use client";

import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { CalendarClock, ChevronRight } from "lucide-react";
import { useRef } from "react";

import type { AutomationNodeData } from "@/components/mission-control/canvas-types";
import { useCanvasCardDrag } from "@/components/mission-control/nodes/use-canvas-card-drag";
import { formatAutomationTime } from "@/lib/agentos/operations/automation-cards";
import { cn } from "@/lib/utils";

const labels = {
  active: "Scheduled", scheduled: "Scheduled", running: "Running", failed: "Needs attention",
  paused: "Paused", completed: "Completed", unknown: "Status unavailable"
} as const;

export function AutomationNode({ id, data, dragging }: NodeProps<Node<AutomationNodeData, "automation">>) {
  const { automation, onOpen, targetSide } = data;
  const root = useRef<HTMLDivElement>(null);
  const { bindings, instructionsId, announcement } = useCanvasCardDrag(id, automation.name, root);
  const running = automation.status === "running";
  const next = formatAutomationTime(automation.nextRunAt);

  return <div ref={root} {...bindings} data-canvas-dragging={dragging}
    className="nopan relative touch-none select-none rounded-2xl border border-violet-500/40 bg-card text-card-foreground shadow-md data-[canvas-dragging=true]:[&_*]:cursor-grabbing">
    <Handle id={`target-${targetSide}`} type="target"
      position={{ right: Position.Right, left: Position.Left, top: Position.Top }[targetSide]}
      className="!pointer-events-none !opacity-0" />
    <span id={instructionsId} className="sr-only">Hold and drag, or use the arrow keys to move this card.</span>
    <span role="status" className="sr-only">{announcement}</span>
    <button type="button" data-canvas-card-action aria-label={`Open automation ${automation.name}`}
      aria-describedby={instructionsId} onClick={(event) => { event.stopPropagation(); event.currentTarget.focus({ preventScroll: true }); onOpen(automation); }}
      className="nodrag nopan flex min-h-[70px] w-full items-center gap-2.5 rounded-[inherit] px-3 py-2 text-left hover:bg-violet-500/10 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring motion-safe:transition-colors">
      <span className="relative grid size-9 shrink-0 place-items-center rounded-xl bg-violet-500/12 text-violet-700 dark:text-violet-300">
        <CalendarClock className="size-[18px]" aria-hidden="true" />
        {running ? <span className="absolute right-0 top-0 size-2 rounded-full bg-emerald-500 motion-safe:animate-pulse" /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{automation.name}</span>
        <span className={cn("block truncate text-xs text-muted-foreground", running && "text-emerald-700 dark:text-emerald-300")}>
          {labels[automation.status]}{automation.count > 1 ? ` · ${automation.count} times` : next ? ` · ${next}` : ""}
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  </div>;
}
