"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, CircleAlert, Download, LoaderCircle, RefreshCw } from "lucide-react";

import { AgentOsUpdateCard } from "./agentos-update-card";
import { OpenClawUpdateProgressPanel } from "./openclaw-update-progress-panel";
import { Button } from "@/components/ui/button";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import type { AgentOsSurfaceTheme } from "@/components/ui/design-system";
import { useOpenClawUpdateProgress } from "@/hooks/use-openclaw-update-progress";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import type { NativeDoctorConfirmation, NativeDoctorSnapshot } from "@/lib/openclaw/application/native-doctor-service";
import { formatNativeChannel, type NormalOpenClawUpdatePolicy, type OpenClawProductUpdateState } from "@/lib/openclaw/update-presentation";
import { isUpdateTargetRunning, matchesUpdateAttempt, parseUpdateAttempt, type OpenClawUpdateAttempt } from "@/lib/openclaw/update-progress";
import { cn } from "@/lib/utils";

type NativeDoctorResponse = {
  snapshot: NativeDoctorSnapshot;
  confirmation?: NativeDoctorConfirmation;
  policy?: NormalOpenClawUpdatePolicy;
  permissions?: { canManageUpdates?: boolean };
  error?: string;
};

type MutationResponse = {
  result?: {
    result?: { runId?: string };
    outcome?: "succeeded" | "accepted" | "deferred" | "skipped" | "failed" | "unknown";
    message?: string;
    verification?: { status?: "not-required" | "verified" | "unknown" };
  };
  error?: string;
};

const attemptKey = "agentos:openclaw-update-attempt:v1";

