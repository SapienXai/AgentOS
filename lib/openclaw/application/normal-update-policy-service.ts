import "server-only";

import { resolveAgentOsVersion } from "@/lib/agentos/version";
import { readOpenClawCompatibilityManifestOverride } from "@/lib/openclaw/compatibility-lab/store";
import type { NativeDoctorSnapshot } from "@/lib/openclaw/application/native-doctor-service";
import {
  resolveNormalOpenClawUpdatePolicy,
  type NormalOpenClawUpdatePolicy
} from "@/lib/openclaw/domains/normal-update-policy";
import { getOwnerRuntimeReview, isLocalOpenClawOwnerRuntime } from "@/lib/openclaw/application/owner-runtime-review";
import { isOwnerRuntimeVersion } from "@/lib/openclaw/upstream/release-discovery";
import { getOpenClawLifecycleService } from "@/lib/openclaw/lifecycle/service";
import { resolveEffectiveOpenClawCompatibilityManifest } from "@/lib/openclaw/update-compatibility";

export async function getNormalOpenClawUpdatePolicy(
  snapshot: NativeDoctorSnapshot,
  options: { refreshReview?: boolean; targetVersion?: string } = {}
): Promise<NormalOpenClawUpdatePolicy> {
  const [agentOsVersion, manifestOverride] = await Promise.all([
    resolveAgentOsVersion(),
    readOpenClawCompatibilityManifestOverride()
  ]);

  const manifest = resolveEffectiveOpenClawCompatibilityManifest({ overrideManifest: manifestOverride });
  const version = options.targetVersion ?? snapshot.update.latestVersion;
  const currentVersion = snapshot.update.currentVersion ?? snapshot.status.runtimeVersion;
  const ownerReview = isOwnerRuntimeVersion(version) ? await getOwnerRuntimeReview({
    version,
    currentVersion,
    certified: manifest.recommendedVersion === version && manifest.versions.some((entry) => entry.version === version && entry.status === "certified"),
    refresh: options.refreshReview === true
  }) : undefined;
  const runtime = ownerReview?.fingerprint ? await getOpenClawLifecycleService().getStatus().catch(() => null) : null;
  return resolveNormalOpenClawUpdatePolicy({
    snapshot,
    agentOsVersion,
    manifest,
    ownerReview,
    selectedVersion: options.targetVersion,
    localOwnerExecution: isLocalOpenClawOwnerRuntime(runtime, currentVersion) && snapshot.status.gatewayMode === "local"
  });
}
