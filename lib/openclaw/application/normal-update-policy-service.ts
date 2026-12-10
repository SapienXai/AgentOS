import "server-only";

import { resolveAgentOsVersion } from "@/lib/agentos/version";
import type { NativeDoctorSnapshot } from "@/lib/openclaw/application/native-doctor-service";
import { resolveNormalOpenClawUpdatePolicy } from "@/lib/openclaw/domains/normal-update-policy";
import { getOwnerRuntimeReview, isLocalOpenClawOwnerRuntime } from "@/lib/openclaw/application/owner-runtime-review";
import { compareOpenClawReleaseVersions, isOwnerRuntimeVersion, isStableOpenClawRelease } from "@/lib/openclaw/upstream/release-discovery";
import { readLatestOwnerNpmRelease } from "@/lib/openclaw/upstream/owner-npm-release";
import { getOpenClawLifecycleService } from "@/lib/openclaw/lifecycle/service";

export async function getNormalOpenClawUpdatePolicy(
  snapshot: NativeDoctorSnapshot,
  options: { refreshReview?: boolean; targetVersion?: string } = {}
) {
  const currentVersion = snapshot.status.runtimeVersion ?? snapshot.update.currentVersion;
  const [agentOsVersion, latestOfficialVersion, runtime] = await Promise.all([
    resolveAgentOsVersion(),
    readLatestOwnerNpmRelease().catch(() => null),
    snapshot.status.gatewayMode === "remote" ? null : getOpenClawLifecycleService().getStatus().catch(() => null)
  ]);
  const localOwnerExecution = isLocalOpenClawOwnerRuntime(runtime, currentVersion);
  const stableVersion = latestOfficialVersion ?? snapshot.update.latestVersion;
  const version = options.targetVersion ?? (stableVersion && isStableOpenClawRelease(stableVersion) && currentVersion &&
    compareOpenClawReleaseVersions(stableVersion, currentVersion) > 0 ? stableVersion : undefined);
  const ownerReview = isOwnerRuntimeVersion(version) ? await getOwnerRuntimeReview(version, options.refreshReview === true) : undefined;
  return {
    ...resolveNormalOpenClawUpdatePolicy({
      snapshot, agentOsVersion, ownerReview, selectedVersion: version, localOwnerExecution
    }),
    latestOfficialVersion
  };
}
