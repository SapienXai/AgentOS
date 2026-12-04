"use client";

import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";

import type { ManagerActionNodeData } from "@/components/mission-control/canvas-types";

export function WorkspaceManagerActionNode({ data }: NodeProps<Node<ManagerActionNodeData, "manager-action">>) {
  const Icon = data.action.icon;
  return (
    <div className="relative mx-auto w-full max-w-[244px]">
      <Handle id="target-left" type="target" position={Position.Left} className="!pointer-events-none !opacity-0" />
      <Handle id="target-right" type="target" position={Position.Right} className="!pointer-events-none !opacity-0" />
      <Handle id="target-bottom" type="target" position={Position.Bottom} className="!pointer-events-none !opacity-0" />
      <Handle id="target-top" type="target" position={Position.Top} className="!pointer-events-none !opacity-0" />
      <button
        type="button"
        className="nodrag nopan inline-flex min-h-16 w-full max-w-[244px] items-center justify-center gap-2.5 rounded-full border border-violet-500/50 bg-card px-4 text-center text-base font-semibold text-foreground shadow-sm transition-[transform,background-color,border-color] hover:border-violet-500 hover:bg-violet-500/10 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-violet-500 motion-safe:active:scale-[.98] motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-60"
        title={data.disabled ? "Waiting for OpenClaw to confirm the manager." : undefined}
        disabled={data.disabled}
        onClick={(event) => {
          event.stopPropagation();
          data.onRequest({ action: data.action, agentId: data.agentId, workspaceId: data.workspaceId });
        }}
      >
        <Icon aria-hidden="true" className="size-[18px] shrink-0 text-violet-600 dark:text-violet-300" />
        {data.action.title}
      </button>
    </div>
  );
}
