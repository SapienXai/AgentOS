"use client";

import Link from "next/link";
import { Check, CircleAlert, LoaderCircle, WifiOff } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import styles from "./updates-card.module.css";

import type { OpenClawUpdateProgress } from "@/lib/openclaw/application/update-progress-service";
import type { NativeUpdateRunProjection } from "@/lib/openclaw/application/native-doctor-service";
import type { OpenClawUpdateAttempt } from "@/lib/openclaw/update-progress";
import { cn } from "@/lib/utils";

const stages = ["Prepare", "Install", "Restart", "Verify"];
const phases: Record<string, number> = { requested: 0, staging: 0, validating: 0, repairing: 1, activating: 1, restarting: 2, verifying: 3, finished: 3 };
const titles = ["Preparing update", "Installing update", "Restarting OpenClaw", "Verifying update"];
const descriptions = [
  "Checking the package and preparing a verified backup.",
  "OpenClaw is applying the update.",
  "The connection may briefly drop while OpenClaw restarts.",
  "Checking that the new version is running and connected."
];

export function OpenClawUpdateProgressPanel({ progress, run, attempt, streamConnected, accessDenied, onCheck, children }: {
  progress: OpenClawUpdateProgress | null;
  run: NativeUpdateRunProjection | null;
  attempt: OpenClawUpdateAttempt | null;
  streamConnected: boolean;
  accessDenied: boolean;
  onCheck: () => void;
  children: ReactNode;
}) {
  const [now, setNow] = useState(() => Date.now());
  const lastChange = run?.updatedAtMs ?? attempt?.startedAtMs;
  useEffect(() => {
    if (!lastChange) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, lastChange + 90_000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [lastChange]);
  const delayed = lastChange !== undefined && now >= lastChange + 90_000;
  const reconnecting = progress !== null && (!progress.connected || (!streamConnected && run !== null));
  const stage = phases[run?.phase ?? "requested"] ?? 0;
  const needsCheck = delayed && (!run || run.status === "succeeded");
  const title = accessDenied ? "Sign in to continue" : reconnecting ? "Reconnecting to OpenClaw"
    : needsCheck ? run?.status === "succeeded" ? "Verification pending" : "Checking update status"
    : titles[stage];
  const Icon = accessDenied || needsCheck ? CircleAlert : reconnecting ? WifiOff : LoaderCircle;

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-start gap-3.5 sm:gap-4" role="status" aria-atomic="true">
        <span className={cn(styles.emblem, "grid size-12 shrink-0 place-items-center rounded-2xl sm:size-14")}>
          <span key={title} className={styles.glyph}>
            <Icon aria-hidden="true" className={cn("size-6", Icon === LoaderCircle && styles.spin)} />
          </span>
        </span>
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            {accessDenied ? "Sign in to see the latest update status."
              : reconnecting ? "Progress will resume when the connection returns."
                : needsCheck ? "Check the current status of the update." : descriptions[stage]}
          </p>
        </div>
      </div>
      {children}
      {!accessDenied && (
        <ol aria-label="Update stages" className="mt-5 grid grid-cols-4 gap-2 sm:gap-3">
          {stages.map((name, index) => (
            <li key={name} aria-current={index === stage ? "step" : undefined}
              className={cn("min-w-0 text-xs sm:text-sm", index === stage ? "font-semibold text-foreground" : "text-muted-foreground")}>
              <div aria-hidden="true" className={styles.stageTrack} data-state={index < stage ? "complete" : index === stage ? "current" : undefined} />
              <span className="mt-2 flex items-center gap-1">
                {index < stage && <Check aria-hidden="true" className="size-3 shrink-0" />}
                {name}
              </span>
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
