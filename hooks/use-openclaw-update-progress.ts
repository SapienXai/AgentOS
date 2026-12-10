"use client";

import { useEffect, useState } from "react";
import type { OpenClawUpdateProgress } from "@/lib/openclaw/application/update-progress-service";
import { mergeUpdateProgress } from "@/lib/openclaw/update-progress";

export function useOpenClawUpdateProgress() {
  const [progress, setProgress] = useState<OpenClawUpdateProgress | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [streamConnected, setStreamConnected] = useState(false);
  const [checking, setChecking] = useState(false);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  useEffect(() => {
    const stream = new EventSource("/api/openclaw/update-progress");
    stream.addEventListener("progress", (event) => {
      setChecking(false);
      try {
        const next = JSON.parse(event.data) as OpenClawUpdateProgress;
        if (!next.observedAt || typeof next.connected !== "boolean" || !next.verification) return;
        setProgress((previous) => mergeUpdateProgress(previous, next));
        setStreamConnected(true);
      } catch { setStreamConnected(false); }
    });
    const disconnected = () => { setStreamConnected(false); setChecking(false); };
    stream.addEventListener("forbidden", () => { stream.close(); setProgress(null); disconnected(); setAccessDenied(true); });
    stream.addEventListener("unavailable", disconnected);
    stream.onerror = disconnected;
    return () => stream.close();
  }, [connectionAttempt]);
  return { progress, streamConnected, accessDenied, checking, reconnect: () => {
    setChecking(true);
    setConnectionAttempt((attempt) => attempt + 1);
  } };
}
