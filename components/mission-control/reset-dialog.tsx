"use client";

import { AlertTriangle, Check, ChevronDown, LoaderCircle, RotateCcw } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ResetPreview, ResetStreamPhase, ResetTarget } from "@/lib/agentos/contracts";
import { uninstallAccessRequired, type UninstallRecovery } from "@/lib/agentos/uninstall-recovery";
import { cn } from "@/lib/utils";
import { FullUninstallScene } from "./full-uninstall-scene";
import uninstallStyles from "./full-uninstall-scene.module.css";

type PreviewState = "idle" | "loading" | "ready" | "error";
type RunState = "idle" | "running" | "success" | "error";

export function ResetDialog({
  open,
  target,
  surfaceTheme,
  previewState,
  preview,
  previewError,
  confirmationExpiresAt,
  hasConfirmationPlan,
  runState,
  phase,
  recovery,
  onboardingReady,
  statusMessage,
  resultMessage,
  backgroundLogPath,
  log,
  confirmText,
  onConfirmTextChange,
  onRefreshPreview,
  onExecute,
  onBackToSetup,
  onOpenChange
}: {
  open: boolean;
  target: ResetTarget | null;
  surfaceTheme: "dark" | "light";
  previewState: PreviewState;
  preview: ResetPreview | null;
  previewError: string | null;
  confirmationExpiresAt: string | null;
  hasConfirmationPlan: boolean;
  runState: RunState;
  phase: ResetStreamPhase;
  recovery?: UninstallRecovery | null;
  onboardingReady: boolean;
  statusMessage: string | null;
  resultMessage: string | null;
  backgroundLogPath: string | null;
  log: string;
  confirmText: string;
  onConfirmTextChange: (value: string) => void;
  onRefreshPreview: () => void;
  onExecute: () => void;
  onBackToSetup: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const confirmId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const [expiredPlan, setExpiredPlan] = useState<string | null>(null);
  const enterSetup = useEffectEvent(onBackToSetup);

  useEffect(() => {
    if (!open || target !== "full-uninstall" || !onboardingReady || recovery) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      enterSetup();
      return;
    }
    const timer = window.setTimeout(() => enterSetup(), 820);
    return () => window.clearTimeout(timer);
  }, [onboardingReady, open, recovery, target]);

  useEffect(() => {
    if (!open || !confirmationExpiresAt) return;
    const timer = window.setTimeout(
      () => setExpiredPlan(confirmationExpiresAt),
      Math.max(0, Date.parse(confirmationExpiresAt) - Date.now())
    );
    return () => window.clearTimeout(timer);
  }, [open, confirmationExpiresAt]);

  const isFullUninstall = target === "full-uninstall";
  const expectedConfirmation = "RESET";
  const isExecuting = runState === "running";
  const hasFinished = runState === "success" || runState === "error";
  const nativePlanReady = !isFullUninstall ||
    preview?.nativeOpenClaw?.status === "ready" || preview?.nativeOpenClaw?.status === "not-required";
  const expired = confirmationExpiresAt !== null && expiredPlan === confirmationExpiresAt;
  const canConfirm = target !== null && previewState === "ready" && hasConfirmationPlan && nativePlanReady && !expired;
  const canExecute = canConfirm && runState === "idle" && (isFullUninstall || confirmText.trim() === expectedConfirmation);

  function refreshPreview() {
    onConfirmTextChange("");
    onRefreshPreview();
  }

  function execute() {
    if (!canExecute) return;
    if (confirmationExpiresAt && Date.parse(confirmationExpiresAt) <= Date.now()) {
      setExpiredPlan(confirmationExpiresAt);
      return;
    }
    onExecute();
  }

  function focusCancel(event: Event) {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    event.preventDefault();
    cancelRef.current?.focus();
  }

  function restoreFocus(event: Event) {
    if (!onboardingReady && openerRef.current?.isConnected) {
      event.preventDefault();
      openerRef.current.focus();
    }
  }

  if (isFullUninstall) {
    const checking = previewState === "idle" || previewState === "loading";
    const blocked = runState === "error" || (runState === "idle" && !checking && !canConfirm);
    const state = recovery ? "recovery" : onboardingReady ? "ready" : runState === "success" ? "finishing"
      : isExecuting ? "running" : blocked ? "blocked" : "review";
    const folderCount = preview?.summary.deleteFolderCount ?? 0;
    const accessRequired = previewError === uninstallAccessRequired;
    const scope = folderCount > 0
      ? `AgentOS and OpenClaw data, including ${workspaceFolderCount(folderCount)}, will be permanently deleted.`
      : "Local AgentOS and OpenClaw data will be permanently deleted.";
    const blockedMessage = accessRequired ? uninstallAccessRequired
      : runState === "error" ? resultMessage : expired ? "This confirmation expired. Check again to continue."
      : previewError ? "AgentOS couldn’t check this installation. Try again."
      : "AgentOS couldn’t verify that this installation can be removed. Check again before continuing.";
    const sceneDescription = recovery
      ? recovery.setupAvailable
        ? "Local data is cleared. You can start setup again in this copy of AgentOS."
        : recovery.outcome === "package-pending"
          ? "Package removal was scheduled. Its completion hasn’t been confirmed."
          : "The last uninstall didn’t finish. Review the remaining cleanup before trying again."
      : state === "ready" ? "Opening first-time setup…"
      : state === "finishing" ? "Package cleanup continues after AgentOS closes."
      : state === "blocked" ? blockedMessage
      : state === "review" && !checking ? scope : null;

    return (
      <Dialog open={open} onOpenChange={(nextOpen) => {
          if (nextOpen || (!isExecuting && (!onboardingReady || recovery))) onOpenChange(nextOpen);
        }}>
        <DialogContent
          onOpenAutoFocus={focusCancel}
          onCloseAutoFocus={restoreFocus}
          onInteractOutside={(event) => event.preventDefault()}
          showCloseButton={false}
          overlayClassName={cn("backdrop-blur-md", surfaceTheme === "light" ? "bg-[#422637]/30" : "bg-black/65")}
          className={uninstallStyles.dialog}
          data-theme={surfaceTheme}
        >
          <DialogTitle className="sr-only">{recovery ? "Uninstall recovery" : "Full uninstall"}</DialogTitle>
          <DialogDescription className="sr-only">
            {recovery ? "Review the last confirmed cleanup and choose what to do next." : "Permanently remove the local installation data."}
          </DialogDescription>
          <div className={uninstallStyles.viewport}>
            <FullUninstallScene state={state} phase={phase} checking={checking} description={sceneDescription} />
            {recovery ? <UninstallRecoverySummary recovery={recovery} /> : null}
          </div>
          {recovery ? (
            <div className={uninstallStyles.actions}>
              <Button ref={cancelRef} type="button" variant="ghost" className={uninstallStyles.quietAction} onClick={() => onOpenChange(false)}>
                Not now
              </Button>
              <Button type="button" onClick={recovery.setupAvailable ? onBackToSetup : refreshPreview}>
                {recovery.setupAvailable ? "Continue to setup" : "Review cleanup"}
              </Button>
            </div>
          ) : state === "review" || state === "blocked" ? (
            <div className={uninstallStyles.actions}>
              <Button ref={cancelRef} type="button" variant="ghost" className={cn("min-h-11 rounded-lg", uninstallStyles.quietAction)}
                onClick={() => onOpenChange(false)}>
                {blocked ? "Close" : "Cancel"}
              </Button>
              {accessRequired ? (
                <Button asChild variant="secondary" className="min-h-11 rounded-lg">
                  <a href="/settings#security" onClick={() => onOpenChange(false)}>Open Security settings</a>
                </Button>
              ) : (
                <Button type="button" variant={blocked ? "secondary" : "destructive"} className="min-h-11 rounded-lg"
                  onClick={blocked ? refreshPreview : execute} disabled={!blocked && !canExecute}>
                  {blocked ? "Check again" : "Uninstall"}
                </Button>
              )}
            </div>
          ) : state === "finishing" ? (
            <div className={uninstallStyles.actions}>
              <Button type="button" variant="secondary" className="min-h-11" onClick={() => onOpenChange(false)}>Close</Button>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <MissionControlDialogShell
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen || !isExecuting) onOpenChange(nextOpen);
      }}
      onOpenAutoFocus={focusCancel}
      onCloseAutoFocus={restoreFocus}
      disableOutsideDismiss
      showCloseButton={!isExecuting}
      closeLabel="Close review"
      surfaceTheme={surfaceTheme}
      variant="quiet"
      title={<span className="text-[22px] leading-tight tracking-tight">Reset AgentOS</span>}
      description="Clears AgentOS settings and managed data."
      icon={RotateCcw}
      contentClassName="min-w-0 sm:h-auto sm:w-[min(92vw,460px)] sm:max-h-[calc(100dvh-3rem)] sm:rounded-[20px]"
      headerClassName="pb-4 pl-[max(1.25rem,env(safe-area-inset-left))] pt-[max(1.25rem,env(safe-area-inset-top))] sm:px-6 sm:py-5"
      bodyClassName="min-w-0 space-y-3 px-5 py-4 sm:px-6"
      footerClassName="px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-6 sm:py-4"
      footerInnerClassName="justify-end gap-2 bg-transparent p-0"
      footer={
        <>
          <Button
            ref={cancelRef}
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={isExecuting}
            className={cn("rounded-lg shadow-none motion-reduce:transition-none", !hasFinished && "flex-1 sm:flex-none")}
          >
            {hasFinished ? "Done" : "Cancel"}
          </Button>
          {!hasFinished ? (
            <Button
              type="button"
              variant="destructive"
              onClick={execute}
              disabled={!canExecute}
              className="flex-1 rounded-lg shadow-none motion-reduce:transition-none sm:flex-none"
            >
              {isExecuting ? "Working…" : "Reset AgentOS"}
            </Button>
          ) : null}
        </>
      }
    >
      {runState !== "idle" ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 p-4" role={runState === "error" ? "alert" : "status"}>
            {isExecuting ? <LoaderCircle aria-hidden="true" className="mt-0.5 size-5 shrink-0 motion-safe:animate-spin" />
              : runState === "error" ? <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-destructive" />
              : <Check aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-[hsl(var(--agentos-status-success))]" />}
            <div className="min-w-0">
              <p className="font-semibold">
                {isExecuting ? "Working on your request" : runState === "error" ? "Action needs attention" : resultMessage?.startsWith("Uninstall finishing") ? "Uninstall finishing" : "Action complete"}
              </p>
              <p className="mt-1 break-words text-sm leading-5 text-muted-foreground">{resultMessage || statusMessage}</p>
            </div>
          </div>
          {backgroundLogPath || log ? (
            <Disclosure title="Operation log">
              {backgroundLogPath ? <p className="break-all text-xs">Background cleanup log: {backgroundLogPath}</p> : null}
              {log ? <pre className="whitespace-pre-wrap break-all rounded-lg bg-muted/50 p-3 text-xs leading-5">{log}</pre> : null}
            </Disclosure>
          ) : null}
        </div>
      ) : previewState === "error" ? (
        <PreviewNotice title="Preview unavailable" onRefresh={() => refreshPreview()}>
          {previewError || "The installation could not be checked."}
        </PreviewNotice>
      ) : previewState !== "ready" || !preview ? (
        <p className="flex items-center gap-2 rounded-xl border border-border p-4 text-sm text-muted-foreground" role="status">
          <LoaderCircle aria-hidden="true" className="size-4 shrink-0 motion-safe:animate-spin" />
          Checking this installation…
        </p>
      ) : (
        <>
          {preview.summary.deleteFolderCount > 0 ? (
            <p className="text-sm text-muted-foreground">{workspaceFolderCount(preview.summary.deleteFolderCount)} will be deleted.</p>
          ) : null}
          {preview.summary.activeRuntimeCount > 0 ? (
            <p className="text-sm text-muted-foreground">Active and queued runs may stop.</p>
          ) : null}
          <Disclosure title="View removal list">
            <ResetDetails preview={preview} />
          </Disclosure>
          {expired || !hasConfirmationPlan ? (
            <PreviewNotice title="Refresh the preview" onRefresh={() => refreshPreview()}>
              {expired ? "This preview has expired." : "A confirmation is required."} Check the current impact before continuing.
            </PreviewNotice>
          ) : (
            <div className="space-y-2 pt-1">
              <Label htmlFor={confirmId} className="text-sm font-medium normal-case tracking-normal text-foreground">
                Type <kbd className="rounded-md bg-muted px-1.5 py-0.5 text-xs font-semibold">{expectedConfirmation}</kbd> to confirm
              </Label>
              <Input
                id={confirmId}
                value={confirmText}
                onChange={(event) => onConfirmTextChange(event.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                className="h-11 rounded-lg bg-background text-base shadow-none"
              />
              <p className="text-xs leading-5 text-muted-foreground">This action can’t be undone.</p>
            </div>
          )}
        </>
      )}
    </MissionControlDialogShell>
  );
}

function UninstallRecoverySummary({ recovery }: { recovery: UninstallRecovery }) {
  return (
    <dl className={uninstallStyles.recoverySummary}>
      <div><dt>OpenClaw cleanup</dt><dd>{recovery.checkpoint === "unverified" ? "Needs verification" : "Confirmed"}</dd></div>
      <div><dt>AgentOS local data</dt><dd>{recovery.checkpoint === "local-data-cleared" ? "Cleared" : recovery.checkpoint === "workspaces-cleared" ? "Workspace cleanup confirmed" : "Needs review"}</dd></div>
      <div><dt>Installation</dt><dd>{recovery.setupAvailable ? "AgentOS still available" : recovery.outcome === "package-pending" ? "Removal queued" : "Needs review"}</dd></div>
    </dl>
  );
}

function workspaceFolderCount(count: number) {
  if (count === 0) return "workspace folders";
  return count === 1 ? "1 workspace folder" : `${count} workspace folders`;
}

function PreviewNotice({ title, children, onRefresh }: { title: string; children: ReactNode; onRefresh: () => void }) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-muted/40 p-4">
      <div role="alert">
        <p className="text-sm font-semibold">{title}</p>
        <p className="mt-1 break-words text-sm leading-5 text-muted-foreground">{children}</p>
      </div>
      <Button type="button" variant="secondary" className="mt-3 rounded-lg shadow-none" onClick={onRefresh}>
        Check again
      </Button>
    </div>
  );
}

