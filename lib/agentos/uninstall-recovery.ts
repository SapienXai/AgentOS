import type { ResetStreamPhase } from "@/lib/agentos/contracts";

export type UninstallCheckpoint = "unverified" | "openclaw-cleared" | "workspaces-cleared" | "local-data-cleared";
export type UninstallRecovery = {
  outcome: "interrupted" | "partial" | "package-pending";
  checkpoint: UninstallCheckpoint;
  setupAvailable: boolean;
};

export const uninstallAccessRequired = "Owner access is required to review this uninstall.";

const storageKey = "agentos-full-uninstall-recovery:v1";
const outcomes = new Set(["interrupted", "partial", "package-pending"]);
const checkpoints = new Set(["unverified", "openclaw-cleared", "workspaces-cleared", "local-data-cleared"]);

export function uninstallCheckpointForPhase(phase: ResetStreamPhase): UninstallCheckpoint | undefined {
  switch (phase) {
    case "agentos-workspaces":
      return "openclaw-cleared";
    case "agentos-state":
      return "workspaces-cleared";
    case "package-removal":
    case "refreshing":
      return "local-data-cleared";
  }
}

export function readUninstallRecovery(): UninstallRecovery | null {
  try {
    const stored = JSON.parse(window.localStorage.getItem(storageKey) ?? "null") as UninstallRecovery | null;
    return stored && outcomes.has(stored.outcome) && checkpoints.has(stored.checkpoint) &&
      typeof stored.setupAvailable === "boolean" && (!stored.setupAvailable || stored.checkpoint === "local-data-cleared")
      ? stored : null;
  } catch {
    return null;
  }
}

export function writeUninstallRecovery(recovery: UninstallRecovery | null) {
  try {
    if (recovery) window.localStorage.setItem(storageKey, JSON.stringify(recovery));
    else window.localStorage.removeItem(storageKey);
  } catch {
    // Recovery remains visible in the current view when browser storage is disabled.
  }
}
