import "server-only";

import { getNativeDoctorSnapshot, verifyCompletedUpdateState } from "./native-doctor-service";
import type { NativeDoctorSnapshot, NativeDoctorVerification, NativeUpdateRunProjection } from "./native-doctor-service";

export type OpenClawUpdateProgress = {
  observedAt: string;
  connected: boolean;
  currentVersion: string | null;
  run: NativeUpdateRunProjection | null;
  verification: NativeDoctorVerification;
};

export function projectUpdateProgress(snapshot: NativeDoctorSnapshot): OpenClawUpdateProgress {
  const run = snapshot.update.activeRun ?? snapshot.update.lastRun ?? null;
  return {
    observedAt: snapshot.generatedAt,
    connected: snapshot.identity.authenticated === true && snapshot.status.readStatus === "available" && snapshot.runtime.reachable === true,
    currentVersion: snapshot.status.runtimeVersion || snapshot.status.version || snapshot.update.currentVersion,
    run,
    verification: verifyCompletedUpdateState(snapshot)
  };
}

/** Observe durable OpenClaw run history on updates, reloads and reconnects. */
export async function readOpenClawUpdateProgress() {
  return projectUpdateProgress(await getNativeDoctorSnapshot({ discoverAvailability: false, commandOptions: { timeoutMs: 1500 } }));
}
