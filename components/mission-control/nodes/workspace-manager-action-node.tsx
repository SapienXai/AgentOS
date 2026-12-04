"use client";

import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";

import { useRef } from "react";

import { useCanvasCardDrag } from "./use-canvas-card-drag";
import type { ManagerActionNodeData } from "@/components/mission-control/canvas-types";

export function WorkspaceManagerActionNode({ id, data, dragging }: NodeProps<Node<ManagerActionNodeData, "manager-action">>) {
  const Icon = data.topic.icon;
  const root = useRef<HTMLDivElement>(null);
  const { bindings, instructionsId, announcement } = useCanvasCardDrag(id, data.topic.title, root);
  return (
    <div ref={root} {...bindings}
      data-canvas-dragging={dragging}
      className="nopan relative mx-auto flex w-full max-w-[244px] touch-none select-none items-center rounded-2xl border border-violet-500/45 bg-card shadow-sm data-[canvas-dragging=true]:[&_*]:cursor-grabbing">
      <span className="sr-only" id={instructionsId}>Hold and drag, or use the arrow keys to move this card.</span>
      <span className="sr-only" role="status">{announcement}</span>
      <Handle id="target-right" type="target" position={Position.Right} className="!pointer-events-none !opacity-0" />
      <button
        type="button"
        data-canvas-card-action
        aria-describedby={instructionsId}
        className="nodrag nopan flex min-h-[68px] min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-foreground transition-colors hover:bg-violet-500/10 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-violet-500 aria-disabled:opacity-60"
        title={data.disabled ? "Waiting for OpenClaw to confirm the manager." : undefined}
        aria-disabled={data.disabled}
        onClick={(event) => {
          event.stopPropagation();
          if (data.disabled) return;
          data.onRequest({ topic: data.topic, agentId: data.agentId, workspaceId: data.workspaceId });
        }}
      >
        <Icon aria-hidden="true" className="size-[18px] shrink-0 text-violet-600 dark:text-violet-300" />
        <span className="min-w-0">
          <span className="block text-sm font-semibold leading-tight">{data.topic.title}</span>
          <span className="mt-0.5 block text-xs leading-tight text-muted-foreground">{data.topic.description}</span>
        </span>
      </button>
    </div>
  );
}
