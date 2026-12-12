"use client";

import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/sonner";
import { NewMissionDialog } from "@/components/workforce/new-mission-dialog";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import type { AgentRecord } from "@/lib/agentos/contracts";
import type { AgentFilter, AgentView, FileView, IntegrationStatus, IntegrationView, ModelView, TaskView } from "@/components/operations/operations-data";
import { EntityIcon } from "@/components/operations/operations-ui";
import { cn } from "@/lib/utils";

export type IntegrationSortMode = "last-active" | "name" | "status" | "category";
export type IntegrationRuntimeOverride = Partial<Pick<
  IntegrationView,
  "status" | "statusLabel" | "statusTone" | "connectionHealth" | "lastSyncLabel" | "uptimeLabel" | "rateLimitLabel" | "errorMessage"
>> & {
  sourceMethods?: string[];
};

export const integrationStatusToneMap: Record<IntegrationStatus, IntegrationView["statusTone"]> = {
  connected: "success",
  running: "info",
  linked: "warning",
  configured: "warning",
  stopped: "warning",
  disabled: "muted",
  "pending-setup": "warning",
  failed: "danger",
  "needs-authentication": "warning",
  "missing-credentials": "warning",
  unsupported: "muted",
  unknown: "muted"
};

export function sortIntegrations(left: IntegrationView, right: IntegrationView, sort: IntegrationSortMode) {
  if (sort === "name") {
    return left.name.localeCompare(right.name);
  }

  if (sort === "status") {
    return left.statusLabel.localeCompare(right.statusLabel) || left.name.localeCompare(right.name);
  }

  if (sort === "category") {
    return left.category.localeCompare(right.category) || left.name.localeCompare(right.name);
  }

  const leftTime = left.lastActiveMs ?? 0;
  const rightTime = right.lastActiveMs ?? 0;
  return rightTime - leftTime || left.name.localeCompare(right.name);
}

export function formatIntegrationStatusLabel(status: IntegrationStatus) {
  switch (status) {
    case "connected":
      return "Connected";
    case "running":
      return "Running";
    case "linked":
      return "Linked";
    case "configured":
      return "Configured";
    case "stopped":
      return "Stopped";
    case "disabled":
      return "Disabled";
    case "pending-setup":
      return "Pending Setup";
    case "failed":
      return "Failed";
    case "needs-authentication":
      return "Needs Authentication";
    case "missing-credentials":
      return "Missing Credentials";
    case "unsupported":
      return "Unsupported";
    case "unknown":
      return "Unknown";
  }
}

export function formatIntegrationStatusFilterLabel(status: "All Statuses" | IntegrationStatus) {
  return status === "All Statuses" ? status : formatIntegrationStatusLabel(status);
}

export function formatIntegrationSortLabel(sort: IntegrationSortMode) {
  switch (sort) {
    case "last-active":
      return "Last active";
    case "name":
      return "Name";
    case "status":
      return "Status";
    case "category":
      return "Category";
  }
}

export function statusIconClassName(status: IntegrationStatus) {
  if (status === "connected") {
    return "text-[hsl(var(--status-success-foreground))]";
  }

  if (status === "failed") {
    return "text-[hsl(var(--status-danger-foreground))]";
  }

  if (status === "pending-setup" || status === "running" || status === "linked" || status === "configured" || status === "stopped" || status === "missing-credentials" || status === "needs-authentication") {
    return "text-[hsl(var(--status-warning-foreground))]";
  }

  return "text-muted-foreground";
}

export function formatManagedBy(value: IntegrationView["managedBy"]) {
  switch (value) {
    case "openclaw":
      return "OpenClaw";
    case "agentos":
      return "AgentOS";
    case "external-config":
      return "External config";
    case "unsupported":
      return "Unsupported";
  }
}

export function readClientError(error: unknown) {
  return error instanceof Error ? error.message : "Unknown integration error.";
}

