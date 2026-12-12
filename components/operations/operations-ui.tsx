"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSurfaceTheme } from "@/components/ui/surface-theme-provider";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import type { LucideIcon } from "lucide-react";
import {
  ChevronDown,
  Clock3,
  LayoutGrid,
  List,
  Moon,
  MoreHorizontal,
  Search,
  SlidersHorizontal,
  SunMedium
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RuntimeIssueIndicator } from "@/components/runtime/runtime-inbox";
import type { AgentOsStatusTone, AgentOsSurfaceTheme } from "@/components/ui/design-system";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import { cn } from "@/lib/utils";

export type StatusTone = AgentOsStatusTone;
export type OperationsSurfaceTheme = AgentOsSurfaceTheme;

export const pageSurface =
  "border border-[hsl(var(--agentos-border-default))] bg-[hsl(var(--agentos-surface-panel)/0.95)] text-card-foreground shadow-card backdrop-blur-xl";

const toneStyles: Record<StatusTone, string> = {
  success: "border-[hsl(var(--status-success)/0.25)] bg-[hsl(var(--status-success)/0.10)] text-[hsl(var(--status-success-foreground))]",
  info: "border-primary/25 bg-primary/10 text-primary",
  warning: "border-[hsl(var(--status-warning)/0.25)] bg-[hsl(var(--status-warning)/0.10)] text-[hsl(var(--status-warning-foreground))]",
  danger: "border-[hsl(var(--status-danger)/0.28)] bg-[hsl(var(--status-danger)/0.10)] text-[hsl(var(--status-danger-foreground))]",
  muted: "border-border bg-muted text-muted-foreground",
  purple: "border-[hsl(var(--agentos-operational-accent)/0.25)] bg-[hsl(var(--agentos-operational-accent)/0.10)] text-[hsl(var(--status-purple-foreground))]"
};

const dotStyles: Record<StatusTone, string> = {
  success: "bg-[hsl(var(--status-success))]",
  info: "bg-primary",
  warning: "bg-[hsl(var(--status-warning))]",
  danger: "bg-[hsl(var(--status-danger))]",
  muted: "bg-[hsl(var(--status-muted))]",
  purple: "bg-[hsl(var(--agentos-operational-accent))]"
};

const iconToneStyles: Record<StatusTone, string> = {
  success: "border-[hsl(var(--status-success)/0.20)] bg-[hsl(var(--status-success)/0.10)] text-[hsl(var(--status-success-foreground))]",
  info: "border-primary/20 bg-primary/10 text-primary",
  warning: "border-[hsl(var(--status-warning)/0.20)] bg-[hsl(var(--status-warning)/0.10)] text-[hsl(var(--status-warning-foreground))]",
  danger: "border-[hsl(var(--status-danger)/0.22)] bg-[hsl(var(--status-danger)/0.10)] text-[hsl(var(--status-danger-foreground))]",
  muted: "border-border bg-muted text-muted-foreground",
  purple: "border-[hsl(var(--agentos-operational-accent)/0.20)] bg-[hsl(var(--agentos-operational-accent)/0.10)] text-[hsl(var(--status-purple-foreground))]"
};

