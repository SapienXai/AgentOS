"use client";

import { useReactFlow, type XYPosition } from "@xyflow/react";
import { useCallback, useEffect, useId, useRef, useState, type PointerEvent, type RefObject } from "react";

import type { CanvasEdge, CanvasNode } from "@/components/mission-control/canvas-types";

const holdMs = 200;
const movementTolerance = 7;
const keyboardMoves: Record<string, XYPosition> = {
  ArrowLeft: { x: -24, y: 0 },
  ArrowRight: { x: 24, y: 0 },
  ArrowUp: { x: 0, y: -24 },
  ArrowDown: { x: 0, y: 24 }
};

type CardPress = {
  pointerId: number;
  touch: boolean;
  surface: HTMLElement;
  startScreen: XYPosition;
  startPointer: XYPosition;
  startPosition: XYPosition;
  position: XYPosition;
  timer: ReturnType<typeof setTimeout>;
  active: boolean;
};

function isCardControl(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest(
    "input, textarea, select, [contenteditable=true], [role=slider], [role=menuitem]"
  ));
}

export function useCanvasCardDrag(nodeId: string, label: string, root: RefObject<HTMLElement | null>) {
  const flow = useReactFlow<CanvasNode, CanvasEdge>();
  const press = useRef<CardPress | null>(null);
  const suppressClick = useRef(false);
  const frame = useRef<number | null>(null);
  const instructionsId = useId();
  const [announcement, setAnnouncement] = useState("");

  const finish = useCallback((pointerId: number, cancelled = false) => {
    const current = press.current;
    if (!current || current.pointerId !== pointerId) return;
    press.current = null;
    clearTimeout(current.timer);
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    if (!current.active) return;
    flow.updateNode(nodeId, {
      position: cancelled ? current.startPosition : current.position,
      dragging: false
    });
    if (!current.touch && current.surface.hasPointerCapture(pointerId)) current.surface.releasePointerCapture(pointerId);
  }, [flow, nodeId]);

  const movePress = useCallback((pointerId: number, screen: XYPosition) => {
    const current = press.current;
    if (!current || current.pointerId !== pointerId) return;
    if (!current.active) {
      if (Math.hypot(screen.x - current.startScreen.x, screen.y - current.startScreen.y) > movementTolerance) {
        suppressClick.current = true;
        finish(pointerId);
      }
      return;
    }
    const point = flow.screenToFlowPosition(screen, { snapToGrid: false });
    current.position = {
      x: current.startPosition.x + point.x - current.startPointer.x,
      y: current.startPosition.y + point.y - current.startPointer.y
    };
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      flow.updateNode(nodeId, { position: current.position });
    });
  }, [finish, flow, nodeId]);

  useEffect(() => {
    const surface = root.current;
    if (!surface) return;

    // Leave ordinary swipes to the conversation scroller. Take over touch movement only after a hold.
    function moveTouch(event: TouchEvent) {
      const current = press.current;
      if (!current?.touch) return;
      if (event.touches.length !== 1 || (current.active && !event.cancelable)) {
        finish(current.pointerId, true);
        return;
      }
      if (current.active) event.preventDefault();
      const finger = event.touches[0];
      movePress(current.pointerId, { x: finger.clientX, y: finger.clientY });
    }

    function endTouch(event: TouchEvent) {
      const current = press.current;
      if (!current?.touch || event.touches.length) return;
      const finger = event.changedTouches[0];
      if (current.active && finger) movePress(current.pointerId, { x: finger.clientX, y: finger.clientY });
      finish(current.pointerId);
    }

    function cancelTouch() {
      if (press.current?.touch) finish(press.current.pointerId, true);
    }

    surface.addEventListener("touchmove", moveTouch, { passive: false });
    surface.addEventListener("touchend", endTouch);
    surface.addEventListener("touchcancel", cancelTouch);
    return () => {
      surface.removeEventListener("touchmove", moveTouch);
      surface.removeEventListener("touchend", endTouch);
      surface.removeEventListener("touchcancel", cancelTouch);
      if (press.current) clearTimeout(press.current.timer);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      press.current = null;
      frame.current = null;
    };
  }, [finish, movePress, root]);

  const bindings = {
    onPointerDownCapture(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick.current = false;
      if (press.current || isCardControl(event.target)) return;
      const node = flow.getNode(nodeId);
      if (!node) return;
      const surface = event.currentTarget;
      const pointerId = event.pointerId;
      const touch = event.pointerType === "touch";
      const startScreen = { x: event.clientX, y: event.clientY };
      const timer = setTimeout(() => {
        const current = press.current;
        if (current?.pointerId !== pointerId || !surface.isConnected) return;
        if (!touch) surface.setPointerCapture(pointerId);
        current.active = true;
        suppressClick.current = true;
        flow.updateNode(nodeId, { dragging: true });
      }, holdMs);

      press.current = {
        pointerId, touch, surface, startScreen, timer, active: false,
        startPointer: flow.screenToFlowPosition(startScreen, { snapToGrid: false }),
        startPosition: node.position,
        position: node.position
      };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (event.pointerType !== "touch") movePress(event.pointerId, { x: event.clientX, y: event.clientY });
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      if (event.pointerType === "touch") return;
      if (press.current?.active) movePress(event.pointerId, { x: event.clientX, y: event.clientY });
      finish(event.pointerId);
    },
    onPointerCancel(event: PointerEvent<HTMLElement>) {
      if (event.pointerType !== "touch") finish(event.pointerId, true);
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      if (event.pointerType !== "touch" && !press.current?.active) finish(event.pointerId);
    },
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      if (event.target === event.currentTarget) finish(event.pointerId);
    },
    onClickCapture(event: React.MouseEvent<HTMLElement>) {
      if (!suppressClick.current || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
      suppressClick.current = false;
    },
    onContextMenuCapture(event: React.MouseEvent<HTMLElement>) {
      if (press.current) event.preventDefault();
    },
    onDragStartCapture(event: React.DragEvent<HTMLElement>) {
      if (press.current) event.preventDefault();
    },
    onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
      if (press.current && event.key === "Escape") {
        event.stopPropagation();
        finish(press.current.pointerId, true);
        return;
      }
      const direction = keyboardMoves[event.key];
      if (!direction || (event.target !== event.currentTarget &&
        !(event.target instanceof Element && event.target.matches("[data-canvas-card-action]")))) return;
      event.preventDefault();
      event.stopPropagation();
      flow.updateNode(nodeId, ({ position }) => ({
        position: { x: position.x + direction.x, y: position.y + direction.y }
      }));
      setAnnouncement(`${label} moved.`);
    }
  };

  return { bindings, instructionsId, announcement };
}
