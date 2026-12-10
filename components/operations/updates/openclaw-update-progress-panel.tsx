"use client";

import Link from "next/link";
import { Activity, ArrowRight, Check, ChevronDown, CircleAlert, Clock3, RefreshCw, WifiOff } from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { OpenClawUpdateProgress } from "@/lib/openclaw/application/update-progress-service";
import type { NativeUpdateRunProjection } from "@/lib/openclaw/application/native-doctor-service";
import type { OpenClawUpdateAttempt } from "@/lib/openclaw/update-progress";
import { cn } from "@/lib/utils";

import styles from "./updates-card.module.css";

const stages = ["Prepare", "Install", "Restart", "Verify"];
const phases = {
  requested: { stage: 0, detail: "OpenClaw accepted the update request." },
  staging: { stage: 0, detail: "OpenClaw is staging the release." },
  validating: { stage: 0, detail: "OpenClaw is validating the staged release." },
  repairing: { stage: 1, detail: "OpenClaw is repairing the staged installation." },
  activating: { stage: 1, detail: "OpenClaw is activating the new version." },
  restarting: { stage: 2, detail: "OpenClaw is restarting the Gateway. A short disconnect is expected." },
  verifying: { stage: 3, detail: "Checking that the new version is running and connected." },
  finished: { stage: 3, detail: "Installation reported complete. Checking the version and Gateway connection." }
} satisfies Record<NativeUpdateRunProjection["phase"], { stage: number; detail: string }>;
const titles = ["Preparing update", "Installing update", "Restarting OpenClaw", "Verifying update"];
const preparation = {
  package: "Verifying the official package and its integrity.",
  preflight: "Running OpenClaw’s checks for this version.",
  backup: "Creating and verifying a backup. Large workspaces can take longer.",
  confirming: "Backup verified. Confirming the Gateway is ready to update.",
  handoff: "Sending the verified package to OpenClaw. Waiting for its installation status."
};
const particles = [
  [-110, -15, -120], [-91, 43, 135], [-82, -45, 155], [-60, 63, -110],
  [-38, -55, -170], [-22, 72, 180], [22, 67, 95], [37, -52, 160],
  [63, 58, -120], [78, -39, 100], [98, 34, 155], [112, -8, -95]
];

function formatDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

