import assert from "node:assert/strict";
import test from "node:test";

import { LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST, resolveEffectiveOpenClawCompatibilityManifest } from "@/lib/openclaw/update-compatibility";
import { openClawRuntimePromotionBlocker } from "@/lib/openclaw/upstream/runtime-eligibility";
import type { OpenClawReleaseIdentity, OpenClawRuntimeAudit } from "@/lib/openclaw/upstream/types";

const version = LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST.recommendedVersion;
const lockSha256 = "a".repeat(64);
const artifact = `sha256:${"b".repeat(64)}`;
const commit = "c".repeat(40);
const integrity = `sha512-${Buffer.alloc(64, 1).toString("base64")}`;
const identity: OpenClawReleaseIdentity = {
  status: "verified",
  version,
  tag: `v${version}`,
  packageVersion: version,
  packageIntegrity: integrity,
  sourceCommit: commit,
  buildId: "fixture",
  gatewayClientPackage: { packageName: "@openclaw/gateway-client", version, integrity },
  gatewayProtocolPackage: { packageName: "@openclaw/gateway-protocol", version, integrity },
  publishedAt: null,
  releaseUrl: null,
  tagUrl: "",
  identityHash: "fixture",
  mismatches: [],
  missingEvidence: []
};

function approvalEvidence() {
  const audit = {
    status: "no-high-or-critical-findings",
    auditedAt: new Date().toISOString(),
    packageIntegrity: integrity,
    lockSha256,
    platform: "linux/x64",
    counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 },
    blockingPackages: [],
    blockingAdvisoryCount: 0
  } satisfies OpenClawRuntimeAudit;
  return {
    identity, audit, candidateCommit: commit, certifiedCommit: commit, lockSha256,
    platform: "linux/x64", activationArtifact: artifact, acceptedArtifact: artifact,
    approved: true, rollbackVerified: true
  };
}

test("runtime promotion accepts the single shipped version only with explicit, artifact-bound approval", () => {
  const evidence = approvalEvidence();
  assert.equal(openClawRuntimePromotionBlocker({ version, evidence }), null);
  assert.match(openClawRuntimePromotionBlocker({ version, evidence: { ...evidence, approved: false } })!, /approval/i);
  assert.ok(openClawRuntimePromotionBlocker({ version }));
  for (const change of [
    { activationArtifact: `sha256:${"d".repeat(64)}` },
    { candidateCommit: "d".repeat(40) },
    { rollbackVerified: false },
    { lockSha256: "d".repeat(64) },
    { platform: "linux/arm64" },
    { audit: { ...evidence.audit, packageIntegrity: "mismatched" } },
    { audit: { ...evidence.audit, auditedAt: "2000-01-01T00:00:00.000Z" } },
    { audit: { ...evidence.audit, auditedAt: "invalid" } },
    { audit: { ...evidence.audit, counts: { ...evidence.audit.counts, high: 1, total: 1 } } }
  ]) {
    assert.ok(openClawRuntimePromotionBlocker({ version, evidence: { ...evidence, ...change } }));
  }
});

test("local overrides cannot create an approved runtime or erase a shipped security block", () => {
  for (const target of ["2026.12.6", "2026.12.7", "2099.1.1"]) {
    const overrideManifest = {
      ...LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST,
      source: "override" as const,
      recommendedVersion: target,
      versions: [{ version: target, status: "certified" as const }]
    };
    const manifest = resolveEffectiveOpenClawCompatibilityManifest({ overrideManifest });
    assert.equal(manifest.recommendedVersion, version);
    assert.ok(openClawRuntimePromotionBlocker({ version: target, manifest, evidence: approvalEvidence() }));
  }
});
