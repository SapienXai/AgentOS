import assert from "node:assert/strict";
import test from "node:test";
import { buildOwnerRuntimeReview, isLocalOpenClawOwnerRuntime, validateOwnerUpdateDryRun } from "@/lib/openclaw/application/owner-runtime-review";
import { openClawRuntimePromotionBlocker } from "@/lib/openclaw/upstream/runtime-eligibility";
import type { OpenClawReleaseIdentity, OpenClawRuntimeAudit } from "@/lib/openclaw/upstream/types";
import type { GatewayRuntimeDescriptor } from "@/lib/openclaw/lifecycle/types";

const version = "2026.12.7";
const packageIntegrity = "sha512-fixture";
const identity: OpenClawReleaseIdentity = {
  version, packageIntegrity, identityHash: "official-fixture", status: "verified", tag: `v${version}`,
  sourceCommit: "a".repeat(40), buildId: "fixture", packageVersion: version,
  gatewayProtocolPackage: { packageName: "@openclaw/gateway-protocol", version, integrity: packageIntegrity },
  gatewayClientPackage: { packageName: "@openclaw/gateway-client", version, integrity: packageIntegrity },
  publishedAt: null, releaseUrl: null, tagUrl: "", mismatches: [], missingEvidence: []
};
const base = {
  packageIntegrity, lockSha256: "b".repeat(64), graphSha256: "c".repeat(64),
  auditedAt: new Date().toISOString(), platform: "darwin/arm64",
  counts: { high: 0, critical: 0, low: 0, info: 0, moderate: 0, total: 0 },
  blockingPackages: [], blockingAdvisoryCount: 0
};
const clean: OpenClawRuntimeAudit = { ...base, status: "no-high-or-critical-findings", advisories: [] };
const assess = (audit: OpenClawRuntimeAudit, certified = false, source = identity) =>
  buildOwnerRuntimeReview({ version, certified, target: { identity: source, audit, notes: "Official fixture" } });

test("a clean official package is reviewable by an owner even while production blocks that version", () => {
  assert.equal(assess(clean).status, "review-required");
  assert.equal(assess(clean, true).status, "recommended");
  assert.ok(assess(clean).fingerprint);
  assert.notEqual(assess(clean).fingerprint, assess({ ...clean, graphSha256: "d".repeat(64) }).fingerprint);
  assert.match(openClawRuntimePromotionBlocker({ version })!, /unresolved high-severity/);
});

test("a comparison uses advisory identities and tracks remaining findings with matching counts", () => {
  const advisory = { id: 1251030, advisory: "GHSA-37g9-w4hg-h9qr", range: ">=8.0.0 <8.23.0", package: "ws", severity: "high" as const, versions: ["8.22.0"] };
  const blocked: OpenClawRuntimeAudit = {
    ...base, status: "blocked", counts: { ...base.counts, high: 1, total: 1 },
    advisories: [advisory], blockingPackages: ["ws"], blockingAdvisoryCount: 1, gatewayWebSocketVersion: "8.22.0"
  };
  const review = buildOwnerRuntimeReview({
    version, certified: false, target: { identity, audit: blocked, notes: "" },
    before: { identity, audit: { ...blocked, advisories: [{ ...advisory, id: 112 }] }, notes: "" }
  });
  assert.deepEqual([review.status, review.added, review.fixed, review.remaining], ["blocked", 1, 1, 0]);
  assert.match(review.reason, /ws 8.22.0/);
  assert.equal(review.fingerprint, null);
});

test("stale, unverified and mismatched evidence cannot be approved", () => {
  assert.equal(assess({ ...clean, auditedAt: "2000-01-01T00:00:00.000Z" }).status, "unknown");
  assert.equal(assess({ ...clean, packageIntegrity: "different" }).status, "unknown");
  assert.equal(assess(clean, false, { ...identity, status: "identity-mismatch" }).status, "blocked");
  assert.equal(assess(clean, false, { ...identity, status: "incomplete", packageVersion: null }).status, "unknown");
  assert.equal(assess({ ...clean, counts: { ...base.counts, moderate: 1, total: 1 } }).status, "unknown");
});

test("moderate npm-only risk is reviewable when the trusted installer excludes its prerequisite", () => {
  const advisory = {
    id: 1250818, advisory: "GHSA-qxr8-q827-836c", range: ">=13.0.5 <=14.0.5", severity: "moderate" as const,
    package: "glob", versions: ["13.0.6"], locations: ["node_modules/npm/node_modules/glob"]
  };
  const audited = { ...clean, advisories: [advisory], counts: { ...base.counts, moderate: 1, total: 1 } };
  assert.equal(assess(audited, true).status, "review-required");
  assert.match(assess(audited).securityDetails[0].reason, /no user-controlled ignore patterns/);
  assert.equal(assess({ ...audited, advisories: [{ ...advisory, locations: ["node_modules/glob"] }] }).status, "unknown");
});

test("a high finding needs verified applicability evidence, even with an unchanged advisory ID", () => {
  const affected = { id: 1251117, advisory: "GHSA-72fp-85cc-g945", range: ">=7.5.22 <8.0.0", package: "tar",
    severity: "high" as const, versions: ["7.5.22"], locations: ["node_modules/npm/node_modules/tar"] };
  const audit = { ...base, status: "blocked" as const, advisories: [affected],
    counts: { ...base.counts, high: 1, total: 1 }, blockingPackages: ["tar"], blockingAdvisoryCount: 1 };
  const evidence = { version, certified: false, target: { identity, audit, notes: "" },
    before: { identity, audit: { ...audit, advisories: [{ ...affected, versions: ["7.5.23"] }] }, notes: "" } };
  const unknown = buildOwnerRuntimeReview(evidence);
  assert.deepEqual([unknown.status, unknown.remaining, unknown.changed], ["unknown", 1, 1]);
  assert.equal(unknown.fingerprint, null);
  const mitigated = buildOwnerRuntimeReview({ ...evidence, runtimeEvidence: { sharedNodeWithZstd: "24.22.1" } });
  assert.equal(mitigated.status, "review-required");
  assert.match(mitigated.securityDetails[0].reason, /native Zstandard/);
  assert.notEqual(mitigated.fingerprint, buildOwnerRuntimeReview({ ...evidence, runtimeEvidence: { sharedNodeWithZstd: "24.23.0" } }).fingerprint);
});

test("exact npm update preflight and local service ownership are mandatory", () => {
  const source = "2026.12.4";
  const preview = { mode: "npm", dryRun: true, currentVersion: source, targetVersion: version };
  assert.equal(validateOwnerUpdateDryRun(preview, source, version), true);
  assert.equal(validateOwnerUpdateDryRun({ ...preview, targetVersion: "2026.12.6" }, source, version), false);
  assert.equal(validateOwnerUpdateDryRun({ ...preview, mode: "git" }, source, version), false);
  assert.equal(validateOwnerUpdateDryRun({ ...preview, error: "blocked" }, source, version), false);
  const runtime = {
    version: source, ownership: "agentos-managed", deploymentMode: "local", managementStrategy: "openclaw-service",
    binaryPath: "/tmp/openclaw", ready: true, authenticated: true, gatewayUrl: "ws://127.0.0.1:18789/"
  } as GatewayRuntimeDescriptor;
  assert.equal(isLocalOpenClawOwnerRuntime(runtime, source), true);
  assert.equal(isLocalOpenClawOwnerRuntime({ ...runtime, ownership: "external-supervisor" }, source), false);
  assert.equal(isLocalOpenClawOwnerRuntime({ ...runtime, gatewayUrl: "wss://external.example/" }, source), false);
});
