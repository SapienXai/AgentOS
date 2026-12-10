"use client";

import Link from "next/link";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  LoaderCircle,
  RotateCw,
  Plus,
  Settings2,
  SlidersHorizontal,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { OperatorTruthBadge } from "@/components/operations/operator-truth-indicator";
import type { OpenClawInstallSummary } from "@/components/mission-control/mission-control-shell.utils";
import type {
  AddModelsProviderId,
  MissionControlSnapshot,
  OpenClawBinarySelection,
  OpenClawCertificationScorecardReport,
  ResetTarget
} from "@/lib/agentos/contracts";
import type { GatewayNativeAuthStatus } from "@/lib/openclaw/gateway-auth";
import { presentOperatorRuntime } from "@/lib/agentos/ui/operator-runtime-projection";
import type { OpenClawCapabilityDiffReport } from "@/lib/openclaw/types";
import { isOpenClawOnboardingModelReady } from "@/lib/openclaw/readiness";
import { formatNativeChannel, type NativeUpdateUserState } from "@/lib/openclaw/update-presentation";
import { cn } from "@/lib/utils";

type SurfaceTheme = "dark" | "light";
type SnapshotStreamState = "connecting" | "live" | "retrying";
type UpdateRunState = "idle" | "running" | "success" | "error";
type GatewayControlAction = "start" | "stop" | "restart" | "doctor";
type OnboardingWizardStage = "system" | "models";

type RuntimeUpdateSummary = {
  state: NativeUpdateUserState;
  currentVersion: string | null;
  availableVersion: string | null;
  channel: string | null;
  canReview: boolean;
  reason: string;
};

export type MissionControlShellSettingsPanelProps = {
  snapshot: MissionControlSnapshot;
  surfaceTheme: SurfaceTheme;
  connectionState: SnapshotStreamState;
  gatewayDraft: string;
  workspaceRootDraft: string;
  isSavingGateway: boolean;
  isSavingWorkspaceRoot: boolean;
  isCheckingForUpdates: boolean;
  updateRunState: UpdateRunState | "unknown";
  updateCapabilityDiff: OpenClawCapabilityDiffReport | null;
  updateCertificationScorecard: OpenClawCertificationScorecardReport | null;
  selectedModelId: string;
  modelOnboardingRunState: UpdateRunState;
  gatewayControlAction: GatewayControlAction | null;
  lastCheckedAt: number | null;
  onGatewayDraftChange: (value: string) => void;
  onWorkspaceRootDraftChange: (value: string) => void;
  onSelectedModelIdChange: (value: string) => void;
  onSaveGatewaySettings: (value: string | null) => Promise<void>;
  onSaveWorkspaceRootSettings: (value: string | null) => Promise<void>;
  onCheckForUpdates: () => Promise<void>;
  onControlGateway: (action: GatewayControlAction) => Promise<void>;
  onOpenSetupWizard: (stage?: OnboardingWizardStage) => void;
  onRunModelRefresh: () => Promise<void>;
  onRunModelSetDefault: (modelId?: string) => Promise<void>;
  onOpenAddModels: (provider?: AddModelsProviderId | null) => void;
  onOpenUpdateDialog: (targetVersion?: string, mode?: "recommended" | "candidate" | "advanced") => void;
  onRollbackOpenClaw: () => void;
  onOpenResetDialog: (target: ResetTarget) => void;
  onSnapshotChange?: (snapshot: MissionControlSnapshot) => void;
  openClawBinarySelection: OpenClawBinarySelection;
  isSavingOpenClawBinary: boolean;
  onOpenClawBinarySelectionModeChange: (value: OpenClawBinarySelection["mode"]) => void;
  onOpenClawBinarySelectionPathChange: (value: string) => void;
  onSaveOpenClawBinarySettings: (value: OpenClawBinarySelection) => Promise<void>;
  installSummary: OpenClawInstallSummary;
};

