"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Maximize, Minimize, PanelRightClose, PanelRightOpen } from "lucide-react";

import { Button } from "@/components/ui/button";

// Keep the actual drawer mounted. Changing reading width must never recreate
// its draft, file input, stream, selection or native history observer.
export function useChatView<T extends HTMLElement>(chatId: string | null, mobileQuery: string) {
  const ref = useRef<T>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [mobile, setMobile] = useState(false);
  if (focusedId && focusedId !== chatId) setFocusedId(null);
  const focused = Boolean(chatId && focusedId === chatId);
  const full = Boolean(chatId && (focused || mobile));

  useLayoutEffect(() => {
    if (!chatId) return;
    const media = window.matchMedia(mobileQuery);
    const sync = () => setMobile(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, [chatId, mobileQuery]);

  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel || !full) return;
    // Keep portal dialogs outside the shell available for approvals and setup.
    const hidden: HTMLElement[] = [];
    for (let node: HTMLElement | null = panel; node?.parentElement && !node.matches(".mission-shell"); node = node.parentElement) {
      if (node.parentElement === document.body) break;
      for (const sibling of node.parentElement.children) {
        if (sibling instanceof HTMLElement && sibling !== node && !sibling.inert) {
          sibling.inert = true;
          sibling.dataset.chatObscured = "true";
          hidden.push(sibling);
        }
      }
    }
    const viewport = window.visualViewport;
    const sync = () => {
      if (viewport && viewport.scale !== 1) return;
      panel.style.setProperty("--agent-chat-viewport-height", (viewport?.height ?? window.innerHeight) + "px");
      panel.style.setProperty("--agent-chat-viewport-offset-top", (viewport?.offsetTop ?? 0) + "px");
    };
    sync();
    viewport?.addEventListener("resize", sync);
    viewport?.addEventListener("scroll", sync);
    window.addEventListener("resize", sync);
    return () => {
      viewport?.removeEventListener("resize", sync);
      viewport?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      panel.style.removeProperty("--agent-chat-viewport-height");
      panel.style.removeProperty("--agent-chat-viewport-offset-top");
      for (const element of hidden) {
        element.inert = false;
        delete element.dataset.chatObscured;
      }
    };
  }, [full, chatId]);

  useLayoutEffect(() => {
    if (!focused || mobile) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
        document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      event.preventDefault();
      setFocusedId(null);
      button.current?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [focused, mobile]);

  return {
    ref, full, focused,
    control: !mobile && chatId ? (
      <ChatFocusButton buttonRef={button} focused={focused} toggle={() => setFocusedId(focused ? null : chatId)} />
    ) : null
  };
}

export function ChatFocusButton({ buttonRef, focused, toggle }: {
  buttonRef?: React.Ref<HTMLButtonElement>;
  focused: boolean;
  toggle: () => void;
}) {
  const label = focused ? "Exit focus" : "Focus chat";
  const Icon = focused ? Minimize : Maximize;
  return (
    <Button ref={buttonRef} type="button" size="icon" variant="ghost" title={label} aria-label={label}
      className="size-9 shrink-0 rounded-lg text-muted-foreground" onClick={toggle}>
      <Icon aria-hidden="true" className="size-4" />
    </Button>
  );
}

export function ChatWidthButton({ expanded, toggle }: { expanded: boolean; toggle: () => void }) {
  const label = expanded ? "Compact chat" : "Expand chat";
  const Icon = expanded ? PanelRightClose : PanelRightOpen;
  return (
    <Button type="button" size="icon" variant="ghost" title={label} aria-label={label}
      className="size-9 shrink-0 rounded-lg text-muted-foreground" onClick={toggle}>
      <Icon aria-hidden="true" className="size-4" />
    </Button>
  );
}