function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group rounded-xl border border-border">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <div className="space-y-4 border-t border-border p-4 text-sm">{children}</div>
    </details>
  );
}

function ResetDetails({ preview }: { preview: ResetPreview }) {
  return (
    <>
      {preview.workspaces.length > 0 ? (
        <div>
          <h3 className="font-semibold">Workspace folders</h3>
          {preview.summary.metadataOnlyCount > 0 ? (
            <p className="mt-1 text-xs leading-5 text-muted-foreground">Kept folders may still have the listed AgentOS integration files removed.</p>
          ) : null}
          <ul className="mt-2 divide-y divide-border">
            {preview.workspaces.map((workspace) => (
              <li key={workspace.workspaceId} className="space-y-1 py-2">
                <div className="flex flex-wrap justify-between gap-x-2 gap-y-1">
                  <span className="min-w-0 break-words font-medium">{workspace.name}</span>
                  <span className={cn("text-xs", workspace.action === "delete-folder" ? "text-destructive" : "text-muted-foreground")}>
                    {workspace.action === "delete-folder" ? "Delete folder" : "Keep folder"}
                  </span>
                </div>
                <p className="break-all font-mono text-xs text-muted-foreground">{workspace.path}</p>
                <p className="text-xs text-muted-foreground">{workspace.agentCount} agents · {workspace.runtimeCount} tracked runs · {workspace.liveAgentCount} live agents</p>
                {workspace.reasons.map((reason) => <p key={reason} className="text-xs leading-5 text-muted-foreground">{reason}</p>)}
                <PathList title="AgentOS integration files" items={workspace.integrationPaths} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <PathList title="AgentOS state" items={preview.missionControlPaths} />
      <PathList title="AgentOS runtime state" items={preview.agentOsRuntimePaths} />
      <PathList title="Browser storage" items={preview.browserStorageKeys} />
      <PathList title="OpenClaw state" items={preview.openClawPaths} />
      {preview.nativeOpenClaw ? (
        <div>
          <h3 className="font-semibold">OpenClaw removal check</h3>
          <p className="mt-1 break-words text-xs text-muted-foreground">{preview.nativeOpenClaw.reason || (preview.nativeOpenClaw.status === "ready" ? "Ready" : "Unavailable")}</p>
          <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{preview.nativeOpenClaw.preflightCommand}</p>
        </div>
      ) : null}
      {preview.packageActions.length > 0 ? (
        <div>
          <h3 className="font-semibold">Package removal</h3>
          <ul className="mt-2 divide-y divide-border">
            {preview.packageActions.map((action) => (
              <li key={action.packageName} className="space-y-1 py-2">
                <p className="break-all font-medium">{action.packageName}</p>
                <p className="text-xs text-muted-foreground">
                  {isManualPackageAction(action) ? "Manual removal required" : action.detected ? "Detected" : "Not installed"}
                </p>
                {action.reason ? <p className="break-words text-xs text-muted-foreground">{action.reason}</p> : null}
                {action.command ? <p className="break-all font-mono text-xs text-muted-foreground">{action.command}</p> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {preview.warnings.length > 0 ? (
        <div>
          <h3 className="font-semibold">Preview notes</h3>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-xs leading-5 text-muted-foreground">
            {preview.warnings.map((warning) => <li key={warning} className="break-words">{warning}</li>)}
          </ul>
        </div>
      ) : null}
    </>
  );
}

function PathList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="font-medium">{title}</p>
      <ul className="mt-1 space-y-1 font-mono text-xs leading-5 text-muted-foreground">
        {items.map((item) => <li key={item} className="break-all">{item}</li>)}
      </ul>
    </div>
  );
}

function isManualPackageAction(action: ResetPreview["packageActions"][number]) {
  return action.required && ((action.removalMode ?? "none") === "none" || !action.detected);
}
