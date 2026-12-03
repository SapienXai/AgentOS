"use client";

import Link from "next/link";
import { Check, CircleAlert, LoaderCircle, WifiOff } from "lucide-react";
import { useEffect, useState } from "react";

import type { OpenClawUpdateProgress } from "@/lib/openclaw/application/update-progress-service";
import type { NativeUpdateRunProjection } from "@/lib/openclaw/application/native-doctor-service";
import type { OpenClawUpdateAttempt } from "@/lib/openclaw/update-progress";
import { cn } from "@/lib/utils";

const stages = ["Prepare", "Install", "Restart", "Verify"];
const phases: Record<string, number> = { requested: 0, staging: 0, validating: 0, repairing: 1, activating: 1, restarting: 2, verifying: 3, finished: 3 };
const titles = ["Preparing update", "Installing update", "Restarting OpenClaw", "Verifying update"];

export function OpenClawUpdateProgressPanel({ progress, run, attempt, streamConnected, accessDenied, onCheck }: {
  progress: OpenClawUpdateProgress | null;
  run: NativeUpdateRunProjection | null;
  attempt: OpenClawUpdateAttempt | null;
  streamConnected: boolean;
  accessDenied: boolean;
  onCheck: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const lastChange = run?.updatedAtMs ?? attempt?.startedAtMs;
  useEffect(() => {
    if (!lastChange) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, lastChange + 90_000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [lastChange]);
  const delayed = lastChange !== undefined && now >= lastChange + 90_000;
  const reconnecting = progress !== null && (!streamConnected || !progress.connected);
  const stage = phases[run?.phase ?? "requested"] ?? 0;
  const needsCheck = delayed && (!run || run.status === "succeeded");
  const title = accessDenied ? "Sign in to continue" : reconnecting ? "Reconnecting to OpenClaw"
    : needsCheck ? run?.status === "succeeded" ? "Verification pending" : "Checking update status"
    : titles[stage];
  const Icon = accessDenied || needsCheck ? CircleAlert : reconnecting ? WifiOff : LoaderCircle;

  return (
    <div className="min-w-0">
      <div className="flex items-center gap-3" role="status" aria-atomic="true">
        <Icon aria-hidden="true" className={cn("size-5 shrink-0 text-[hsl(var(--agentos-operational-accent))]", Icon === LoaderCircle && "animate-spin motion-reduce:animate-none")} />
        <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h2>
      </div>
      {!accessDenied && (
        <ol aria-label="Update stages" className="mt-5 grid grid-cols-4 gap-2">
          {stages.map((name, index) => (
            <li key={name} aria-current={index === stage ? "step" : undefined}
              className={cn("min-w-0 border-t-2 pt-2 text-xs sm:text-sm",
                index <= stage ? "border-[hsl(var(--agentos-operational-accent))]" : "border-border",
                index === stage ? "font-semibold text-foreground" : "text-muted-foreground")}>
              {index < stage && <Check aria-hidden="true" className="mr-1 inline size-3 align-text-bottom" />}
              {name}
            </li>
          ))}
        </ol>
      )}
      {needsCheck && !accessDenied && (
        <button type="button" onClick={onCheck}
          className="mt-3 inline-flex min-h-11 items-center rounded-sm text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
          Check status
        </button>
      )}
      {accessDenied && (
        <Link href="/login?returnTo=%2Fupdates" className="mt-3 inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline">
          Sign in
        </Link>
      )}
    </div>
  );
}