export function MetricMini({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-[0.56rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{label}</p>
      <p className="mt-1 truncate text-xs font-semibold text-foreground">{value}</p>
    </div>
  );
}

export function MetricTile({
  icon: Icon,
  label,
  value,
  detail,
  tone
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  detail: string;
  tone: "info" | "success" | "purple";
}) {
  return (
    <div className="rounded-[10px] border border-border bg-muted/35 p-2.5">
      <div className="flex items-center gap-2.5">
        <EntityIcon icon={Icon} label={label} tone={tone} />
        <span className="min-w-0">
          <span className="block text-base font-semibold text-foreground">{value}</span>
          <span className="block truncate text-[0.68rem] text-muted-foreground">{label}</span>
        </span>
      </div>
      <p className="mt-1.5 text-[0.68rem] text-muted-foreground">{detail}</p>
    </div>
  );
}

export function UnsupportedPanel({
  title,
  description,
  className
}: {
  title: string;
  description: string;
  className?: string;
}) {
  return (
    <div className={cn("rounded-[12px] border border-border bg-muted/35 p-3", className)}>
      <p className="text-xs font-semibold text-foreground">{title}</p>
      <p className="mt-2 text-xs leading-5 text-muted-foreground">{description}</p>
    </div>
  );
}

export function MissionDispatchDialog({
  snapshot,
  open,
  agent,
  defaultWorkspaceId = null,
  onOpenChange,
  onSubmitted,
  executionModes
}: {
  open: boolean;
  snapshot: MissionControlSnapshot;
  agent: AgentView | null;
  defaultWorkspaceId?: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmitted: () => Promise<void>;
  executionModes?: { isolated: boolean; reason?: string };
}) {
  const router = useRouter();
  return <NewMissionDialog
    open={open}
    snapshot={snapshot}
    initialEmployee={agent?.id}
    activeWorkspaceId={agent?.source?.workspaceId ?? defaultWorkspaceId}
    allowIsolation={executionModes?.isolated}
    onOpenChange={onOpenChange}
    onSubmitted={async id => {
      toast.success("Task accepted", { action: { label: "View task", onClick: () => router.push("/missions/" + encodeURIComponent(id)) } });
      await onSubmitted();
    }}
  />;
}

export function sortAgentViews(left: AgentView, right: AgentView, sort: "last-active" | "name" | "status" | "workspace") {
  if (sort === "name") {
    return left.name.localeCompare(right.name);
  }

  if (sort === "status") {
    return left.statusLabel.localeCompare(right.statusLabel) || left.name.localeCompare(right.name);
  }

  if (sort === "workspace") {
    return left.workspaceName.localeCompare(right.workspaceName) || left.name.localeCompare(right.name);
  }

  return (right.source?.lastActiveAt ?? 0) - (left.source?.lastActiveAt ?? 0) || left.name.localeCompare(right.name);
}

export function formatAgentSortLabel(sort: "last-active" | "name" | "status" | "workspace") {
  if (sort === "last-active") {
    return "Last active";
  }

  return toTitleCase(sort);
}

export function sortTaskViews(left: TaskView, right: TaskView, sort: "updated" | "title" | "status" | "agent") {
  if (sort === "title") {
    return left.title.localeCompare(right.title);
  }

  if (sort === "status") {
    return left.statusLabel.localeCompare(right.statusLabel) || left.title.localeCompare(right.title);
  }

  if (sort === "agent") {
    return left.agentName.localeCompare(right.agentName) || left.title.localeCompare(right.title);
  }

  return (right.source?.updatedAt ?? 0) - (left.source?.updatedAt ?? 0) || left.title.localeCompare(right.title);
}

export function formatTaskSortLabel(sort: "updated" | "title" | "status" | "agent") {
  if (sort === "updated") {
    return "Last updated";
  }

  return toTitleCase(sort);
}

export function formatTaskFilterLabel(filter: "all" | TaskView["status"]) {
  if (filter === "all") {
    return "All";
  }

  if (filter === "approval") {
    return "Awaiting Approval";
  }

  return toTitleCase(filter);
}

export function resolveTaskTone(filter: "all" | TaskView["status"]) {
  if (filter === "running") {
    return "info";
  }

  if (filter === "completed") {
    return "success";
  }

  if (filter === "approval" || filter === "stalled") {
    return "warning";
  }

  if (filter === "cancelled") {
    return "danger";
  }

  return "muted";
}

export function canCancelTask(task: TaskView) {
  return Boolean(task.source && ["queued", "running", "approval", "stalled"].includes(task.status));
}

export function sortFileViews(left: FileView, right: FileView, sort: "name" | "path" | "size" | "collection") {
  if (sort === "name") {
    return left.name.localeCompare(right.name);
  }

  if (sort === "collection") {
    return left.collection.localeCompare(right.collection) || left.name.localeCompare(right.name);
  }

  if (sort === "size") {
    return (right.sizeBytes ?? -1) - (left.sizeBytes ?? -1) || left.name.localeCompare(right.name);
  }

  return left.relativePath.localeCompare(right.relativePath);
}

export function formatFileSortLabel(sort: "name" | "path" | "size" | "collection") {
  if (sort === "path") {
    return "Path";
  }

  return toTitleCase(sort);
}

export function sortModelViews(left: ModelView, right: ModelView, sort: "name" | "provider" | "status" | "role") {
  if (sort === "name") {
    return left.name.localeCompare(right.name);
  }

  if (sort === "status") {
    return left.statusLabel.localeCompare(right.statusLabel) || left.name.localeCompare(right.name);
  }

  if (sort === "role") {
    return left.role.localeCompare(right.role) || left.name.localeCompare(right.name);
  }

  return left.provider.localeCompare(right.provider) || left.name.localeCompare(right.name);
}

export function formatModelSortLabel(sort: "name" | "provider" | "status" | "role") {
  return toTitleCase(sort);
}

export function formatAgentDisplayNameFromRecord(agent: AgentRecord) {
  return agent.identityName?.trim() || agent.name || agent.id;
}

export function agentFilterLabel(filter: AgentFilter) {
  if (filter === "all") {
    return "All";
  }

  if (filter === "needs-approval") {
    return "Needs Approval";
  }

  return toTitleCase(filter);
}

export function toTitleCase(value: string) {
  return value
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(" ");
}