export function OpenClawUpdateProgressPanel({ progress, run, attempt, streamConnected, accessDenied, onCheck, checking, completion, onDone, children }: {
  progress: OpenClawUpdateProgress | null;
  run: NativeUpdateRunProjection | null;
  attempt: OpenClawUpdateAttempt | null;
  streamConnected: boolean;
  accessDenied: boolean;
  onCheck: () => void;
  checking: boolean;
  completion: { run: NativeUpdateRunProjection; celebrate: boolean } | null;
  onDone: () => void;
  children: ReactNode;
}) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (completion) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [completion]);

  const ownerActivity = progress?.ownerActivity;
  const activity = ownerActivity && attempt && ownerActivity.startedAtMs >= attempt.startedAtMs - 5000 &&
    ownerActivity.targetVersion.replace(/^v/, "") === attempt.targetVersion?.replace(/^v/, "")
    ? ownerActivity : null;
  const started = attempt?.startedAtMs ?? run?.createdAtMs;
  const lastChange = run?.updatedAtMs ?? activity?.updatedAtMs ?? started;
  const observedAt = progress ? Date.parse(progress.observedAt) : null;
  const observationIsOld = now !== null && observedAt !== null && now - observedAt > 20_000;
  const reconnecting = Boolean(progress && !progress.connected) || (!streamConnected && observationIsOld);
  const delayed = now !== null && lastChange !== undefined && now - lastChange > 30_000;
  const awaitingStatus = delayed && !activity && (!run || run.status === "succeeded");
  const lastPhase = run?.phase ?? attempt?.lastPhase;
  const phase = lastPhase ? phases[lastPhase] : null;
  const stage = phase?.stage ?? 0;
  const verificationPending = run?.status === "succeeded" && progress?.verification.status === "unknown";
  const title = accessDenied ? "Sign in to continue" : reconnecting ? "Reconnecting to OpenClaw"
    : awaitingStatus && verificationPending ? "Verification pending" : titles[stage];
  const detail = accessDenied ? "Sign in to resume tracking this update."
    : reconnecting ? `Last known stage: ${stages[stage]}. Tracking resumes automatically when the connection returns.`
      : awaitingStatus && verificationPending ? progress.verification.message
        : !run && lastPhase ? `Last known stage: ${stages[stage]}. Checking for new activity.`
          : phase?.detail ?? (activity ? preparation[activity.phase] : "Waiting for OpenClaw to report the first step.");
  const Icon = accessDenied ? CircleAlert : reconnecting ? WifiOff : Activity;
  const latestStep = run?.steps?.at(-1);

  if (completion) {
    const finishedAt = completion.run.finishedAtMs ?? completion.run.updatedAtMs;
    const version = completion.run.targetVersion?.replace(/^v/, "");
    return (
      <div className="relative text-center">
        <div className="relative mx-auto grid size-16 place-items-center sm:size-18">
          <span className={cn(styles.successSeal, "grid size-full place-items-center rounded-[22px]")} aria-hidden="true">
            <Check className="size-8" strokeWidth={2.5} />
          </span>
          {completion.celebrate && <div aria-hidden="true" className={styles.confetti} data-testid="update-confetti">
            {particles.map(([x, y, rotation]) => (
              <i key={x} style={{ "--x": `${x}px`, "--y": `${y}px`, "--turn": `${rotation}deg` } as CSSProperties} />
            ))}
          </div>}
        </div>
        <div role="status" className="mt-4" aria-atomic="true">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">Update complete</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            OpenClaw <span className="font-medium text-foreground">v{version}</span> is installed. Gateway reconnection was verified.
          </p>
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs font-medium text-muted-foreground">
          <span className="inline-flex items-center gap-1.5"><Check aria-hidden="true" className="size-4 text-[hsl(var(--status-success-foreground))]" /> 4 of 4 stages complete</span>
          {finishedAt > completion.run.createdAtMs && <span className="inline-flex items-center gap-1.5">
            <Clock3 aria-hidden="true" className="size-3.5" /> {formatDuration(finishedAt - completion.run.createdAtMs)}
          </span>}
        </div>
        <Button type="button" variant="secondary" onClick={onDone} className={cn(styles.action, "mt-6 min-h-11 min-w-24")}>
          Done <ArrowRight aria-hidden="true" className="size-4" />
        </Button>
      </div>
    );
  }

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-start gap-3.5 sm:gap-4" role="status" aria-atomic="true">
        <span className={cn(styles.emblem, "grid size-12 shrink-0 place-items-center rounded-2xl sm:size-14")}>
          <span key={title} className={styles.glyph}><Icon aria-hidden="true" className="size-6" /></span>
        </span>
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{detail}</p>
        </div>
      </div>
      {!accessDenied && (
        <div className="mt-5 sm:mt-6">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs font-medium text-muted-foreground">
            <span className="text-foreground">Step {stage + 1} of {stages.length}</span>
            {started !== undefined && <span className="inline-flex items-center gap-1.5 tabular-nums">
              <Clock3 aria-hidden="true" className="size-3.5" /> {formatDuration((now ?? started) - started)} elapsed
            </span>}
          </div>
          <div role="progressbar" aria-label="OpenClaw update progress"
            aria-valuemin={0} aria-valuemax={stages.length} aria-valuenow={stage}
            aria-valuetext={`${stage} of ${stages.length} stages complete. ${reconnecting ? "Reconnecting" : stages[stage]}.`}
            className={styles.progressTrack} style={{ "--update-completed": stage / stages.length } as CSSProperties}>
            <span className={styles.progressFill} />
            <span aria-hidden="true" className={styles.progressCurrent} data-paused={reconnecting || awaitingStatus}
              style={{ insetInlineStart: `${stage * 25}%` }} key={run?.phase ?? activity?.phase ?? "request"} />
          </div>
          <ol aria-label="Update stages" className="mt-2.5 grid grid-cols-4 gap-1 sm:gap-2">
            {stages.map((name, index) => (
              <li key={name} aria-current={index === stage ? "step" : undefined}
                className={cn("flex min-w-0 items-center gap-1 text-xs sm:text-sm", index === stage ? "font-semibold text-foreground" : "text-muted-foreground")}>
                {index < stage && <Check aria-hidden="true" className="size-3 shrink-0" />}
                {name}
              </li>
            ))}
          </ol>
          <div className="mt-4 border-t border-border/70 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <span aria-hidden="true" className={styles.connectionDot} data-live={streamConnected && progress?.connected === true} />
                {observedAt !== null && Number.isFinite(observedAt)
                  ? `Last check ${now !== null && now - observedAt >= 5000 ? `${formatDuration(now - observedAt)} ago` : "just now"}`
                  : "Waiting for the first status check"}
              </span>
              <Button type="button" variant="ghost" size="sm" aria-disabled={checking} onClick={() => { if (!checking) onCheck(); }}
                className="min-h-11 gap-1.5 px-2 text-xs">
                <RefreshCw aria-hidden="true" className={cn("size-3.5", checking && styles.spin)} /> {checking ? "Checking status…" : "Check status"}
              </Button>
            </div>
            {delayed && !reconnecting && (
              <p className="pb-1 text-xs leading-relaxed text-muted-foreground" role="status">
                {awaitingStatus ? "OpenClaw hasn’t confirmed the next step yet. AgentOS will keep checking."
                  : "This step is taking a little longer. AgentOS is still tracking it."}
              </p>
            )}
            {latestStep && <details className={styles.disclosure}>
              <summary className={cn(styles.summary, "flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-sm py-1 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring")}>
                <span className="inline-flex items-center gap-1.5"><ChevronDown aria-hidden="true" className={cn(styles.chevron, "size-4 shrink-0 text-muted-foreground")} /> Update activity</span>
                <span className="min-w-0 break-words pl-5.5 text-xs font-normal text-muted-foreground sm:ml-auto sm:pl-0">
                  {latestStep.step.replaceAll(/[-_:]/g, " ")}
                </span>
              </summary>
              <ul className="space-y-2 pb-2 text-xs text-muted-foreground">
                {run?.steps.map((step, index) => (
                  <li key={`${step.step}:${index}`} className="flex flex-wrap justify-between gap-x-3 gap-y-1 break-words">
                    <span>{step.step.replaceAll(/[-_:]/g, " ")}</span>
                    <span className="capitalize">{step.status.replaceAll(/[-_]/g, " ")}</span>
                  </li>
                ))}
              </ul>
            </details>}
          </div>
        </div>
      )}
      {accessDenied && (
        <Link href="/login?returnTo=%2Fupdates" className="mt-3 inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline">
          Sign in
        </Link>
      )}
      {children}
    </div>
  );
}
