import type { CSSProperties } from "react";

// One perimeter treatment for the owner, collapsed task and conversation.
export function CardActivityTrace({ rgb }: { rgb?: string }) {
  return (
    <svg aria-hidden="true" data-activity-trace=""
      style={rgb ? { "--agent-theme-rgb": rgb } as CSSProperties : undefined}
      className="agent-node__composer-svg pointer-events-none absolute inset-[-3px] z-20 h-[calc(100%+6px)] w-[calc(100%+6px)] overflow-visible"
      viewBox="0 0 100 100" preserveAspectRatio="none">
      {["rail", "glow", "tail", "core"].map(layer => (
        <rect key={layer} x="1" y="1" width="98" height="98" rx="4.4" ry="4.4" pathLength={100}
          className={layer === "rail" ? "agent-node__composer-rail" :
            `agent-node__composer-trace agent-node__composer-trace--${layer}`} />
      ))}
    </svg>
  );
}