export function MissionControlShellSettingsPanel({
  snapshot,
  surfaceTheme,
  connectionState,
  panelId,
  onOpenSetupWizard,
  onOpenAddModels
}: MissionControlShellSettingsPanelProps & { panelId: string }) {
  const [update, setUpdate] = useState<RuntimeUpdateSummary | null>(null);
  const [updateError, setUpdateError] = useState(false);
  const [updateCheck, setUpdateCheck] = useState(0);
  const [gatewayAuthStatus, setGatewayAuthStatus] = useState<GatewayNativeAuthStatus | null>(null);
  const [gatewayAuthError, setGatewayAuthError] = useState<string | null>(null);
  const [isCheckingGatewayAuth, setIsCheckingGatewayAuth] = useState(false);
  const [isRepairingGatewayAccess, setIsRepairingGatewayAccess] = useState(false);
  const isOpenClawReady = isOpenClawOnboardingModelReady(snapshot);
  const defaultModel =
    snapshot.diagnostics.modelReadiness.resolvedDefaultModel ||
    snapshot.diagnostics.modelReadiness.defaultModel ||
    "Not selected";
  const hasAuthIssue = Boolean(
    gatewayAuthStatus &&
      !gatewayAuthStatus.native.ok &&
      (gatewayAuthStatus.native.kind === "auth" || gatewayAuthStatus.native.kind === "scope-limited")
  );
  const operatorRuntime = presentOperatorRuntime(snapshot, { connectionState });

  useEffect(() => {
    const controller = new AbortController();
    const query = updateCheck ? "view=update-summary&probe=1" : "view=update-summary";
    void fetch(`/api/openclaw/native-doctor?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Update status unavailable");
        const next = await response.json() as RuntimeUpdateSummary;
        if (!controller.signal.aborted) setUpdate(next);
      })
      .catch(() => {
        if (!controller.signal.aborted) setUpdateError(true);
      });
    return () => controller.abort();
  }, [updateCheck]);

  const refreshGatewayAuthStatus = useCallback(async () => {
    setIsCheckingGatewayAuth(true);
    setGatewayAuthError(null);

    try {
      setGatewayAuthStatus(await fetchGatewayAuthStatus());
    } catch (error) {
      setGatewayAuthError(error instanceof Error ? error.message : "Unable to check Gateway auth status.");
    } finally {
      setIsCheckingGatewayAuth(false);
    }
  }, []);

  useEffect(() => {
    void refreshGatewayAuthStatus();
  }, [refreshGatewayAuthStatus]);

  const repairGatewayAccess = async () => {
    setIsRepairingGatewayAccess(true);
    setGatewayAuthError(null);

    try {
      const response = await fetch("/api/settings/gateway", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ action: "repairDeviceAccess" })
      });

      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(result?.error || "Gateway access could not be repaired.");
      }

      const result = (await response.json()) as { authStatus: GatewayNativeAuthStatus };
      setGatewayAuthStatus(result.authStatus);
    } catch (error) {
      setGatewayAuthError(error instanceof Error ? error.message : "Unable to repair Gateway access.");
    } finally {
      setIsRepairingGatewayAccess(false);
    }
  };

  return (
    <section
      id={panelId}
      aria-label="Runtime settings"
      className={cn(
        "absolute right-0 top-14 z-50 w-[min(22rem,calc(100vw-2rem))] max-h-[calc(100dvh-7rem)] overflow-y-auto overscroll-contain rounded-[24px] border p-4 shadow-[0_24px_68px_rgba(40,28,20,0.22)] backdrop-blur-2xl motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:duration-150",
        surfaceTheme === "light"
          ? "border-[#dfcfc2] bg-[#fffaf3]/96 text-[#2b211c]"
          : "border-white/[0.10] bg-[#0c131e]/98 text-slate-100 shadow-[0_28px_80px_rgba(0,0,0,0.48)]"
      )}
    >
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h2 className="font-display text-base font-semibold tracking-tight">Runtime settings</h2>
        <OperatorTruthBadge projection={operatorRuntime} surfaceTheme={surfaceTheme} compact />
      </div>

      <RuntimeUpdateItem update={update} failed={updateError} surfaceTheme={surfaceTheme} onRetry={() => {
        setUpdate(null);
        setUpdateError(false);
        setUpdateCheck((check) => check + 1);
      }} />

      <div className={cn("mt-3 grid divide-y rounded-xl border px-2", menuPanelClassName(surfaceTheme), surfaceTheme === "light" ? "divide-[#e6d7c9]" : "divide-white/[0.08]")}>
        <QuickRow
          surfaceTheme={surfaceTheme}
          icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
          label="Default model"
          value={defaultModel}
          wrapValue
          action={
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => onOpenAddModels(null)}
              className={quickButtonClassName(surfaceTheme)}
            >
              <Plus aria-hidden="true" className="h-3 w-3" />
              Models
            </Button>
          }
        />
        <QuickRow
          surfaceTheme={surfaceTheme}
          icon={isOpenClawReady ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
          label="Setup"
          value={isOpenClawReady ? "Ready" : "Needs setup"}
          action={
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => onOpenSetupWizard(isOpenClawReady ? "system" : undefined)}
              className={quickButtonClassName(surfaceTheme)}
            >
              Open
            </Button>
          }
        />
      </div>

      {hasAuthIssue || gatewayAuthError ? (
        <div
          className={cn(
            "mt-2.5 rounded-[18px] border p-2.5",
            surfaceTheme === "light"
              ? "border-amber-300/70 bg-amber-50/80 text-amber-950"
              : "border-amber-300/20 bg-amber-300/10 text-amber-100"
          )}
        >
          <div className="flex items-start gap-2.5">
            <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium">Gateway auth needs attention</p>
              <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 opacity-80">
                {gatewayAuthError ||
                  gatewayAuthStatus?.native.issue ||
                  "Native Gateway auth is not ready. Open Settings to repair access."}
              </p>
            </div>
          </div>
          <div className="mt-2.5 flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void refreshGatewayAuthStatus()}
              disabled={isCheckingGatewayAuth || isRepairingGatewayAccess}
              className={quickButtonClassName(surfaceTheme)}
            >
              {isCheckingGatewayAuth ? <LoaderCircle className="h-3 w-3 animate-spin" /> : null}
              Test
            </Button>
            {gatewayAuthStatus?.native.kind === "scope-limited" ? (
              <Button
                type="button"
                size="sm"
                onClick={() => void repairGatewayAccess()}
                disabled={isCheckingGatewayAuth || isRepairingGatewayAccess}
                className="rounded-full bg-emerald-600 px-2.5 text-[11px] text-white hover:bg-emerald-500"
              >
                {isRepairingGatewayAccess ? <LoaderCircle className="h-3 w-3 animate-spin" /> : null}
                Repair
              </Button>
            ) : null}
            <Button asChild size="sm" variant="secondary" className={quickButtonClassName(surfaceTheme)}>
              <Link href="/settings#gateway">Open settings</Link>
            </Button>
          </div>
        </div>
      ) : null}

      <div className={cn("mt-2.5 grid grid-cols-2 gap-1.5 border-t pt-2.5", dividerClassName(surfaceTheme))}>
        <Button asChild variant="secondary" className={footerButtonClassName(surfaceTheme)}>
          <Link href="/settings">
            <Settings2 className="h-3.5 w-3.5" />
            Control Center
          </Link>
        </Button>
        <Button asChild variant="secondary" className={footerButtonClassName(surfaceTheme)}>
          <Link href="/settings#diagnostics">
            <AlertTriangle className="h-3.5 w-3.5" />
            Diagnostics
          </Link>
        </Button>
      </div>
    </section>
  );
}

function RuntimeUpdateItem({ update, failed, surfaceTheme, onRetry }: {
  update: RuntimeUpdateSummary | null;
  failed: boolean;
  surfaceTheme: SurfaceTheme;
  onRetry: () => void;
}) {
  const checking = !update && !failed;
  const running = update?.state === "running";
  const available = (update?.state === "available-uncertified" || update?.state === "available-certified" || update?.state === "held") &&
    Boolean(update.availableVersion);
  const current = update?.state === "up-to-date" && Boolean(update.currentVersion);
  const title = checking ? "Checking for updates…" : running ? "Update in progress"
    : available ? "Update available" : current ? "OpenClaw is up to date" : "Update status unavailable";
  const detail = checking || current || running || available ? null
    : update?.reason || "Couldn’t reach OpenClaw. Try checking again.";
  const channel = update?.channel ? formatNativeChannel(update.channel) : null;
  const action = running ? "View progress" : available ? update?.canReview ? "Review update" : "View update"
    : current ? "Manage updates" : "Open Updates";
  const Icon = checking || running ? LoaderCircle : current ? CheckCircle2 : ArrowDownToLine;

  return (
    <div className={cn(
      "rounded-2xl border p-3.5",
      available ? "border-[hsl(var(--agentos-operational-accent)/0.32)] bg-[linear-gradient(140deg,hsl(var(--agentos-operational-accent)/0.13),hsl(var(--agentos-operational-accent)/0.035))]"
        : menuPanelClassName(surfaceTheme)
    )}>
      <div className="flex min-w-0 items-start gap-3">
        <span aria-hidden="true" className={cn(
          "grid size-9 shrink-0 place-items-center rounded-xl",
          available ? "bg-[hsl(var(--agentos-operational-accent)/0.16)] text-[hsl(var(--agentos-operational-accent))]"
            : surfaceTheme === "light" ? "bg-black/5 text-[#685449]" : "bg-white/[0.07] text-slate-300"
        )}>
          <Icon className={cn("size-[18px]", (checking || running) && "motion-safe:animate-spin")} />
        </span>
        <div className="min-w-0 flex-1" role="status" aria-atomic="true">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
            <p className={cn("text-xs font-medium", mutedTextClassName(surfaceTheme))}>OpenClaw updates</p>
            {channel && <span className={cn("text-[11px]", mutedTextClassName(surfaceTheme))}>{channel}</span>}
          </div>
          <p className="mt-0.5 text-base font-semibold leading-tight tracking-tight">{title}</p>
          {detail && <p className={cn("mt-1 break-words text-xs leading-4", mutedTextClassName(surfaceTheme))}>{detail}</p>}
        </div>
      </div>

      {update?.currentVersion && (
        <div className={cn("mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs tabular-nums", mutedTextClassName(surfaceTheme))}>
          <span><span className="sr-only">Running version </span>v{update.currentVersion}</span>
          {available && <>
            <ArrowRight aria-hidden="true" className="size-3.5" />
            <span className="font-semibold text-foreground"><span className="sr-only">Available version </span>v{update.availableVersion}</span>
          </>}
        </div>
      )}

      {!checking && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Link href="/updates" className={cn(
            "group inline-flex min-h-10 flex-1 items-center justify-between gap-2 rounded-xl border px-3 text-xs font-semibold outline-none transition-[background-color,filter] focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
            available ? cn(
              "border-transparent bg-[hsl(var(--agentos-operational-accent))]",
              surfaceTheme === "light" ? "text-white hover:brightness-95" : "text-slate-950 hover:brightness-110"
            ) : surfaceTheme === "light" ? "border-black/10 hover:bg-black/5" : "border-white/10 hover:bg-white/[0.08]"
          )}>
            {action}
            <ArrowRight aria-hidden="true" className="size-3.5 motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5" />
          </Link>
          {!running && !available && !current && (
            <Button type="button" variant="ghost" size="sm" onClick={onRetry} className="min-h-10 gap-1.5 rounded-xl px-2 text-xs">
              <RotateCw aria-hidden="true" className="size-3.5" />
              Check again
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function QuickRow({
  surfaceTheme,
  icon,
  label,
  value,
  action,
  wrapValue = false
}: {
  surfaceTheme: SurfaceTheme;
  icon: ReactNode;
  label: string;
  value: string;
  action?: ReactNode;
  wrapValue?: boolean;
}) {
  return (
    <div className="flex min-h-16 items-center gap-2.5 px-1.5 py-2">
      <span
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border",
          surfaceTheme === "light"
            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
            : "border-cyan-300/15 bg-cyan-300/10 text-cyan-200"
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className={cn("text-xs font-medium", mutedTextClassName(surfaceTheme))}>{label}</p>
        <p
          className={cn(
            "mt-0.5 text-xs font-semibold",
            wrapValue ? "break-words leading-4" : "truncate"
          )}
          title={value}
        >
          {value}
        </p>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

async function fetchGatewayAuthStatus() {
  const response = await fetch("/api/settings/gateway", {
    method: "GET",
    cache: "no-store"
  });

  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(result?.error || "Unable to check Gateway auth status.");
  }

  const result = (await response.json()) as { authStatus: GatewayNativeAuthStatus };
  return result.authStatus;
}

function menuPanelClassName(surfaceTheme: SurfaceTheme) {
  return surfaceTheme === "light"
    ? "border-[#e5d7c9] bg-[#fffaf4]/86 shadow-[0_18px_48px_rgba(119,91,70,0.08)]"
    : "border-white/[0.08] bg-[#0d1624]/96";
}

function mutedTextClassName(surfaceTheme: SurfaceTheme) {
  return surfaceTheme === "light" ? "text-[#756153]" : "text-slate-400";
}

function dividerClassName(surfaceTheme: SurfaceTheme) {
  return surfaceTheme === "light" ? "border-[#e6d7c9]" : "border-white/[0.08]";
}

function quickButtonClassName(surfaceTheme: SurfaceTheme) {
  return cn(
    "h-8 rounded-full px-3 text-xs",
    surfaceTheme === "light"
      ? "border-[#dcc9bb] bg-[#fffaf3] text-[#5d493b] hover:bg-[#f3e7dc]"
      : "border-white/10 bg-[#121d2d] text-slate-200 hover:bg-[#182538]"
  );
}

function footerButtonClassName(surfaceTheme: SurfaceTheme) {
  return cn(
    "h-10 rounded-full text-xs",
    surfaceTheme === "light"
      ? "border-[#dcc9bb] bg-[#fffaf3] text-[#4d3c32] hover:bg-[#f3e7dc]"
      : "border-white/10 bg-[#121d2d] text-slate-200 hover:bg-[#182538]"
  );
}
