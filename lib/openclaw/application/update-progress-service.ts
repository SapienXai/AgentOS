import "server-only";

import { getNativeDoctorSnapshot, verifyCompletedUpdateState } from "./native-doctor-service";
import type { NativeDoctorSnapshot, NativeDoctorVerification, NativeUpdateRunProjection } from "./native-doctor-service";
import { getOpenClawCapabilityMatrix } from "./capability-matrix-service";
import type { OpenClawCapabilityMatrix } from "@/lib/openclaw/types";

export type OwnerUpdateActivity = {
  targetVersion: string;
  startedAtMs: number;
  updatedAtMs: number;
  phase: "package" | "preflight" | "backup" | "confirming" | "handoff";
};

export type OpenClawUpdateProgress = {
  observedAt: string;
  connected: boolean;
  currentVersion: string | null;
  run: NativeUpdateRunProjection | null;
  verification: NativeDoctorVerification;
  ownerActivity?: OwnerUpdateActivity | null;
};

// Only the owner sees this in-flight request's preparation. OpenClaw owns the durable run.
const activityStore = globalThis as typeof globalThis & {
  agentOsOwnerUpdateActivity?: { actorId: string; value: OwnerUpdateActivity };
  agentOsOwnerUpdateListeners?: Set<(actorId: string) => void>;
};
const activityListeners = activityStore.agentOsOwnerUpdateListeners ??= new Set();

export function getOwnerUpdateActivity(actorId: string | undefined) {
  const entry = activityStore.agentOsOwnerUpdateActivity;
  return entry && entry.actorId === actorId ? entry.value : null;
}

export function subscribeOwnerUpdateActivity(actorId: string, onChange: () => void) {
  const listener = (ownerId: string) => { if (actorId === ownerId) onChange(); };
  activityListeners.add(listener);
  return () => activityListeners.delete(listener);
}

export function trackOwnerUpdateActivity(actorId: string, targetVersion: string) {
  const startedAtMs = Date.now();
  const entry: NonNullable<typeof activityStore.agentOsOwnerUpdateActivity> = {
    actorId, value: { targetVersion, startedAtMs, updatedAtMs: startedAtMs, phase: "package" }
  };
  activityStore.agentOsOwnerUpdateActivity = entry;
  const notify = () => activityListeners.forEach((listener) => listener(actorId));
  notify();
  return {
    report(phase: OwnerUpdateActivity["phase"]) {
      entry.value = { ...entry.value, phase, updatedAtMs: Date.now() };
      notify();
    },
    close() {
      if (activityStore.agentOsOwnerUpdateActivity !== entry) return;
      delete activityStore.agentOsOwnerUpdateActivity;
      notify();
    }
  };
}

export function projectUpdateProgress(snapshot: NativeDoctorSnapshot, matrix: OpenClawCapabilityMatrix | null): OpenClawUpdateProgress {
  const run = snapshot.update.activeRun ?? snapshot.update.lastRun ?? null;
  return {
    observedAt: snapshot.generatedAt,
    connected: snapshot.identity.authenticated === true && snapshot.status.readStatus === "available" && snapshot.runtime.reachable === true,
    currentVersion: snapshot.status.runtimeVersion || snapshot.status.version || snapshot.update.currentVersion,
    run,
    verification: verifyCompletedUpdateState(snapshot, matrix)
  };
}

/** Read native progress without repeating registry discovery or mutation preflight. */
export async function readOpenClawUpdateProgress(actorId?: string) {
  const snapshot = await getNativeDoctorSnapshot({ discoverAvailability: false, commandOptions: { timeoutMs: 1500 } });
  const matrix = snapshot.update.lastRun?.status === "succeeded" && snapshot.runtime.status === "healthy"
    ? await getOpenClawCapabilityMatrix({ force: true }).catch(() => null)
    : null;
  return { ...projectUpdateProgress(snapshot, matrix), ownerActivity: getOwnerUpdateActivity(actorId) };
}