export function UpdatesPageContent({ snapshot, refresh, surfaceTheme }: {
  surfaceTheme: AgentOsSurfaceTheme;
  snapshot: MissionControlSnapshot;
  refresh: () => Promise<void>;
}) {
  const [version, setVersion] = useState("");
  const [versions, setVersions] = useState<string[] | null>(null);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [includeBeta, setIncludeBeta] = useState(false);
  const [versionError, setVersionError] = useState(false);
  const [status, setStatus] = useState<NativeDoctorResponse | null>(null);
  const [checking, setChecking] = useState(true);
  const [statusError, setStatusError] = useState(false);
  const [message, setMessage] = useState<{ title: string; detail: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [appOptions, setAppOptions] = useState(false);
  const [attemptRestored, setAttemptRestored] = useState(false);
  const [attempt, setAttempt] = useState<OpenClawUpdateAttempt | null>(null);
  const requestInFlight = useRef(false);
  const latestRead = useRef(0);
  const latestVersionRead = useRef(0);
  const settledRun = useRef<string | null>(null);
  const updateButton = useRef<HTMLButtonElement>(null);
  const options = useRef<HTMLDetailsElement>(null);
  const appUpdateDetails = useRef<HTMLDetailsElement>(null);
  const tracking = useOpenClawUpdateProgress();

  const persistAttempt = useCallback((next: OpenClawUpdateAttempt | null) => {
    setAttempt(next);
    try {
      if (next) localStorage.setItem(attemptKey, JSON.stringify(next));
      else localStorage.removeItem(attemptKey);
    } catch { /* Native update history remains available. */ }
  }, []);

  useEffect(() => {
    try { setAttempt(parseUpdateAttempt(localStorage.getItem(attemptKey))); } catch { /* Storage is optional. */ }
    setAttemptRestored(true);
  }, []);

  const readStatus = useCallback(async (probe = false, selected = "") => {
    const read = ++latestRead.current;
    if (probe) setChecking(true);
    try {
      const query = new URLSearchParams();
      if (probe) query.set("probe", "1");
      if (selected) query.set("target", selected);
      const response = await fetch(`/api/openclaw/native-doctor?${query}`, { cache: "no-store" });
      const payload = await response.json() as NativeDoctorResponse;
      if (!response.ok || !payload.snapshot) throw new Error("Status unavailable");
      if (read === latestRead.current) {
        setStatus(payload);
        setStatusError(false);
      }
    } catch {
      if (read === latestRead.current) setStatusError(true);
    } finally {
      if (read === latestRead.current) setChecking(false);
    }
  }, []);

  useEffect(() => { void readStatus(); }, [readStatus]);

  const native = status?.snapshot;
  const policy = status?.policy;
  const confirmation = status?.confirmation;
  const product = policy?.productUpdate ?? snapshot.diagnostics.updateProductState;
  const state = product?.state ?? policy?.state ?? "unknown";
  const progress = tracking.progress;
  const observedRun = progress?.run ?? native?.update.activeRun ?? native?.update.lastRun ?? null;
  const activeRun = observedRun?.status === "running" ? observedRun : null;
  const matchingRun = attempt && matchesUpdateAttempt(observedRun, attempt) ? observedRun : null;
  const failedRun = observedRun && ["failed", "rolled-back", "skipped"].includes(observedRun.status) ? observedRun : null;
  const verified = progress?.connected === true && progress.verification.status === "verified" && observedRun?.status === "succeeded";
  const currentVersion = normalizeVersion(progress?.currentVersion || product?.currentVersion || native?.update.currentVersion || snapshot.diagnostics.version);
  const targetVersion = normalizeVersion(product?.availableVersion || policy?.nativeAvailableVersion || native?.update.latestVersion);
  const alreadyInstalled = verified && targetVersion !== null && targetVersion === currentVersion;
  const channel = formatNativeChannel(policy?.effectiveChannel || native?.update.effectiveChannel || snapshot.diagnostics.updateChannel);
  const resolvedAttempt = attempt && progress && !submitting && isUpdateTargetRunning(progress, attempt);
  const waitingForResult = Boolean(attempt && !resolvedAttempt && !(matchingRun && (failedRun || verified)));
  const nativeBusy = state === "running" && !progress?.run;
  const updateFinished = matchingRun ? verified || !!failedRun : !attempt && verified;
  const busy = (submitting && !updateFinished) || !!activeRun || waitingForResult || nativeBusy;
  const canUpdate = attemptRestored && !busy && !checking && !statusError && !alreadyInstalled &&
    status?.permissions?.canManageUpdates === true && policy?.canRunNormalUpdate === true &&
    Boolean(confirmation?.connectionId && confirmation.effectiveChannel && confirmation.availableVersion);
  const retrying = !!failedRun && normalizeVersion(failedRun.targetVersion) === targetVersion;

  useEffect(() => {
    if (confirming || busy) return;
    const onFocus = () => { if (document.visibilityState === "visible") void readStatus(false, version); };
    const timer = window.setInterval(onFocus, 60_000);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [readStatus, confirming, busy, version]);

  useEffect(() => {
    if (!attemptRestored || !progress) return;
    if (attempt) {
      if ((matchingRun && (failedRun || verified)) || (!submitting && isUpdateTargetRunning(progress, attempt))) {
        settledRun.current = matchingRun?.runId ?? null;
        persistAttempt(null);
        void readStatus();
        void refresh();
      }
    } else if (activeRun && activeRun.runId !== settledRun.current) {
      persistAttempt({
        runId: activeRun.runId, startedAtMs: activeRun.createdAtMs,
        beforeVersion: activeRun.beforeVersion, targetVersion: activeRun.targetVersion, previousRunIds: []
      });
    }
  }, [activeRun, attempt, attemptRestored, failedRun, matchingRun, persistAttempt, progress, readStatus, refresh, submitting, verified]);

  const refreshStatus = () => {
    setMessage(null);
    void readStatus(true, version);
  };

  const loadVersions = async (beta: boolean) => {
    const read = ++latestVersionRead.current;
    setLoadingVersions(true);
    setVersionError(false);
    try {
      const response = await fetch(`/api/openclaw/updates?official=1&beta=${beta ? "1" : "0"}`);
      const body = await response.json() as { versions?: string[] };
      if (!response.ok || !Array.isArray(body.versions)) throw new Error("Versions unavailable");
      if (read === latestVersionRead.current) setVersions(body.versions);
    } catch {
      if (read === latestVersionRead.current) setVersionError(true);
    } finally {
      if (read === latestVersionRead.current) setLoadingVersions(false);
    }
  };

  const openDiagnostics = async () => {
    try {
      const response = await fetch("/api/openclaw/dashboard", { method: "POST" });
      if (!response.ok) throw new Error("OpenClaw unavailable");
    } catch {
      setMessage({ title: "OpenClaw couldn’t open", detail: "Open the native dashboard from Settings." });
    }
  };

  const runUpdate = async (unverifiedAcknowledged = false) => {
    if (requestInFlight.current || !canUpdate || !confirmation) return;
    requestInFlight.current = true;
    settledRun.current = null;
    setConfirming(false);
    setMessage(null);
    setSubmitting(true);
    const next: OpenClawUpdateAttempt = {
      startedAtMs: Date.now(),
      targetVersion: confirmation.availableVersion,
      beforeVersion: confirmation.currentVersion,
      previousRunIds: [native?.update.activeRun?.runId, native?.update.lastRun?.runId, observedRun?.runId]
        .filter((runId): runId is string => Boolean(runId))
    };
    persistAttempt(next);
    try {
      const response = await fetch("/api/openclaw/native-doctor", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        signal: AbortSignal.timeout(17 * 60_000),
        body: JSON.stringify({ action: "update.run", confirmation, unverifiedAcknowledged, note: "AgentOS Updates" })
      });
      const { result, error } = await response.json().catch(() => ({})) as MutationResponse;
      if (settledRun.current) return;
      if (result?.outcome === "failed" || result?.outcome === "skipped" || (!result && response.status >= 400 && response.status < 500)) {
        persistAttempt(null);
        setMessage({
          title: result?.outcome === "skipped" ? "Update skipped" : "Update needs attention",
          detail: result?.message || error || "Check the update status and try again."
        });
        void readStatus();
      } else if (result?.result?.runId) {
        persistAttempt({ ...next, runId: result.result.runId });
      }
    } catch {
      // The Gateway may already be restarting. The native ledger will settle the attempt.
    } finally {
      requestInFlight.current = false;
      setSubmitting(false);
    }
  };

  const requestUpdate = () => {
    if (retrying || policy?.requiresInformedConfirmation) setConfirming(true);
    else void runUpdate();
  };

  const holdUpdate = async () => {
    if (requestInFlight.current || !confirmation) return;
    requestInFlight.current = true;
    setSubmitting(true);
    try {
      const response = await fetch("/api/openclaw/native-doctor", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ action: "update.hold", confirmation })
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as MutationResponse | null;
        setMessage({ title: "Couldn’t pause update", detail: payload?.error || "Check the update status and try again." });
      }
    } catch {
      setMessage({ title: "Couldn’t confirm pause", detail: "Check the update status." });
    } finally {
      requestInFlight.current = false;
      setSubmitting(false);
      void readStatus();
    }
  };

  const available = !alreadyInstalled && (state === "available-certified" || state === "available-uncertified");
  const upToDate = !statusError && (state === "up-to-date" || alreadyInstalled);
  const waiting = !attemptRestored || (checking && !status && !busy);
  const settledFailure = failedRun && (matchingRun || retrying || !targetVersion);
  const title = waiting ? "Checking for updates" : message?.title ?? (
    statusError ? "Status unavailable" : settledFailure ? updateFailureTitle(failedRun.status)
      : upToDate ? "You’re up to date" : available ? "Update available" : statusTitle(state)
  );
  const review = policy?.ownerReview;
  const note = waiting || statusError ? null : message?.detail ?? (settledFailure ? failedRun.reason : undefined) ??
    (showUpdateReason(state) ? product?.reason : null);
  const ownerNote = (available || state === "blocked") && status?.permissions?.canManageUpdates === false
    ? "An instance owner can review and manage updates." : null;
  const releaseUrl = review?.releaseUrl ?? (targetVersion && /^\d{4}\.\d+\.\d+(?:-beta(?:\.\d+)?)?$/.test(targetVersion)
    ? `https://github.com/openclaw/openclaw/releases/tag/v${targetVersion}`
    : null);
  const Icon = waiting ? LoaderCircle : available && !settledFailure && !message ? Download : upToDate && !settledFailure && !message ? Check : CircleAlert;
  const displayProgress = busy;
  const trackRun = activeRun ?? matchingRun;
  const showTarget = targetVersion && targetVersion !== currentVersion && !upToDate;
  const before = normalizeVersion(trackRun?.beforeVersion ?? attempt?.beforeVersion);
  const target = normalizeVersion(trackRun?.targetVersion ?? attempt?.targetVersion);
  const showTransition = displayProgress && before && target && before !== target;
  const needsAppUpdate = state === "available-agentos-required";
  const failureDetail = message?.detail ?? (settledFailure ? failedRun.reason : null);
  const detailsRun = trackRun ?? observedRun;
  const showHold = status?.permissions?.canManageUpdates === true && policy?.canHoldUpdate && Boolean(confirmation?.connectionId);
  const canShowUpdate = available && canUpdate;

  return (
    <div className="mx-auto w-full max-w-[42rem] py-5 sm:py-10 lg:py-16">
      <section aria-labelledby="openclaw-updates-heading" className="overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4 sm:px-7">
          <h1 id="openclaw-updates-heading" className="font-display text-base font-semibold tracking-tight sm:text-lg">OpenClaw</h1>
          {channel !== "Unknown" && <span className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground">{channel}</span>}
        </header>

        <div className="px-5 py-6 sm:px-7 sm:py-7">
          {displayProgress ? (
            <OpenClawUpdateProgressPanel
              progress={progress}
              run={trackRun}
              attempt={attempt}
              streamConnected={tracking.streamConnected}
              accessDenied={tracking.accessDenied}
              onCheck={refreshStatus}
            />
          ) : (
            <div className="flex flex-wrap items-start justify-between gap-x-7 gap-y-4">
              <div className="flex min-w-0 flex-1 basis-full items-start gap-3 sm:basis-56" role="status" aria-atomic="true">
                <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl",
                  Icon === Check ? "bg-[hsl(var(--status-success)/0.12)] text-[hsl(var(--status-success-foreground))]"
                    : "bg-[hsl(var(--agentos-operational-accent)/0.09)] text-[hsl(var(--agentos-operational-accent))]")}>
                  <Icon aria-hidden="true" className={cn("size-5", waiting && "animate-spin motion-reduce:animate-none")} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h2>
                  {note && <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted-foreground">{note}</p>}
                  {ownerNote && <p className="mt-1.5 text-sm text-muted-foreground">{ownerNote}</p>}
                </div>
              </div>
              {!waiting && (canShowUpdate ? (
                <Button ref={updateButton} type="button" className="min-h-11 w-full gap-2 sm:w-auto" onClick={requestUpdate}>
                  <Download aria-hidden="true" className="size-4" /> {retrying ? "Retry update" : policy?.requiresInformedConfirmation ? "Review & Update" : "Update now"}
                </Button>
              ) : needsAppUpdate ? (
                <Button type="button" variant="secondary" className="min-h-11 w-full sm:w-auto"
                  onClick={() => {
                    setAppOptions(true);
                    if (options.current) options.current.open = true;
                    if (appUpdateDetails.current) appUpdateDetails.current.open = true;
                    appUpdateDetails.current?.scrollIntoView({ block: "nearest" });
                  }}>
                  AgentOS updates
                </Button>
              ) : (
                <Button type="button" variant="secondary" disabled={checking} className="min-h-11 w-full gap-2 sm:w-auto" onClick={refreshStatus}>
                  <RefreshCw aria-hidden="true" className={cn("size-4", checking && "animate-spin motion-reduce:animate-none")} /> {checking ? "Checking…" : "Check for updates"}
                </Button>
              ))}
            </div>
          )}

          {(currentVersion || showTarget || showTransition) && (
            <p className="mt-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground sm:text-sm">
              {showTransition ? (
                <><span className="font-mono">v{before}</span><ArrowRight aria-hidden="true" className="size-3.5" /><span className="font-mono text-foreground">v{target}</span></>
              ) : showTarget ? (
                <><span className="font-mono">{currentVersion ? `v${currentVersion}` : "Unknown"}</span><ArrowRight aria-hidden="true" className="size-3.5" /><span className="font-mono text-foreground">v{targetVersion}</span></>
              ) : currentVersion ? <span className="font-mono">v{currentVersion}</span> : null}
            </p>
          )}
          {showTarget && !displayProgress && <p className="mt-2 text-xs text-muted-foreground">
            {version ? "Selected official release" : "Release offered by the current channel"}
          </p>}
          {!displayProgress && <div className="mt-3 flex flex-wrap items-center gap-x-5">
            {releaseUrl && <a href={releaseUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline">Release notes</a>}
            {canShowUpdate && <Button variant="ghost" type="button" className="min-h-11 px-0 text-muted-foreground" disabled={checking} onClick={refreshStatus}>Check for updates</Button>}
          </div>}
        </div>

        <details ref={options} className="group border-t border-border">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-5 text-sm text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-ring [&::-webkit-details-marker]:hidden sm:px-7">
            {failureDetail ? "Details and recovery" : "More options"}
            <ChevronDown aria-hidden="true" className="size-4 group-open:rotate-180" />
          </summary>
          <div className="space-y-3 px-5 pb-5 sm:px-7">
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Saved channel</dt><dd>{channel}</dd></div>
              <div><dt className="text-muted-foreground">AgentOS certified release</dt><dd>{policy?.recommendedVersion ? `v${policy.recommendedVersion}` : "Unavailable"}</dd></div>
            </dl>
            {status?.permissions?.canManageUpdates && !displayProgress && (
              <div className="space-y-2">
                {!versions && <Button variant="secondary" size="sm" type="button" disabled={loadingVersions} onClick={() => void loadVersions(false)}>
                  {loadingVersions ? "Loading releases…" : "Browse official versions"}
                </Button>}
                {versions && <>
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input type="checkbox" className="size-4 accent-primary" checked={includeBeta} onChange={(event) => {
                      const enabled = event.currentTarget.checked;
                      setIncludeBeta(enabled);
                      if (!enabled && version.includes("-beta")) { setVersion(""); void readStatus(); }
                      void loadVersions(enabled);
                    }} /> Include beta releases
                  </label>
                  <label className="block text-sm">Release to review
                    <select className="mt-1 block min-h-11 w-full rounded-md border border-input bg-background px-3 text-foreground" value={version} disabled={checking || loadingVersions} onChange={(event) => {
                      const target = event.currentTarget.value;
                      setVersion(target);
                      void readStatus(true, target);
                    }}>
                      <option value="">Current channel</option>
                      {versions.map((item) => <option key={item} value={item}>v{item}</option>)}
                    </select>
                  </label>
                </>}
                {versionError && <p role="status" className="text-sm text-muted-foreground">Official versions are temporarily unavailable.</p>}
              </div>
            )}
            {review?.assessedAt && <p className="text-sm text-muted-foreground">
              {review.comparison === "registry-packages"
                ? `Registry package comparison · ${review.added} new, ${review.fixed} fixed, ${review.remaining} remaining. Installed dependency graph unverified.`
                : "No verified advisory comparison is available for the installed release."}
            </p>}
            <a href="https://docs.openclaw.ai/install/updating/rollback-and-recovery" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-sm text-primary hover:underline">OpenClaw recovery guide</a>
            {detailsRun?.steps.length ? (
              <details className="text-sm text-muted-foreground">
                <summary className="min-h-8 cursor-pointer py-1">Update log</summary>
                <ul className="mt-1 space-y-1 break-words text-xs">
                  {detailsRun.steps.map((step, index) => (
                    <li key={`${step.step}:${index}`}>
                      {step.step.replaceAll(/[-_:]/g, " ")} · {step.status.replaceAll("_", " ")}
                      {step.status === "failed" && step.detail ? <p className="mt-1">{step.detail}</p> : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {showHold && !displayProgress && <Button type="button" variant="secondary" size="sm" onClick={() => void holdUpdate()}>Pause automatic update</Button>}
            {failureDetail && <Button type="button" variant="secondary" size="sm" onClick={() => void openDiagnostics()}>Open OpenClaw</Button>}
            <details ref={appUpdateDetails} id="agentos-update" className="text-sm text-muted-foreground"
              onToggle={(event) => { if (event.currentTarget.open) setAppOptions(true); }}>
              <summary className="min-h-8 cursor-pointer py-1">AgentOS application</summary>
              {appOptions && <div className="mt-2"><AgentOsUpdateCard /></div>}
            </details>
            <Link href="/settings#advanced" className="inline-flex min-h-8 items-center text-sm text-primary hover:underline">Advanced tools</Link>
          </div>
        </details>
      </section>

      <MissionControlDialogShell
        open={confirming}
        onOpenChange={setConfirming}
        surfaceTheme={surfaceTheme}
        variant="quiet"
        icon={Download}
        title={retrying ? "Retry OpenClaw update?" : "Review OpenClaw update"}
        description={`v${currentVersion ?? "Unknown"} → v${targetVersion ?? "Unknown"}`}
        contentClassName="sm:h-auto sm:w-[min(90vw,36rem)]"
        onCloseAutoFocus={(event) => {
          if (updateButton.current) {
            event.preventDefault();
            updateButton.current.focus();
          }
        }}
        footer={<>
          <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>Cancel</Button>
          <Button type="button" disabled={!canUpdate} onClick={() => void runUpdate(true)}>{retrying ? "Retry update" : "Update now"}</Button>
        </>}
      >
        <div className="space-y-3 text-sm leading-relaxed">
          <p>{review?.reason}</p>
          {review?.highlights && <p className="break-words text-muted-foreground">{review.highlights}</p>}
          <p>AgentOS verifies a backup before starting. OpenClaw can drain active work and restart the Gateway. Keep important work paused until it reconnects.</p>
          <p className="text-muted-foreground">{review?.comparison === "registry-packages"
            ? `Registry audit comparison · ${review.added} new, ${review.fixed} fixed, ${review.remaining} remaining. Installed graph unverified.`
            : "Advisory comparison with the installed release is unavailable."}</p>
          {releaseUrl && <a className="inline-flex min-h-11 items-center text-primary underline" href={releaseUrl} target="_blank" rel="noreferrer">Open full release notes</a>}
        </div>
      </MissionControlDialogShell>
    </div>
  );
}

function updateFailureTitle(status: string) {
  if (status === "rolled-back") return "Previous version restored";
  if (status === "skipped") return "Update skipped";
  return "Update failed";
}

function showUpdateReason(state: OpenClawProductUpdateState) {
  return state === "blocked" || state === "available-certified" || state === "available-uncertified" ||
    state === "available-agentos-required" || state === "unavailable" || state === "available-fallback";
}

function statusTitle(state: OpenClawProductUpdateState) {
  switch (state) {
    case "held": return "Update paused";
    case "available-agentos-required": return "AgentOS update required";
    case "blocked": return "Update blocked";
    case "available-fallback": return "Update detected";
    default: return "Status unavailable";
  }
}

function normalizeVersion(version: string | null | undefined) {
  return version?.trim().replace(/^v/i, "") || null;
}
