"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, CircleAlert, Download, ExternalLink, ListFilter, LoaderCircle, Package, RefreshCw, Settings2, ShieldCheck } from "lucide-react";

import { AgentOsUpdateCard } from "./agentos-update-card";
import { OpenClawUpdateProgressPanel } from "./openclaw-update-progress-panel";
import { Button } from "@/components/ui/button";
import styles from "./updates-card.module.css";
import { useOpenClawUpdateProgress } from "@/hooks/use-openclaw-update-progress";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import type { NativeDoctorConfirmation, NativeDoctorSnapshot, NativeUpdateRunProjection } from "@/lib/openclaw/application/native-doctor-service";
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
const dismissedRunKey = "agentos:openclaw-update-dismissed-run";
const disclosureSummary = cn(styles.summary, "flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 rounded-sm text-sm font-medium text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring");
const disclosureChevron = cn(styles.chevron, "size-4 shrink-0 text-muted-foreground");
const disclosureLink = cn(styles.link, "inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm font-medium text-muted-foreground hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring");
const recoveryUrl = "https://docs.openclaw.ai/install/updating/rollback-and-recovery";

export function UpdatesPageContent({ snapshot, refresh, agentOsBuild }: {
  snapshot: MissionControlSnapshot;
  refresh: () => Promise<void>;
  agentOsBuild?: { version: string; source: string | null };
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
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [appOptions, setAppOptions] = useState(false);
  const [attemptRestored, setAttemptRestored] = useState(false);
  const [attempt, setAttempt] = useState<OpenClawUpdateAttempt | null>(null);
  const attemptRef = useRef<OpenClawUpdateAttempt | null>(null);
  const [completion, setCompletion] = useState<{ run: NativeUpdateRunProjection; celebrate: boolean } | null>(null);
  const [dismissedRunId, setDismissedRunId] = useState<string | null>(null);
  const requestInFlight = useRef(false);
  const latestRead = useRef(0);
  const checkingRelease = useRef(false);
  const latestVersionRead = useRef(0);
  const settledRun = useRef<string | null>(null);
  const updateButton = useRef<HTMLButtonElement>(null);
  const options = useRef<HTMLDetailsElement>(null);
  const cardHeading = useRef<HTMLHeadingElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const appUpdateDetails = useRef<HTMLDetailsElement>(null);
  const tracking = useOpenClawUpdateProgress();

  const persistAttempt = useCallback((next: OpenClawUpdateAttempt | null) => {
    attemptRef.current = next;
    setAttempt(next);
    try {
      if (next) localStorage.setItem(attemptKey, JSON.stringify(next));
      else localStorage.removeItem(attemptKey);
    } catch { /* Native update history remains available. */ }
  }, []);

  useEffect(() => {
    try {
      const restored = parseUpdateAttempt(localStorage.getItem(attemptKey));
      attemptRef.current = restored;
      setAttempt(restored);
      setDismissedRunId(sessionStorage.getItem(dismissedRunKey));
    } catch { /* Storage is optional. */ }
    setAttemptRestored(true);
  }, []);

  const readStatus = useCallback(async (probe = false, selected = "") => {
    if (!probe && checkingRelease.current) return;
    const read = ++latestRead.current;
    if (probe) {
      checkingRelease.current = true;
      setChecking(true);
    }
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
      if (read === latestRead.current) {
        checkingRelease.current = false;
        setChecking(false);
      }
    }
  }, []);

  useEffect(() => { void readStatus(); }, [readStatus]);

  const native = status?.snapshot;
  const policy = status?.policy;
  const review = policy?.ownerReview;
  const confirmation = status?.confirmation;
  const product = policy?.productUpdate ?? snapshot.diagnostics.updateProductState;
  const state = product?.state ?? policy?.state ?? "unknown";
  const progress = tracking.progress;
  const observedRun = progress?.run ?? native?.update.activeRun ?? native?.update.lastRun ?? null;
  const activeRun = observedRun?.status === "running" ? observedRun : null;
  const matchingRun = attempt && matchesUpdateAttempt(observedRun, attempt) ? observedRun : null;
  const failedRun = observedRun && ["failed", "rolled-back", "skipped"].includes(observedRun.status) ? observedRun : null;
  const verified = progress?.connected === true && progress.verification.status === "verified" && observedRun?.status === "succeeded";
  const gatewayReachable = progress?.connected ?? (native?.status?.readStatus === "available" && native.status.gatewayReachable !== false);
  const runningVersion = normalizeVersion(
    gatewayReachable ? progress?.currentVersion || native?.status?.runtimeVersion || native?.update.currentVersion || native?.status?.version : null
  );
  const hostVersion = normalizeVersion(snapshot.diagnostics.localCliVersion);
  const currentVersion = runningVersion ?? normalizeVersion(product?.currentVersion || snapshot.diagnostics.version);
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
    Boolean(confirmation?.challengeId && confirmation.connectionId && confirmation.availableVersion);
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
    if (verified && progress.run && (!attempt || matchingRun || isUpdateTargetRunning(progress, attempt))) {
      const run = progress.run;
      if (attempt || Date.now() - (run.finishedAtMs ?? run.updatedAtMs) < 86_400_000) {
        setCompletion((previous) => previous?.run.runId === run.runId ? previous : { run, celebrate: Boolean(matchingRun) });
      }
    }
    if (attempt) {
      if ((matchingRun && (failedRun || verified)) || (!submitting && isUpdateTargetRunning(progress, attempt))) {
        settledRun.current = matchingRun?.runId ?? null;
        persistAttempt(null);
        void readStatus();
        void refresh();
      } else if (matchingRun?.status === "running" && (attempt.runId !== matchingRun.runId || attempt.lastPhase !== matchingRun.phase)) {
        persistAttempt({ ...attempt, runId: matchingRun.runId, lastPhase: matchingRun.phase });
      }
    } else if (activeRun && activeRun.runId !== settledRun.current) {
      persistAttempt({
        runId: activeRun.runId, startedAtMs: activeRun.createdAtMs,
        beforeVersion: activeRun.beforeVersion, targetVersion: activeRun.targetVersion, lastPhase: activeRun.phase, previousRunIds: []
      });
    }
  }, [activeRun, attempt, attemptRestored, failedRun, matchingRun, persistAttempt, progress, readStatus, refresh, submitting, verified]);

  const refreshStatus = () => {
    if (checkingRelease.current) return;
    setMessage(null);
    void readStatus(true, version);
  };

  const selectRelease = (target: string) => {
    setVersion(target);
    setMessage(null);
    void readStatus(true, target);
  };

  const cancelReview = () => {
    setConfirming(false);
    setRiskAcknowledged(false);
    requestAnimationFrame(() => updateButton.current?.focus());
  };

  useEffect(() => {
    if (confirming) reviewHeading.current?.focus();
  }, [confirming]);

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
    cardHeading.current?.focus();
    try {
      const response = await fetch("/api/openclaw/native-doctor", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        signal: AbortSignal.timeout(17 * 60_000),
        body: JSON.stringify({ action: "update.run", confirmation, unverifiedAcknowledged, note: "AgentOS Updates" })
      });
      const { result, error } = await response.json().catch(() => ({})) as MutationResponse;
      if (settledRun.current) return;
      const refused = response.status >= 400 && response.status < 500 && !result?.result?.runId;
      if (result?.outcome === "failed" || result?.outcome === "skipped" || refused) {
        persistAttempt(null);
        setMessage({
          title: result?.outcome === "skipped" ? "Update skipped" : "Update needs attention",
          detail: result?.message || error || "Check the update status and try again."
        });
        void readStatus();
      } else if (result?.result?.runId) {
        const pending = attemptRef.current;
        if (pending?.startedAtMs === next.startedAtMs) persistAttempt({ ...pending, runId: result.result.runId });
      }
    } catch {
      // The Gateway may already be restarting. The native ledger will settle the attempt.
    } finally {
      requestInFlight.current = false;
      setSubmitting(false);
    }
  };

  const requestUpdate = () => {
    if (retrying || policy?.requiresInformedConfirmation) {
      setRiskAcknowledged(false);
      setConfirming(true);
    }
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
  const upToDate = !statusError && gatewayReachable && Boolean(runningVersion) && (state === "up-to-date" || alreadyInstalled);
  const waiting = !attemptRestored || (checking && !status && !busy);
  const settledFailure = failedRun && (matchingRun || retrying || !targetVersion);
  const rollbackVerified = progress?.connected === true && Boolean(failedRun?.beforeVersion) &&
    normalizeVersion(progress.currentVersion) === normalizeVersion(failedRun?.beforeVersion);
  const displayProgress = busy;
  const displayCompletion = !busy && !confirming && !message && !tracking.accessDenied && completion && completion.run.runId !== dismissedRunId &&
    completion.run.runId === observedRun?.runId && normalizeVersion(completion.run.targetVersion) === runningVersion
    ? completion : null;
  const trackRun = activeRun ?? matchingRun;
  const before = normalizeVersion(trackRun?.beforeVersion ?? attempt?.beforeVersion);
  const target = normalizeVersion(trackRun?.targetVersion ?? attempt?.targetVersion);
  const pendingTarget = checking || statusError ? normalizeVersion(version || policy?.latestOfficialVersion) : null;
  const reviewedTarget = pendingTarget ?? targetVersion;
  const displayCurrent = displayProgress ? before ?? currentVersion : currentVersion;
  const displayTarget = displayProgress
    ? target && target !== displayCurrent ? target : null
    : reviewedTarget !== currentVersion && (checking || !upToDate) ? reviewedTarget : null;
  const title = waiting || checking ? "Checking for updates" : message?.title ?? (
    statusError ? "Status unavailable" : settledFailure ? updateFailureTitle(failedRun.status, rollbackVerified)
      : upToDate ? "You’re up to date" : available ? "Update available" : statusTitle(state)
  );
  const note = checking && !waiting ? "Checking the release and its security advisories." : statusError
    ? "Try checking for updates again." : message?.detail ?? (settledFailure ? failedRun.reason : undefined) ??
      (state === "up-to-date" && !upToDate ? "Check the Gateway connection to confirm the running version." : showUpdateReason(state) ? product?.reason : null);
  const ownerNote = !checking && (available || state === "blocked") && status?.permissions?.canManageUpdates === false
    ? "An instance owner can review and manage updates." : null;
  const releaseUrl = (!checking && !statusError ? review?.releaseUrl : undefined) ?? (reviewedTarget && /^\d{4}\.\d+\.\d+(?:-beta(?:\.\d+)?)?$/.test(reviewedTarget)
    ? `https://github.com/openclaw/openclaw/releases/tag/v${reviewedTarget}`
    : null);
  const Icon = confirming ? ShieldCheck : waiting || checking ? LoaderCircle : available && !settledFailure && !message ? Download
    : upToDate && !settledFailure && !message ? Check : CircleAlert;
  const needsAppUpdate = state === "available-agentos-required";
  const failureDetail = message?.detail ?? (settledFailure ? failedRun.reason : null);
  const detailsRun = trackRun ?? observedRun;
  const showHold = status?.permissions?.canManageUpdates === true && policy?.canHoldUpdate && Boolean(confirmation?.connectionId);
  const canShowUpdate = available && canUpdate;
  const securityDetails = review?.securityDetails ?? [];
  const recoveryNeeded = state === "blocked" || state === "unavailable" || Boolean(failureDetail);
  const needsConsent = policy?.requiresInformedConfirmation === true;
  const securitySummary = review?.security === "findings"
    ? `${review.advisoryCount ?? "Reported"} npm ${review.advisoryCount === 1 ? "advisory" : "advisories"}${review.highOrCriticalCount ? `, including ${review.highOrCriticalCount} high or critical` : ""}, in the dependency sample.`
    : review?.security === "clear" ? "The sample showed no known security advisories." : "Security advisory information is unavailable.";

  const versionComparison = (displayCurrent || displayTarget) ? (
    <dl className={cn(styles.versions, "mt-5 grid items-center gap-3 rounded-2xl border border-border/70 p-3 sm:mt-6 sm:gap-5 sm:p-4",
      displayTarget && "grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]")}>
      <div className="min-w-0">
        <dt className="text-xs font-medium text-muted-foreground">{displayProgress ? "Previous version" : runningVersion ? "Running version" : "Last detected version"}</dt>
        <dd className="mt-1 break-words font-mono text-sm font-medium tabular-nums sm:text-base">{displayCurrent ? `v${displayCurrent}` : "Unknown"}</dd>
      </div>
      {displayTarget && <>
        <ArrowRight aria-hidden="true" className="size-3.5 text-muted-foreground sm:size-4" />
        <div className="min-w-0">
          <dt className="text-xs font-medium text-muted-foreground">{displayTarget.includes("-beta") ? "Beta release" : version && !displayProgress ? "Selected release" : "Update to"}</dt>
          <dd key={displayTarget} className={cn(styles.reveal, "mt-1 break-words font-mono text-sm font-semibold tabular-nums sm:text-base")}>v{displayTarget}</dd>
        </div>
      </>}
    </dl>
  ) : null;

  return (
    <div className="mx-auto w-full max-w-[42rem] py-5 sm:py-10 lg:py-14">
      <section aria-labelledby="openclaw-updates-heading" className={cn(styles.card, "rounded-3xl border border-border bg-card text-card-foreground")}
        onKeyDown={(event) => {
          if (confirming && event.key === "Escape") cancelReview();
        }}>
        <header className="flex items-center justify-between gap-3 border-b border-border/70 px-5 py-4 sm:px-8">
          <div className="flex min-w-0 items-center gap-2.5">
            <Package aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <h1 id="openclaw-updates-heading" ref={cardHeading} tabIndex={-1} className="text-sm font-semibold outline-none">OpenClaw updates</h1>
          </div>
          {channel !== "Unknown" && <span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground" title="Saved channel">{channel}</span>}
        </header>

        <div className={cn("px-5 py-6 sm:px-8 sm:py-8", displayCompletion && styles.completedBody)}>
          {displayProgress || displayCompletion ? (
            <OpenClawUpdateProgressPanel
              progress={progress}
              run={trackRun}
              attempt={attempt}
              streamConnected={tracking.streamConnected}
              accessDenied={tracking.accessDenied}
              onCheck={tracking.reconnect}
              checking={tracking.checking}
              completion={displayCompletion}
              onDone={() => {
                if (!displayCompletion) return;
                setDismissedRunId(displayCompletion.run.runId);
                try { sessionStorage.setItem(dismissedRunKey, displayCompletion.run.runId); } catch { /* Dismissal still applies on this page. */ }
                cardHeading.current?.focus();
              }}
            >
              {versionComparison}
            </OpenClawUpdateProgressPanel>
          ) : <>
            <div className="flex min-w-0 items-start gap-3.5 sm:gap-4">
              <span className={cn(styles.emblem, Icon === Check && styles.success, "grid size-12 shrink-0 place-items-center rounded-2xl sm:size-14")}>
                <span key={confirming ? "review" : title} className={styles.glyph}>
                  <Icon aria-hidden="true" className={cn("size-6", (waiting || checking) && styles.spin)} />
                </span>
              </span>
              <div className="min-w-0 flex-1" role="status" aria-atomic="true">
                <h2 ref={reviewHeading} tabIndex={confirming ? -1 : undefined} className="text-xl font-semibold tracking-tight outline-none sm:text-2xl">
                  {confirming ? "Review update" : title}
                </h2>
                {!confirming && (note || ownerNote) && (
                  <p className="mt-1.5 break-words text-sm leading-relaxed text-muted-foreground">{ownerNote || note}</p>
                )}
              </div>
            </div>
            {versionComparison}
          </>}

          {policy?.latestOfficialVersion && !displayProgress && !displayCompletion && !confirming &&
            policy.latestOfficialVersion !== displayTarget && policy.latestOfficialVersion !== displayCurrent && (
              <p className="mt-2.5 text-xs text-muted-foreground">Latest stable <span className="font-mono">v{policy.latestOfficialVersion}</span></p>
            )}

          {confirming && !displayProgress && (
            <div className={cn(styles.reveal, "mt-5 space-y-4")}>
              <dl className="divide-y divide-border/70 text-sm">
                <div className="pb-3">
                  <dt className="flex items-center gap-2.5 font-semibold">
                    <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> Package and security
                  </dt>
                  <dd className="ml-6.5 mt-1 leading-relaxed text-muted-foreground">
                    Official package verified. {targetVersion?.includes("-beta") && "This beta may be unstable. "}
                    {securitySummary} The installed dependencies have not been independently checked.
                  </dd>
                </div>
                <div className="pt-3">
                  <dt className="flex items-center gap-2.5 font-semibold">
                    <RefreshCw aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> Backup and restart
                  </dt>
                  <dd className="ml-6.5 mt-1 leading-relaxed text-muted-foreground">Save important work. AgentOS verifies a backup before OpenClaw installs the update and restarts.</dd>
                </div>
              </dl>
              {securityDetails.length > 0 && <details className={styles.disclosure}>
                <summary className={disclosureSummary}>View advisory details <ChevronDown aria-hidden="true" className={disclosureChevron} /></summary>
                <ul className={cn(styles.disclosureContent, "max-h-44 space-y-2 overflow-auto break-words px-3 pb-3 text-sm text-muted-foreground")}>
                  {securityDetails.map((finding) => <li key={finding.advisory}>{finding.component} · {finding.advisory} ({finding.severity})</li>)}
                </ul>
              </details>}
              {needsConsent && (
                <label className={cn(styles.consent, "flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border border-border p-3.5 text-sm font-medium leading-snug")}>
                  <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={riskAcknowledged} onChange={(event) => setRiskAcknowledged(event.currentTarget.checked)} />
                  <span>I understand the security information and accept the risks of installing this release.</span>
                </label>
              )}
            </div>
          )}

          {!displayProgress && !displayCompletion && (
            <div className="mt-5 flex flex-wrap items-center gap-2.5 sm:mt-6">
              {confirming ? <>
                <Button type="button" variant="secondary" className={styles.action} onClick={cancelReview}>Back</Button>
                <Button type="button" className={cn(styles.action, "flex-1 sm:flex-none")}
                  disabled={!canUpdate || (needsConsent && !riskAcknowledged)} onClick={() => void runUpdate(riskAcknowledged)}>
                  {retrying ? "Retry update" : "Update now"}
                  <ArrowRight aria-hidden="true" className="size-4" />
                </Button>
              </> : <>
                {canShowUpdate && (
                  <Button ref={updateButton} type="button" className={cn(styles.action, "w-full sm:w-auto")} onClick={requestUpdate}>
                    {retrying ? "Retry update" : needsConsent ? "Review & Update" : "Update now"}
                    <ArrowRight aria-hidden="true" className="size-4" />
                  </Button>
                )}
                {needsAppUpdate && (
                  <Button type="button" variant="secondary" className={styles.action}
                    onClick={() => {
                      setAppOptions(true);
                      if (options.current) options.current.open = true;
                      if (appUpdateDetails.current) appUpdateDetails.current.open = true;
                      appUpdateDetails.current?.querySelector("summary")?.focus();
                    }}>
                    AgentOS updates
                  </Button>
                )}
                {!waiting && (
                  <Button type="button" variant={canShowUpdate ? "ghost" : "secondary"} aria-disabled={checking}
                    className={cn(styles.action, checking && "cursor-wait text-muted-foreground")} onClick={refreshStatus}>
                    <RefreshCw aria-hidden="true" className={cn("size-4", checking && styles.spin)} />
                    {checking ? "Checking…" : "Check for updates"}
                  </Button>
                )}
              </>}
              {releaseUrl && <a href={releaseUrl} target="_blank" rel="noreferrer" className={cn(disclosureLink, "ml-auto")}>
                Release notes <ExternalLink aria-hidden="true" className="size-3.5" />
              </a>}
            </div>
          )}
        </div>

        {!confirming && <div className="divide-y divide-border/70 border-t border-border/70 px-5 sm:px-8">
          {status?.permissions?.canManageUpdates && !displayProgress && !displayCompletion && (
            <details className={styles.disclosure} onToggle={(event) => {
              if (event.currentTarget.open && !versions && !loadingVersions) void loadVersions(includeBeta);
            }}>
              <summary className={disclosureSummary}>
                <span className="flex items-center gap-2.5"><ListFilter aria-hidden="true" className="size-4 text-muted-foreground" /> Other versions</span>
                <ChevronDown aria-hidden="true" className={disclosureChevron} />
              </summary>
              <div className={cn(styles.disclosureContent, "space-y-2.5 pb-4")}>
                {loadingVersions && !versions && <p role="status" className="text-sm text-muted-foreground">Loading releases…</p>}
                {versionError && (
                  <div className="flex flex-wrap items-center gap-x-3 text-sm">
                    <p role="status" className="text-muted-foreground">Official versions are temporarily unavailable.</p>
                    <Button type="button" variant="ghost" onClick={() => void loadVersions(includeBeta)}>Try again</Button>
                  </div>
                )}
                {versions && <>
                  <label className="block text-sm font-medium">Release to review
                    <select className="mt-1.5 block min-h-11 w-full rounded-lg border border-input bg-background px-3 text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                      value={version} onChange={(event) => selectRelease(event.currentTarget.value)}>
                      <option value="">Latest stable</option>
                      {versions.filter((item) => includeBeta || !item.includes("-beta")).map((item) => <option key={item} value={item}>v{item}</option>)}
                    </select>
                  </label>
                  <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm">
                    <input type="checkbox" className="size-4 accent-primary" checked={includeBeta} onChange={(event) => {
                      const enabled = event.currentTarget.checked;
                      setIncludeBeta(enabled);
                      if (!enabled && version.includes("-beta")) selectRelease("");
                      void loadVersions(enabled);
                    }} /> Include beta releases
                  </label>
                </>}
              </div>
            </details>
          )}
          <details ref={options} className={styles.disclosure}>
            <summary className={disclosureSummary}>
              <span className="flex items-center gap-2.5"><Settings2 aria-hidden="true" className="size-4 text-muted-foreground" /> {recoveryNeeded ? "Details and recovery" : "More options"}</span>
              <ChevronDown aria-hidden="true" className={disclosureChevron} />
            </summary>
            <div className={cn(styles.disclosureContent, "space-y-2 pb-5")}>
              {hostVersion && hostVersion !== runningVersion && <p className="pt-2 text-sm text-muted-foreground">Local CLI <code>v{hostVersion}</code></p>}
              {review?.assessedAt && !checking && <details className={styles.disclosure}>
                <summary className={disclosureSummary}>Security details <ChevronDown aria-hidden="true" className={disclosureChevron} /></summary>
                <div className={cn(styles.disclosureContent, "pb-3 text-sm text-muted-foreground")}>
                  <p>{securitySummary}</p>
                  <ul className="mt-2 space-y-2 break-words">
                    {securityDetails.map((finding) => <li key={finding.advisory}>
                      <p className="font-medium text-foreground">{finding.component} · {finding.advisory}</p>
                      {finding.range && <p>Affected range {finding.range}</p>}
                      <p className="capitalize">{finding.severity}</p>
                    </li>)}
                  </ul>
                </div>
              </details>}
              {detailsRun?.steps.length ? (
                <details className={styles.disclosure}>
                  <summary className={disclosureSummary}>Update log <ChevronDown aria-hidden="true" className={disclosureChevron} /></summary>
                  <ul className={cn(styles.disclosureContent, "space-y-2 break-words pb-3 text-xs text-muted-foreground")}>
                    {detailsRun.steps.map((step, index) => (
                      <li key={`${step.step}:${index}`}>
                        {step.step.replaceAll(/[-_:]/g, " ")} · {step.status.replaceAll("_", " ")}
                        {step.status === "failed" && step.detail ? <p className="mt-1">{step.detail}</p> : null}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              <details ref={appUpdateDetails} id="agentos-update" className={styles.disclosure}
                onToggle={(event) => { if (event.currentTarget.open) setAppOptions(true); }}>
                <summary className={disclosureSummary}>AgentOS application <ChevronDown aria-hidden="true" className={disclosureChevron} /></summary>
                {agentOsBuild && <div className="space-y-1 text-sm text-muted-foreground">
                  <p>Running AgentOS v{agentOsBuild.version}</p>
                  <p className="break-all font-mono text-xs">{agentOsBuild.source ?? "Source revision unavailable for this build."}</p>
                </div>}
                {appOptions && <div className="mt-2"><AgentOsUpdateCard /></div>}
              </details>
              {recoveryNeeded && <p className="pt-2 text-sm leading-relaxed text-muted-foreground">Use a fresh restore directory with its real filesystem path. On macOS, use the resolved path when restoring through a symlink such as <code>/tmp</code>.</p>}
              <div className="flex flex-wrap items-center gap-x-5">
                <a href={recoveryUrl} target="_blank" rel="noreferrer" className={disclosureLink}>OpenClaw recovery guide <ExternalLink aria-hidden="true" className="size-3.5" /></a>
                <Link href="/settings#advanced" className={disclosureLink}>Advanced tools</Link>
              </div>
              {showHold && !displayProgress && <Button type="button" variant="secondary" onClick={() => void holdUpdate()}>Pause automatic update</Button>}
              {failureDetail && <Button type="button" variant="secondary" onClick={() => void openDiagnostics()}>Open OpenClaw</Button>}
            </div>
          </details>
        </div>}
      </section>
    </div>
  );
}

function updateFailureTitle(status: string, rollbackVerified: boolean) {
  if (status === "rolled-back") return rollbackVerified ? "Previous version restored" : "Rollback needs verification";
  if (status === "skipped") return "Update skipped";
  return "Update failed";
}

function showUpdateReason(state: OpenClawProductUpdateState) {
  return state === "blocked" || state === "available-certified" || state === "available-uncertified" ||
    state === "available-agentos-required" || state === "unavailable" || state === "available-fallback" || state === "unknown";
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
