"use client";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ArrowLeft, X } from "lucide-react";

import type { ChatNavigation } from "./agent-chat-header";
import { ChatFocusButton } from "@/components/mission-control/agent-chat-view";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AgentRecord } from "@/lib/agentos/contracts";
import { formatAgentDisplayName } from "@/lib/openclaw/presenters";
import { cn } from "@/lib/utils";

export function AgentChatDialog({
  open,
  onOpenChange,
  agent,
  statusLabel,
  children
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agent: AgentRecord | null;
  statusLabel?: string;
  children: (navigation: ChatNavigation) => ReactNode;
}) {
  const [viewportMetrics, setViewportMetrics] = useState<{ height: number | null; offsetTop: number }>({
    height: null,
    offsetTop: 0
  });
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focusButton = useRef<HTMLButtonElement>(null);
  const focused = Boolean(focusedId && focusedId === agent?.id);
  if (focusedId && (!open || !focused)) setFocusedId(null);
  const [dragOffset, setDragOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartYRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open || !agent) {
      return;
    }

    const visualViewport = window.visualViewport;
    const syncViewport = () => {
      const height = Math.round(visualViewport?.height ?? window.innerHeight);
      const offsetTop = Math.max(0, Math.round(visualViewport?.offsetTop ?? 0));

      setViewportMetrics((current) =>
        current.height === height && current.offsetTop === offsetTop ? current : { height, offsetTop }
      );
    };

    syncViewport();
    visualViewport?.addEventListener("resize", syncViewport);
    visualViewport?.addEventListener("scroll", syncViewport);
    window.addEventListener("resize", syncViewport);

    return () => {
      visualViewport?.removeEventListener("resize", syncViewport);
      visualViewport?.removeEventListener("scroll", syncViewport);
      window.removeEventListener("resize", syncViewport);
    };
  }, [agent, open]);

  const displayName = agent ? formatAgentDisplayName(agent) : "Agent";
  const dialogStyle = {
    "--agent-chat-viewport-height": viewportMetrics.height === null ? "100dvh" : `${viewportMetrics.height}px`,
    "--agent-chat-viewport-offset-top": `${viewportMetrics.offsetTop}px`,
    "--agent-chat-sheet-drag-y": `${dragOffset}px`
  } as CSSProperties;

  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" || !window.matchMedia("(max-width: 767px)").matches) {
      return;
    }

    dragStartYRef.current = event.clientY;
    setIsDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const startY = dragStartYRef.current;
    if (startY !== null) {
      setDragOffset(Math.max(0, event.clientY - startY));
    }
  };
  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const startY = dragStartYRef.current;
    const distance = startY === null ? 0 : Math.max(0, event.clientY - startY);
    dragStartYRef.current = null;
    setIsDragging(false);
    setDragOffset(0);

    if (distance > 112) {
      onOpenChange(false);
    }
  };
  const cancelDrag = () => {
    dragStartYRef.current = null;
    setIsDragging(false);
    setDragOffset(0);
  };

  return (
    <Dialog open={open && Boolean(agent)} onOpenChange={onOpenChange}>
      {agent ? (
        <DialogContent
          overlayClassName="agent-chat-overlay"
          showCloseButton={false}
          style={dialogStyle}
          data-chat-full={focused || undefined}
          onEscapeKeyDown={event => {
            if (!focused || event.isComposing || !window.matchMedia("(min-width: 768px)").matches) return;
            event.preventDefault();
            setFocusedId(null);
            focusButton.current?.focus({ preventScroll: true });
          }}
          className={cn(
            "agent-chat-sheet fixed left-1/2 top-auto bottom-0 z-50 flex h-[100dvh] max-h-[100dvh] w-full max-w-none -translate-x-1/2 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border border-border bg-background p-0 text-foreground shadow-[0_24px_72px_rgba(0,0,0,0.24)]",
            "md:top-1/2 md:bottom-auto md:h-[min(84dvh,820px)] md:max-h-[calc(100dvh-48px)] md:w-[min(92vw,860px)] md:-translate-y-1/2 md:rounded-[22px]",
            isDragging && "agent-chat-sheet--dragging"
          )}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>{displayName}</DialogTitle>
            <DialogDescription>{statusLabel || agent.currentAction?.trim() || agent.status}</DialogDescription>
          </DialogHeader>
          <div
            aria-hidden="true"
            className="agent-chat-sheet-handle mx-auto flex h-4 shrink-0 w-12 cursor-grab touch-none items-center justify-center md:hidden"
            onPointerDown={beginDrag}
            onPointerMove={moveDrag}
            onPointerUp={finishDrag}
            onPointerCancel={cancelDrag}
          >
            <span className="h-1 w-9 rounded-full bg-muted-foreground/25" />
          </div>
          <div className="min-h-0 flex-1">
            {children({
              back: (
                <DialogClose aria-label="Back to agent control center" className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-muted md:hidden">
                  <ArrowLeft className="size-5" aria-hidden />
                </DialogClose>
              ),
              controls: (
                <div className="hidden md:block">
                  <ChatFocusButton buttonRef={focusButton} focused={focused}
                    toggle={() => setFocusedId(focused ? null : agent.id)} />
                </div>
              ),
              close: (
                <DialogClose aria-label={`Close chat with ${displayName}`} className="hidden size-10 place-items-center rounded-full hover:bg-muted md:grid">
                  <X className="size-5" aria-hidden />
                </DialogClose>
              )
            })}
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