export function OperationsTopBar({
  overview,
  snapshot,
  connectionState,
  surfaceTheme,
  onRefresh,
  onToggleTheme,
  onSnapshotChange,
  compact = false,
  activeWorkspaceName = null
}: {
  snapshot: MissionControlSnapshot;
  connectionState: "connecting" | "live" | "retrying";
  surfaceTheme: OperationsSurfaceTheme;
  onRefresh: () => void;
  onToggleTheme: () => void;
  onSnapshotChange?: (snapshot: MissionControlSnapshot) => void;
  compact?: boolean;
  overview?: ReactNode;
  activeWorkspaceId?: string | null;
  activeWorkspaceName?: string | null;
}) {
  const ThemeIcon = surfaceTheme === "light" ? SunMedium : Moon;

  return (
    <div className={cn("flex items-center text-xs text-muted-foreground", compact ? "gap-1" : "gap-2")}>
      {!compact && <span className="mr-auto truncate text-sm font-medium text-foreground">{activeWorkspaceName ?? "All workspaces"}</span>}
      {connectionState === "retrying" ? <span role="status" className="max-sm:sr-only">Reconnecting…</span> : null}
      {overview}
      <RuntimeIssueIndicator
        workforce
        snapshot={snapshot}
        surfaceTheme={surfaceTheme}
        onSnapshotChange={onSnapshotChange}
        onRefresh={onRefresh}
      />
      {!compact ? (
        <>
          <IconButton ariaLabel="Refresh status" icon={Clock3} surfaceTheme={surfaceTheme} onClick={onRefresh} />
          <IconButton
            ariaLabel={surfaceTheme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            icon={ThemeIcon}
            surfaceTheme={surfaceTheme}
            active={surfaceTheme === "light"}
            onClick={onToggleTheme}
          />
        </>
      ) : null}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  icon,
  primaryAction,
  secondaryAction,
  actions,
  children
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  surfaceTheme?: OperationsSurfaceTheme;
  primaryAction?: { label: string; icon?: LucideIcon; onClick?: () => void; disabled?: boolean; title?: string };
  secondaryAction?: { label: string; icon?: LucideIcon; onClick?: () => void };
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const PrimaryIcon = primaryAction?.icon;
  const SecondaryIcon = secondaryAction?.icon;

  return (
    <header className="border-b border-border pb-4 pt-1 sm:pt-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          {icon}
          <div className="min-w-0">
            <h1 className="workforce-heading font-display font-semibold text-foreground">{title}</h1>
            {subtitle ? <p className="mt-1.5 max-w-3xl text-sm leading-6 text-muted-foreground">{subtitle}</p> : null}
          </div>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 [&>button]:flex-1 sm:w-auto sm:[&>button]:flex-none">
          {actions ?? (
            <>
              {secondaryAction ? (
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-11 flex-1 rounded-xl px-3 text-xs sm:h-8 sm:flex-none sm:rounded-lg"
                  onClick={secondaryAction.onClick}
                >
                  {SecondaryIcon ? <SecondaryIcon className="mr-1.5 h-3.5 w-3.5" /> : null}
                  {secondaryAction.label}
                </Button>
              ) : null}
              {primaryAction ? (
                <Button
                  size="sm"
                  className="h-11 flex-1 rounded-xl px-3 text-xs sm:h-8 sm:flex-none sm:rounded-lg"
                  onClick={primaryAction.onClick}
                  disabled={primaryAction.disabled}
                  title={primaryAction.title}
                >
                  {PrimaryIcon ? <PrimaryIcon className="mr-1.5 h-3.5 w-3.5" /> : null}
                  {primaryAction.label}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>
      {children ? <div className="mt-4">{children}</div> : null}
    </header>
  );
}

export function StatCard({
  label,
  value,
  detail,
  icon: Icon,
  tone = "info"
}: {
  label: string;
  value: string;
  detail: string;
  icon: LucideIcon;
  tone?: StatusTone;
}) {
  return (
    <div className={cn("flex min-h-[84px] items-center gap-2 rounded-xl p-2.5 sm:min-h-[72px] sm:gap-3 sm:rounded-lg sm:p-3", pageSurface)}>
      <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border shadow-sm", iconToneStyles[tone])}>
        <Icon className="h-4 w-4" />
      </span>
      <span className="min-w-0">
        <span className="block text-[0.55rem] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
          {label}
        </span>
        <span className="mt-1 block truncate text-[1.05rem] font-semibold leading-none text-foreground">{value}</span>
        <span className="mt-1 hidden truncate text-[0.63rem] text-muted-foreground sm:block">{detail}</span>
      </span>
    </div>
  );
}

export function StatGrid({ children, columns = 5 }: { children: ReactNode; columns?: 3 | 4 | 5 | 6 }) {
  const columnsClass =
    columns === 6
      ? "xl:grid-cols-6"
      : columns === 3
        ? "xl:grid-cols-3"
      : columns === 4
        ? "xl:grid-cols-4"
        : "xl:grid-cols-5";

  return <div className={cn("grid grid-cols-2 gap-2.5 lg:grid-cols-3", columnsClass)}>{children}</div>;
}

export function SearchToolbar({
  search,
  onSearchChange,
  searchPlaceholder,
  children,
  right
}: {
  search: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  children?: ReactNode;
  right?: ReactNode;
  surfaceTheme?: OperationsSurfaceTheme;
}) {
  return (
    <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            aria-label={searchPlaceholder}
            type="search"
            placeholder={searchPlaceholder}
            className="h-11 rounded-xl bg-card/80 pl-8 pr-3 text-base sm:h-9 sm:rounded-lg sm:text-sm"
          />
        </div>
        {children ? <div className="flex max-w-full items-center gap-2 overflow-x-auto pb-1 sm:overflow-visible sm:pb-0">{children}</div> : null}
      </div>
      {right ? <div className="flex items-center justify-end gap-2">{right}</div> : null}
    </div>
  );
}

export function useInspectorSelection(title: string, select: (id: string) => void) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia("(min-width: 1280px)");
    const dismiss = () => { if (desktop.matches) setOpen(false); };
    desktop.addEventListener("change", dismiss);
    return () => desktop.removeEventListener("change", dismiss);
  }, [open]);
  return {
    title, open, setOpen, trigger,
    inspect(id: string) {
      select(id);
      if (window.matchMedia("(min-width: 1280px)").matches) return;
      trigger.current = document.activeElement as HTMLElement | null;
      setOpen(true);
    }
  };
}

export function OperationsPageLayout({ main, inspector, reserveInspector = false, mobileDetails }: {
  main: ReactNode;
  inspector: ReactNode;
  reserveInspector?: boolean;
  mobileDetails?: ReturnType<typeof useInspectorSelection>;
}) {
  const { surfaceTheme } = useSurfaceTheme();
  return (
    <div className={cn("grid gap-3", inspector || reserveInspector ? "xl:grid-cols-[minmax(0,1fr)_320px]" : "xl:grid-cols-1")}>
      <div className="flex min-w-0 flex-col gap-3">{main}</div>
      {mobileDetails?.open && inspector ? (
        <MissionControlDialogShell open surfaceTheme={surfaceTheme} title={mobileDetails.title} description="Review the selected item in this workspace." variant="quiet"
          onOpenChange={mobileDetails.setOpen} onCloseAutoFocus={event => {
            event.preventDefault();
            mobileDetails.trigger.current?.focus({ preventScroll: true });
          }}
          contentClassName="sm:h-auto sm:max-h-[90dvh] sm:max-w-xl"
          bodyClassName="mobile-inspector">
          {inspector}
        </MissionControlDialogShell>
      ) : inspector}
    </div>
  );
}

export function ToolbarButton({
  icon: Icon = SlidersHorizontal,
  label,
  chevron,
  active,
  onClick,
  disabled,
  title
}: {
  icon?: LucideIcon;
  label: string;
  chevron?: boolean;
  active?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  surfaceTheme?: OperationsSurfaceTheme;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-[0.74rem] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:h-8 sm:rounded-lg sm:px-2.5",
        disabled
          ? "cursor-not-allowed border-border bg-muted/75 text-muted-foreground/60"
          : active
            ? "border-primary/30 bg-primary/10 text-primary shadow-[0_0_0_1px_hsl(var(--primary)/0.06)]"
            : "border-border bg-card/75 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
      {chevron ? <ChevronDown className="h-3 w-3 text-muted-foreground" /> : null}
    </button>
  );
}

export function ViewToggle({
  value,
  onChange,
  labels = ["Grid", "List"]
}: {
  value: "grid" | "list" | "board";
  onChange: (value: "grid" | "list") => void;
  labels?: [string, string];
  surfaceTheme?: OperationsSurfaceTheme;
}) {
  return (
    <div
      className="inline-flex h-11 items-center rounded-xl border border-border bg-card/75 p-0.5 sm:h-8 sm:rounded-lg"
    >
      <button
        type="button"
        aria-label={labels[0]}
        onClick={() => onChange("grid")}
        className={cn(
          "inline-flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground sm:h-6 sm:w-6 sm:rounded-md",
          (value === "grid" || value === "board") && "bg-primary/10 text-primary"
        )}
      >
        <LayoutGrid className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={labels[1]}
        onClick={() => onChange("list")}
        className={cn(
          "inline-flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground sm:h-6 sm:w-6 sm:rounded-md",
          value === "list" && "bg-primary/10 text-primary"
        )}
      >
        <List className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function FilterChip({
  label,
  count,
  active,
  tone = "info",
  onClick
}: {
  label: string;
  count?: number;
  active: boolean;
  tone?: StatusTone;
  onClick: () => void;
  surfaceTheme?: OperationsSurfaceTheme;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 text-[0.72rem] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:min-h-7 sm:rounded-lg sm:px-2.5",
        active ? toneStyles[tone] : "border-border bg-card/75 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      )}
    >
      {label}
      {typeof count === "number" ? (
        <span
          className="rounded-full bg-muted px-1.5 py-0.5 text-[0.58rem] text-muted-foreground"
        >
          {count}
        </span>
      ) : null}
    </button>
  );
}

export function SectionCard({
  title,
  action,
  children,
  className
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-lg", pageSurface, className)}>
      {title || action ? (
        <div className="flex min-h-10 items-center justify-between gap-2 border-b border-border px-3 py-2">
          {title ? <h2 className="text-[0.82rem] font-semibold text-foreground">{title}</h2> : <span />}
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function InspectorPanelFrame({
  title,
  onClose,
  children,
  className
}: {
  title?: string;
  onClose?: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <aside
      className={cn(
        "sticky top-4 hidden max-h-[calc(100dvh-32px)] min-h-[calc(100dvh-32px)] overflow-hidden rounded-lg xl:block",
        pageSurface,
        className
      )}
    >
      {title ? (
        <div className="flex h-10 items-center justify-between border-b border-border px-3">
          <h2 className="text-xs font-semibold text-foreground">{title}</h2>
          {onClose ? <IconButton ariaLabel="Close details" icon={MoreHorizontal} onClick={onClose} /> : null}
        </div>
      ) : null}
      <div className="h-full overflow-y-auto p-3">{children}</div>
    </aside>
  );
}

export function StatusBadge({
  label,
  tone = "muted",
  dot = true,
  className
}: {
  label: string;
  tone?: StatusTone;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-1.5 py-0.5 text-xs font-medium",
        toneStyles[tone],
        className
      )}
    >
      {dot ? <span className={cn("h-1.5 w-1.5 rounded-full", dotStyles[tone])} /> : null}
      {label}
    </span>
  );
}

export function EntityIcon({
  icon: Icon,
  label,
  tone = "info",
  size = "md"
}: {
  icon?: LucideIcon;
  label: string;
  tone?: StatusTone;
  size?: "sm" | "md" | "lg";
}) {
  const sizeClass = size === "lg" ? "h-12 w-12 rounded-[14px]" : size === "sm" ? "h-7 w-7 rounded-[9px]" : "h-10 w-10 rounded-[12px]";
  const textClass = size === "lg" ? "text-lg" : size === "sm" ? "text-xs" : "text-base";

  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center border shadow-lg",
        sizeClass,
        iconToneStyles[tone]
      )}
    >
      {Icon ? <Icon className={cn(size === "lg" ? "h-6 w-6" : size === "sm" ? "h-3.5 w-3.5" : "h-5 w-5")} /> : (
        <span className={cn("font-semibold uppercase", textClass)}>{label.slice(0, 1)}</span>
      )}
    </span>
  );
}

export function KeyValue({ label, value, action }: { label: string; value: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-2 border-b border-border py-2 last:border-b-0">
      <span className="text-[0.58rem] font-semibold uppercase tracking-[0.16em] text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right text-[0.74rem] font-medium text-foreground">
        {value}
        {action ? <span className="ml-2">{action}</span> : null}
      </span>
    </div>
  );
}

export function ProgressBar({
  value,
  tone = "info",
  className
}: {
  value: number;
  tone?: StatusTone;
  className?: string;
}) {
  const fillClass: Record<StatusTone, string> = {
    success: "bg-emerald-400",
    info: "bg-primary",
    warning: "bg-amber-300",
    danger: "bg-[hsl(var(--status-danger))]",
    muted: "bg-slate-400",
    purple: "bg-[hsl(var(--agentos-operational-accent))]"
  };

  return (
    <div className={cn("h-1.5 overflow-hidden rounded-full bg-muted", className)}>
      <div className={cn("h-full rounded-full", fillClass[tone])} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function IconButton({
  ariaLabel,
  icon: Icon,
  active,
  dot,
  onClick,
  disabled,
  title
}: {
  ariaLabel: string;
  icon: LucideIcon;
  active?: boolean;
  dot?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  surfaceTheme?: OperationsSurfaceTheme;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        "relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:h-8 sm:w-8 sm:rounded-lg",
        disabled
          ? "cursor-not-allowed border-border bg-muted/75 text-muted-foreground/60"
          : active
            ? "border-primary/30 bg-primary/10 text-primary"
            : "border-border bg-card/75 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {dot ? <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[hsl(var(--status-success))]" /> : null}
    </button>
  );
}

export function MoreButton({ onClick, title = "More actions require backend support." }: { onClick?: () => void; title?: string }) {
  return <IconButton ariaLabel="More actions" icon={MoreHorizontal} onClick={onClick} disabled={!onClick} title={title} />;
}

export function EmptyState({
  title,
  description
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="flex min-h-[170px] flex-col items-center justify-center rounded-lg border border-dashed border-border bg-muted/50 p-6 text-center">
      <p className="text-xs font-semibold text-foreground">{title}</p>
      <p className="mt-2 max-w-md text-xs leading-5 text-muted-foreground">{description}</p>
    </div>
  );
}

export function MiniBadge({ children }: { children: ReactNode }) {
  return <Badge variant="muted" className="px-1.5 py-0 text-[0.56rem] tracking-normal">{children}</Badge>;
}
