"use client";

import { X } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, type ReactNode } from "react";

export function MobileNavigationDrawer({ open, onOpenChange, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia("(min-width: 1024px)");
    function closeOnDesktop() { if (desktop.matches) onOpenChange(false); }
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [open, onOpenChange]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={() => { opener.current = document.activeElement as HTMLElement | null; }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            const target = opener.current;
            if (target?.isConnected && target !== document.body) target.focus({ preventScroll: true });
            else document.querySelector<HTMLElement>('[aria-label="Open navigation"], .workforce-mobile-navigation button')?.focus({ preventScroll: true });
          }}
          onClickCapture={event => {
            if (event.target instanceof Element && event.target.closest("a[href]")) onOpenChange(false);
          }}
          className="fixed inset-y-0 left-0 z-50 w-[min(88vw,320px)] overflow-hidden bg-card text-card-foreground shadow-2xl outline-none motion-safe:animate-in motion-safe:slide-in-from-left motion-safe:duration-200 [&_button]:min-h-11"
        >
          <Dialog.Title className="sr-only">Navigation</Dialog.Title>
          <Dialog.Close aria-label="Close navigation" className="absolute right-3 top-3 z-10 grid size-11 place-items-center rounded-xl bg-card text-foreground hover:bg-muted">
            <X className="size-5" aria-hidden />
          </Dialog.Close>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
