"use client";

import { useEffect } from "react";

import { syncTauriDesktopPlatformMarker } from "@/lib/desktop/window-platform";

export function DesktopNativeTitlebar() {
  useEffect(syncTauriDesktopPlatformMarker, []);

  return (
    <div
      aria-hidden="true"
      data-tauri-drag-region="deep"
      className="agentos-native-drag-strip pointer-events-none fixed inset-x-0 top-0 z-20 hidden h-8 lg:block"
    />
  );
}
