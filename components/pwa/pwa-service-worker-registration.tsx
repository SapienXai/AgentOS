"use client";

import { useEffect } from "react";

export function PwaServiceWorkerRegistration() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) {
      return;
    }

    if (process.env.NODE_ENV !== "production") {
      const agentOsWorkerUrl = new URL("/sw.js", window.location.origin).href;
      const wasControlled = navigator.serviceWorker.controller?.scriptURL === agentOsWorkerUrl;
      void navigator.serviceWorker.getRegistration("/").then(async (registration) => {
        if (!registration || ![registration.active, registration.waiting, registration.installing]
          .some((worker) => worker?.scriptURL === agentOsWorkerUrl)) return;
        if (await registration.unregister() && wasControlled) window.location.reload();
      }).catch(() => {});
      return;
    }

    void navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((registration) => registration.update())
      .catch(() => {
        // Installation remains usable when service workers are unavailable or blocked.
      });
  }, []);

  return null;
}
