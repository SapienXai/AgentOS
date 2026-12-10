import assert from "node:assert/strict";
import test from "node:test";
import { buildOwnerRuntimeReview, isLocalOpenClawOwnerRuntime, validateOwnerUpdateDryRun } from "@/lib/openclaw/application/owner-runtime-review";
import { verifyOwnerNpmRelease } from "@/lib/openclaw/upstream/owner-npm-release";
import { openClawRuntimePromotionBlocker } from "@/lib/openclaw/upstream/runtime-eligibility";
import type { OpenClawRuntimeAudit } from "@/lib/openclaw/upstream/types";
import type { GatewayRuntimeDescriptor } from "@/lib/openclaw/lifecycle/types";

const version = "2026.12.7";
const packageIntegrity = "sha512-" + "a".repeat(86) + "==";
const tarball = "https://registry.npmjs.org/openclaw/-/openclaw-2026.12.7.tgz";
const release = { version, packageIntegrity, tarball };
const flagged: OpenClawRuntimeAudit = {
  status: "blocked", packageIntegrity, lockSha256: "b".repeat(64),
  auditedAt: new Date().toISOString(), platform: "darwin/arm64",
  counts: { high: 1, critical: 1, low: 0, info: 0, moderate: 0, total: 2 },
  blockingPackages: ["ws", "tar"], blockingAdvisoryCount: 2,
  advisories: [
    { id: 1251030, severity: "high", package: "ws", versions: ["8.22.0"], advisory: "GHSA-37g9-w4hg-h9qr" },
    { id: 2, severity: "critical", package: "tar", versions: ["7.5.22"] }
  ]
};

test("the exact official runtime can be verified using only the npm registry", async () => {
  const metadata = { name: "openclaw", version, dist: { integrity: packageIntegrity, tarball } };
  const lookup = async (input: string | URL | Request) => {
    assert.equal(input, `https://registry.npmjs.org/openclaw/${version}`);
    return Response.json(metadata);
  };
  assert.deepEqual(await verifyOwnerNpmRelease(version, lookup), release);
  assert.equal(await verifyOwnerNpmRelease(version, async () => Response.json({
    ...metadata, dist: { ...metadata.dist, tarball: "https://example.com/openclaw.tgz" }
  })), null);
  assert.equal(await verifyOwnerNpmRelease(version, async () => Response.json({
    ...metadata, dist: { ...metadata.dist, integrity: "sha512-invalid" }
  })), null);
  assert.equal(await verifyOwnerNpmRelease(version, async () => Response.json({ ...metadata, version: "2026.12.6" })), null);
  assert.equal(await verifyOwnerNpmRelease("latest", lookup), null);
});

test("known critical findings and unavailable audits require owner review without authorizing production", () => {
  const unknown = buildOwnerRuntimeReview(version, release);
  const reported = buildOwnerRuntimeReview(version, release, flagged);
  assert.deepEqual([unknown.status, unknown.security], ["review-required", "unknown"]);
  assert.deepEqual([reported.status, reported.security, reported.highOrCriticalCount], ["review-required", "findings", 2]);
  assert.equal(reported.securityDetails[1].advisory, "GHSA-37g9-w4hg-h9qr");
  assert.equal(reported.fingerprint, unknown.fingerprint);
  assert.match(openClawRuntimePromotionBlocker({ version })!, /unresolved high-severity feedback|unresolved high-severity findings/);
});

test("a failed package check supplies no challenge and a changed integrity invalidates consent", () => {
  assert.equal(buildOwnerRuntimeReview(version, null).status, "blocked");
  assert.equal(buildOwnerRuntimeReview(version, undefined).fingerprint, null);
  assert.equal(buildOwnerRuntimeReview(version, release, { ...flagged, auditedAt: "2000-01-01T00:00:00.000Z" }).security, "unknown");
  assert.notEqual(buildOwnerRuntimeReview(version, release).fingerprint,
    buildOwnerRuntimeReview(version, { ...release, packageIntegrity: "sha512-" + "b".repeat(86) + "==" }).fingerprint);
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
