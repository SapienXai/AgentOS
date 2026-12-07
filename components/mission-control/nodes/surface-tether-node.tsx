"use client";

import { Handle, Position, type Node as FlowNode, type NodeProps } from "@xyflow/react";
import { Check, Plus } from "lucide-react";

import { AccountIcon } from "@/components/mission-control/account-icon";
import type { SurfaceTetherNodeData } from "@/components/mission-control/canvas-types";
import { SurfaceIcon } from "@/components/mission-control/surface-icon";
import { cn } from "@/lib/utils";

type SurfaceTetherFlowNode = FlowNode<SurfaceTetherNodeData, "surface-module">;

export function SurfaceTetherNode({ data }: NodeProps<SurfaceTetherFlowNode>) {
  const isAdd = data.variant === "add";
  const hostConnected = data.connectionState === "host-connected";
  const stateLabel = data.statusLabel ?? (data.active ? "In use" : data.connectionState === "ready" ? "Ready" :
    data.connectionState === "host-connected" ? "Host connected" :
    data.connectionState === "attention" ? "Needs attention" : "Checking access");
  const iconClass = "size-full border-0 bg-transparent shadow-none";

  return (
    <div className={cn("relative w-[84px]", data.surfaceTheme === "light" ? "light" : "dark")}>
      <Handle
        type="target"
        id={isAdd ? "target-surface-action" : "target-surface"}
        position={data.compact ? Position.Top : Position.Left}
        isConnectable={false}
        style={data.compact ? { top: 5 } : { top: 29, left: 13 }}
        className="!pointer-events-none !opacity-0"
      />
      <button
        type="button"
        disabled={!data.onClick}
        aria-label={isAdd ? data.label : `${data.roleLabel}. ${stateLabel}`}
        onClick={(event) => {
          event.stopPropagation();
          data.onClick?.();
        }}
        className="nodrag nopan group flex min-h-16 w-full flex-col items-center gap-1 rounded-lg px-0.5 pb-1 text-center outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <span className={cn(
          "relative flex size-14 shrink-0 items-center justify-center rounded-full border bg-card text-card-foreground shadow-sm transition-colors group-hover:border-primary motion-reduce:transition-none",
          isAdd ? "border-dashed border-primary/55 text-primary" : "border-border",
          data.active && "border-primary/65"
        )}>
          {isAdd ? <Plus aria-hidden="true" className="size-6" /> : data.provider ?
            <SurfaceIcon provider={data.provider} className={iconClass} /> :
            <AccountIcon localOnly serviceId={data.accountServiceId} serviceName={data.accountServiceName}
              primaryDomain={data.accountPrimaryDomain} className={iconClass} />}
          {!isAdd && data.surfaceCount > 1 ? (
            <span aria-hidden="true" className="absolute -right-1 -top-1 min-w-5 rounded-full border border-border bg-card px-1 text-[10px] leading-4">
              {data.surfaceCount}
            </span>
          ) : null}
          {hostConnected && data.surfaceCount <= 1 ? (
            <span aria-hidden="true" className="absolute -bottom-0.5 -right-0.5 grid size-5 place-items-center rounded-full border-2 border-card bg-emerald-700 text-white">
              <Check className="size-3" />
            </span>
          ) : null}
        </span>
        <span className="max-w-full rounded bg-background/90 px-0.5 text-[12px] font-semibold leading-tight text-foreground">{data.label}</span>
        {isAdd ? null : (
          <span className="max-w-full truncate rounded bg-background/90 px-0.5 text-[10px] leading-none text-muted-foreground">
            {stateLabel}
          </span>
        )}
      </button>
    </div>
  );
}
