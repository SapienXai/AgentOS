import { LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST, type OpenClawCompatibilityManifest } from "@/lib/openclaw/update-compatibility";
import type { OpenClawReleaseIdentity, OpenClawRuntimeAudit } from "@/lib/openclaw/upstream/types";

const maxAuditAgeMs = 24 * 60 * 60 * 1000;

export function openClawRuntimeAuditBlocker(
  identity: OpenClawReleaseIdentity,
  audit: OpenClawRuntimeAudit,
  now = Date.now()
): string | null {
  if (identity.status !== "verified" || identity.packageVersion !== identity.version ||
      identity.tag !== `v${identity.version}` || !/^\d{4}\.\d+\.\d+$/.test(identity.version) ||
      !identity.packageIntegrity) {
    return "The exact official stable OpenClaw package identity could not be verified.";
  }
  if (audit.status === "unavailable") return audit.reason;
  const auditedAt = Date.parse(audit.auditedAt);
  if (audit.packageIntegrity !== identity.packageIntegrity ||
      !/^[0-9a-f]{64}$/.test(audit.lockSha256) || !/^\w+\/\w+$/.test(audit.platform) ||
      !Number.isFinite(auditedAt) || auditedAt > now || now - auditedAt > maxAuditAgeMs) {
    return "The OpenClaw runtime audit is stale or does not match the official package and dependency graph.";
  }
  const { total, ...severities } = audit.counts;
  const counts = Object.values(severities);
  if (counts.some((count) => !Number.isSafeInteger(count) || count < 0) ||
      total !== counts.reduce((sum, count) => sum + count, 0)) {
    return "The OpenClaw runtime audit has inconsistent severity counts.";
  }
  if (audit.status !== "no-high-or-critical-findings" || audit.counts.high !== 0 ||
      audit.counts.critical !== 0 || audit.blockingPackages.length !== 0 || audit.blockingAdvisoryCount !== 0) {
    return `The OpenClaw production dependency audit blocks this release. ${audit.blockingPackages.join(", ")}`.trim();
  }
  return null;
}

export function openClawRuntimePromotionBlocker(input: {
  version: string;
  manifest?: OpenClawCompatibilityManifest;
  evidence?: {
    identity: OpenClawReleaseIdentity;
    audit: OpenClawRuntimeAudit;
    approved: boolean;
    rollbackVerified: boolean;
    candidateCommit: string;
    certifiedCommit: string;
    acceptedArtifact: string;
    activationArtifact: string;
    lockSha256: string;
    platform: string;
  };
}): string | null {
  const shipped = LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST;
  const manifest = input.manifest ?? shipped;
  const entry = manifest.versions.find(({ version }) => version === input.version);
  const shippedBlock = shipped.versions.find(({ version, status }) => version === input.version && status === "blocked");
  if (shippedBlock || entry?.status === "blocked") {
    return shippedBlock?.reason ?? entry?.reason ?? "The shipped compatibility policy blocks this OpenClaw release.";
  }
  const certified = shipped.versions.filter(({ status }) => status === "certified");
  if (input.version !== shipped.recommendedVersion || certified.length !== 1 || certified[0].version !== input.version ||
      manifest.recommendedVersion !== input.version || entry?.status !== "certified") {
    return "The target is outside the single shipped OpenClaw certification.";
  }
  const evidence = input.evidence;
  if (!evidence || evidence.identity.version !== input.version) {
    return "Runtime activation requires fresh certification for the exact immutable artifact. Use the certified release channel when available.";
  }
  const auditBlocker = openClawRuntimeAuditBlocker(evidence.identity, evidence.audit);
  if (auditBlocker) return auditBlocker;
  if (evidence.audit.status === "unavailable" || evidence.audit.lockSha256 !== evidence.lockSha256 ||
      evidence.audit.platform !== evidence.platform ||
      !/^sha256:[0-9a-f]{64}$/.test(evidence.activationArtifact) || evidence.activationArtifact !== evidence.acceptedArtifact ||
      !/^[0-9a-f]{40}$/.test(evidence.candidateCommit) || evidence.candidateCommit !== evidence.certifiedCommit ||
      !evidence.rollbackVerified) {
    return "Runtime activation requires matching code, artifact, dependency graph, platform, and rollback evidence.";
  }
  return evidence.approved ? null : "Explicit approval is required for runtime activation.";
}
