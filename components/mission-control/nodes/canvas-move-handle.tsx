"use client";

import { useReactFlow } from "@xyflow/react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, GripVertical } from "lucide-react";
import { useState } from "react";

import type { CanvasEdge, CanvasNode } from "@/components/mission-control/canvas-types";
import { cn } from "@/lib/utils";

const directions = [
  { key: "ArrowLeft", label: "left", x: -1, y: 0, icon: ArrowLeft },
  { key: "ArrowUp", label: "up", x: 0, y: -1, icon: ArrowUp },
  { key: "ArrowDown", label: "down", x: 0, y: 1, icon: ArrowDown },
  { key: "ArrowRight", label: "right", x: 1, y: 0, icon: ArrowRight }
] as const;

export function CanvasMoveHandle({ nodeId, label, className }: { nodeId: string; label: string; className?: string }) {
  const { updateNode } = useReactFlow<CanvasNode, CanvasEdge>();
  const [open, setOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  function move(direction: (typeof directions)[number]) {
    updateNode(nodeId, ({ position }) => ({
      position: { x: position.x + direction.x * 24, y: position.y + direction.y * 24 }
    }));
    setAnnouncement(`${label} moved ${direction.label}.`);
  }

  return (
    <div
      className={cn("relative shrink-0", open && "z-40")}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
          event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
        }
      }}
    >
      <button
        type="button"
        className={cn("canvas-node-grip nopan inline-grid size-10 shrink-0 cursor-grab touch-none select-none place-items-center rounded-lg text-muted-foreground [-webkit-user-select:none] hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-violet-500 active:cursor-grabbing", className)}
        aria-label={`Move ${label}. Use arrow keys to move.`}
        aria-expanded={open}
        title="Drag to move, or click for directions"
        onClick={(event) => { event.stopPropagation(); setOpen(!open); }}
        onKeyDown={(event) => {
          const direction = directions.find(({ key }) => key === event.key);
          if (!direction) return;
          event.preventDefault();
          event.stopPropagation();
          move(direction);
        }}
      >
        <GripVertical aria-hidden="true" className="size-4" />
      </button>
      {open ? <div aria-label="Move directions" role="group" className="nodrag nopan absolute right-0 top-full flex rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg">
        {directions.map((direction) => <button key={direction.key} type="button" aria-label={`Move ${direction.label}`}
          className="grid size-9 place-items-center rounded-md hover:bg-muted focus-visible:outline-2 focus-visible:outline-violet-500"
          onClick={(event) => { event.stopPropagation(); move(direction); }}>
          <direction.icon aria-hidden="true" className="size-4" />
        </button>)}
      </div> : null}
      <span className="sr-only" role="status">{announcement}</span>
    </div>
  );
}
