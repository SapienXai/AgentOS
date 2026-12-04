"use client";

import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";

import { CanvasMoveHandle } from "./canvas-move-handle";
import type { ManagerActionNodeData } from "@/components/mission-control/canvas-types";

export function WorkspaceManagerActionNode({ id, data }: NodeProps<Node<ManagerActionNodeData, "manager-action">>) {
  const Icon = data.topic.icon;
  return (
    <div className="relative mx-auto flex w-full max-w-[256px] items-center rounded-2xl border border-violet-500/45 bg-card pr-1 shadow-sm">
      <Handle id="target-left" type="target" position={Position.Left} className="!pointer-events-none !opacity-0" />
      <Handle id="target-right" type="target" position={Position.Right} className="!pointer-events-none !opacity-0" />
      <Handle id="target-bottom" type="target" position={Position.Bottom} className="!pointer-events-none !opacity-0" />
      <Handle id="target-top" type="target" position={Position.Top} className="!pointer-events-none !opacity-0" />
      <button
        type="button"
        className="nodrag nopan flex min-h-16 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-foreground transition-colors hover:bg-violet-500/10 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-violet-500 disabled:cursor-not-allowed disabled:opacity-60"
        title={data.disabled ? "Waiting for OpenClaw to confirm the manager." : undefined}
        disabled={data.disabled}
        onClick={(event) => {
          event.stopPropagation();
          data.onRequest({ topic: data.topic, agentId: data.agentId, workspaceId: data.workspaceId });
        }}
      >
        <Icon aria-hidden="true" className="size-[18px] shrink-0 text-violet-600 dark:text-violet-300" />
        <span className="min-w-0">
          <span className="block text-sm font-semibold leading-tight">{data.topic.title}</span>
          <span className="mt-0.5 block text-xs leading-tight text-muted-foreground">{data.topic.description}</span>
        </span>
      </button>
      <CanvasMoveHandle nodeId={id} label={data.topic.title} />
    </div>
  );
}
