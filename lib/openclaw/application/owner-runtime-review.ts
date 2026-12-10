import "server-only";

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createZstdDecompress } from "node:zlib";

import { runOpenClawForRuntime, runOpenClawJsonForRuntime } from "@/lib/openclaw/cli";
import { compareOpenClawReleaseVersions, isOwnerRuntimeVersion } from "@/lib/openclaw/upstream/release-discovery";
import { verifyOfficialOpenClawRelease } from "@/lib/openclaw/upstream/release-identity";
import type { OpenClawReleaseIdentity, OpenClawRuntimeAudit } from "@/lib/openclaw/upstream/types";
import type { GatewayRuntimeDescriptor } from "@/lib/openclaw/lifecycle/types";
import { auditOpenClawRuntime } from "@/scripts/lib/openclaw-runtime-audit";

const reviewLifetimeMs = 15 * 60_000;
const reviews = new Map<string, { expires: number; evidence: Promise<ReleaseAssessment> }>();
const maxReviews = 12;

type ReleaseAssessment = {
  identity: OpenClawReleaseIdentity;
  audit: OpenClawRuntimeAudit;
  notes: string;
};

type RuntimeAudit = Exclude<OpenClawRuntimeAudit, { status: "unavailable" }>;
type Advisory = NonNullable<RuntimeAudit["advisories"]>[number];
type RuntimeEvidence = { sharedNodeWithZstd: string };

type AdvisoryAssessment = {
  advisory: Advisory;
  disposition: "residual" | "unassessed" | "exposed";
  reason: string;
};

export type OwnerRuntimeReview = {
  status: "recommended" | "review-required" | "blocked" | "unknown";
  version: string;
  fingerprint: string | null;
  reason: string;
  releaseUrl: string;
  highlights: string;
  assessedAt: string | null;
  comparison: "registry-packages" | "unavailable";
  added: number | null;
  fixed: number | null;
  remaining: number | null;
  changed: number | null;
  affectedPackages: string[];
  securityDetails: { advisory: string; component: string; range: string | null; reason: string; disposition: AdvisoryAssessment["disposition"] }[];
};

async function assess(version: string, cacheDirectory?: string): Promise<ReleaseAssessment> {
  const { identity, releaseNotes } = await verifyOfficialOpenClawRelease({ version });
  const audit = await auditOpenClawRuntime(identity, cacheDirectory ? { cacheDirectory } : undefined);
  return { identity, audit, notes: releaseNotes.excerpt };
}

function findAssessment(version: string, refresh: boolean) {
  const existing = reviews.get(version);
  if (existing && existing.expires > Date.now()) return existing.evidence;
  if (!refresh) return null;
  while (reviews.size >= maxReviews) {
    const oldest = reviews.keys().next().value;
    if (!oldest) break;
    // Keep in-flight admissions bounded even when many targets are requested.
    if (reviews.get(oldest)!.expires > Date.now()) return null;
    reviews.delete(oldest);
  }
  const entry = { expires: Date.now() + reviewLifetimeMs, evidence: assess(version) };
  reviews.set(version, entry);
  const forget = () => { if (reviews.get(version) === entry) reviews.delete(version); };
  void entry.evidence.then(({ audit }) => { if (audit.status === "unavailable") forget(); }, forget);
  return entry.evidence;
}

export function buildOwnerRuntimeReview(input: {
  version: string;
  certified: boolean;
  target: ReleaseAssessment | null;
  before?: ReleaseAssessment | null;
  runtimeEvidence?: RuntimeEvidence;
}): OwnerRuntimeReview {
  const audit = input.target?.audit;
  const identity = input.target?.identity;
  const targetAdvisories = audit?.status !== "unavailable" ? audit?.advisories : undefined;
  const beforeAudit = input.before?.audit;
  const beforeAdvisories = beforeAudit?.status !== "unavailable" ? beforeAudit?.advisories : undefined;
  const compared = Boolean(beforeAdvisories && targetAdvisories && audit?.status !== "unavailable" &&
    beforeAudit?.status !== "unavailable" && audit?.platform === beforeAudit?.platform);
  const previous = new Map(beforeAdvisories?.map((advisory) => [advisory.id, advisory]));
  const targetIds = new Set(targetAdvisories?.map(({ id }) => id));
  const material = (targetAdvisories ?? []).filter(({ severity }) => severity === "moderate" || severity === "high" || severity === "critical");
  const assessments = audit && audit.status !== "unavailable" ? material.map((advisory) => assessAdvisory(advisory, audit, input.runtimeEvidence)) : [];
  const component = ({ package: name, versions }: Advisory) => versions.length ? `${name} ${versions.join(", ")}` : name;
  const affectedPackages = [...new Set(material.map(component))];
  const rankedAssessments = [...assessments].sort((a, b) => {
    const rank = { exposed: 0, unassessed: 1, residual: 2 };
    return rank[a.disposition] - rank[b.disposition] || Number(b.advisory.severity === "high" || b.advisory.severity === "critical") -
      Number(a.advisory.severity === "high" || a.advisory.severity === "critical");
  });
  const detail = {
    version: input.version,
    releaseUrl: `https://github.com/openclaw/openclaw/releases/tag/v${input.version}`,
    highlights: input.target?.notes.slice(0, 360) ?? "",
    assessedAt: audit?.status !== "unavailable" ? audit?.auditedAt ?? null : null,
    comparison: compared ? "registry-packages" as const : "unavailable" as const,
    added: compared ? targetAdvisories!.filter(({ id }) => !previous.has(id)).length : null,
    fixed: compared ? beforeAdvisories!.filter(({ id }) => !targetIds.has(id)).length : null,
    remaining: compared ? targetAdvisories!.filter(({ id }) => previous.has(id)).length : null,
    changed: compared ? targetAdvisories!.filter((advisory) => {
      const before = previous.get(advisory.id);
      return before && JSON.stringify(before) !== JSON.stringify(advisory);
    }).length : null,
    affectedPackages,
    securityDetails: rankedAssessments.slice(0, 6).map(({ advisory, disposition, reason }) => ({
      advisory: advisory.advisory ?? `npm advisory ${advisory.id}`,
      component: component(advisory), range: advisory.range ?? null, disposition, reason
    }))
  };
  if (identity?.status === "identity-mismatch" || (identity && (identity.version !== input.version ||
      (identity.packageVersion !== null && identity.packageVersion !== input.version)))) {
    return { ...detail, status: "blocked", fingerprint: null, reason: "The official package and release identity do not match. Check again after OpenClaw resolves the mismatch." };
  }
  if (identity && identity.status !== "verified") {
    return { ...detail, status: "unknown", fingerprint: null, reason: "The official registry or release did not supply all package identity evidence. Retry the review before installing." };
  }
  if (!audit || audit.status === "unavailable" || identity?.status !== "verified" || !targetAdvisories ||
      !audit.graphSha256 || audit.packageIntegrity !== identity.packageIntegrity ||
      !Number.isFinite(Date.parse(audit.auditedAt)) || Date.parse(audit.auditedAt) > Date.now() ||
      Date.now() - Date.parse(audit.auditedAt) > reviewLifetimeMs) {
    return { ...detail, status: "unknown", fingerprint: null, reason: input.target
      ? "A current audit for this official package could not be verified. Check again to retry the review."
      : "Check for updates to review the exact OpenClaw package before installing." };
  }
  const exposed = rankedAssessments.find(({ disposition }) => disposition === "exposed");
  if (exposed) return { ...detail, status: "blocked", fingerprint: null, reason: exposed.reason };
  const unassessed = rankedAssessments.find(({ disposition }) => disposition === "unassessed");
  if (unassessed) return { ...detail, status: "unknown", fingerprint: null, reason: unassessed.reason };
  if ((audit.counts.total > 0 && !targetAdvisories.length) ||
      audit.blockingAdvisoryCount !== material.filter(({ severity }) => severity === "high" || severity === "critical").length) {
    return { ...detail, status: "unknown", fingerprint: null, reason: "The package audit could not tie its findings to named advisories. Retry the review." };
  }
  const fingerprint = createHash("sha256").update(JSON.stringify({
    identity: identity.identityHash, graph: audit.graphSha256, platform: audit.platform,
    advisories: targetAdvisories, assessments,
    runtimeEvidence: assessments.some(({ advisory, disposition }) => advisory.advisory === "GHSA-72fp-85cc-g945" && disposition === "residual")
      ? input.runtimeEvidence : undefined
  })).digest("hex");
  const reviewRequired = !input.certified || audit.counts.total > 0 || input.version.includes("-beta");
  return {
    ...detail, fingerprint,
    status: reviewRequired ? "review-required" : "recommended",
    reason: assessments.length
      ? "Security advisories remain. The verified update conditions limit their exposure. Review those conditions before installing."
      : audit.counts.total
      ? "The audit reported informational or low-severity findings. Review the release before installing."
      : input.certified
        ? "The recommended release passed the current package audit."
        : "The package audit found no advisories. AgentOS compatibility testing for this release is pending."
  };
}

function assessAdvisory(advisory: Advisory, audit: RuntimeAudit, environment?: RuntimeEvidence): AdvisoryAssessment {
  const { advisory: id, package: name, range, locations, versions, severity } = advisory;
  const npmOnly = Boolean(versions.length && locations?.length && locations.every((location) => location.startsWith("node_modules/npm/node_modules/")));
  if (id === "GHSA-37g9-w4hg-h9qr" && name === "ws" && range === ">=8.0.0 <8.23.0" &&
      audit.gatewayWebSocketVersion && versions.includes(audit.gatewayWebSocketVersion)) {
    return { advisory, disposition: "exposed", reason: `Gateway WebSocket ws ${audit.gatewayWebSocketVersion} is affected by ${id}. A connected peer can exhaust Gateway memory. Choose a release with a patched WebSocket dependency.` };
  }
  // This finding needs attacker-controlled glob ignore patterns. This command
  // uses an exact package from the reviewed offline cache and passes no such
  // pattern. Separate npm operations can still expose the bundled dependency.
  if (id === "GHSA-qxr8-q827-836c" && name === "glob" && severity === "moderate" && range === ">=13.0.5 <=14.0.5" && npmOnly) {
    return { advisory, disposition: "residual", reason: "The affected glob is bundled inside npm. This update installs reviewed, cached packages and supplies no user-controlled ignore patterns. Other npm operations can still expose the finding." };
  }
  // The affected fallback decoder is only used when Node lacks native Zstd.
  // The proof below is tied to the owning native service and launcher.
  if (id === "GHSA-72fp-85cc-g945" && name === "tar" && severity === "high" && range === ">=7.5.22 <8.0.0" && npmOnly && environment?.sharedNodeWithZstd) {
    return { advisory, disposition: "residual", reason: `The verified Gateway and update launcher share Node ${environment.sharedNodeWithZstd} with native Zstandard support. This finding requires the fallback decoder used on Node without native Zstandard.` };
  }
  return { advisory, disposition: "unassessed", reason: `${name}${versions.length ? ` ${versions.join(", ")}` : ""} has an open ${severity} advisory (${id ?? `npm advisory ${advisory.id}`}). Its exposure or mitigation is unverified for this installation. Choose another release or retry after an upstream fix.` };
}

export async function getOwnerRuntimeReview(input: {
  version: string;
  currentVersion: string | null;
  certified: boolean;
  refresh: boolean;
  runtime?: GatewayRuntimeDescriptor | null;
}) {
  const [target, before] = await Promise.all([
    findAssessment(input.version, input.refresh)?.catch(() => null),
    isOwnerRuntimeVersion(input.currentVersion) && input.currentVersion !== input.version
      ? findAssessment(input.currentVersion, input.refresh)?.catch(() => null)
      : null
  ]);
  const runtimeEvidence = input.runtime && target && target.audit.status !== "unavailable" &&
    target.audit.advisories?.some(({ advisory }) => advisory === "GHSA-72fp-85cc-g945")
    ? await probeOwnerRuntimeService(input.runtime).then(({ evidence }) => evidence, () => undefined)
    : undefined;
  return buildOwnerRuntimeReview({ ...input, target: target ?? null, before, runtimeEvidence });
}

export async function withReviewedOpenClawPackage<T>(
  version: string,
  fingerprint: string,
  run: (npmConfig: string) => Promise<T>,
  runtimeEvidence?: RuntimeEvidence
) {
  if (!isOwnerRuntimeVersion(version)) throw new Error("Choose an exact official OpenClaw release.");
  const root = await mkdtemp(path.join(tmpdir(), "agentos-owner-update-"));
  try {
    const cache = path.join(root, "npm-cache");
    const target = await assess(version, cache);
    const review = buildOwnerRuntimeReview({ version, target, certified: false, runtimeEvidence });
    if (!review.fingerprint || review.fingerprint !== fingerprint) {
      throw new Error("The package identity, dependency graph, or security evidence changed. Review the release again.");
    }
    const npmConfig = path.join(root, "npmrc");
    // A fresh offline cache restricts native staging to the package contents fetched during review.
    await writeFile(npmConfig, `registry=https://registry.npmjs.org/\ncache=${cache}\noffline=true\nglobalconfig=${path.join(root, "empty-global.npmrc")}\n`, { mode: 0o600 });
    return await run(npmConfig);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export function isLocalOpenClawOwnerRuntime(runtime: GatewayRuntimeDescriptor | null, currentVersion: string | null) {
  if (!runtime || runtime.ownership !== "agentos-managed" || runtime.deploymentMode !== "local" ||
      runtime.managementStrategy !== "openclaw-service" || !runtime.binaryPath || !runtime.authenticated ||
      !runtime.ready || !currentVersion || runtime.version !== currentVersion) return false;
  const url = URL.parse(runtime.gatewayUrl);
  return Boolean(url?.protocol === "ws:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) &&
    url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash);
}

export function validateOwnerUpdateDryRun(value: Record<string, unknown>, sourceVersion: string, targetVersion: string) {
  return value.dryRun === true && value.mode === "npm" && value.currentVersion === sourceVersion &&
    value.targetVersion === targetVersion && (!value.status || value.status === "ok" || value.status === "success") &&
    !value.error && !value.downgradeRisk && compareOpenClawReleaseVersions(targetVersion, sourceVersion) > 0;
}

async function probeOwnerRuntimeService(runtime: GatewayRuntimeDescriptor) {
  const environment = { stateDir: runtime.stateDir, configPath: runtime.configPath, profile: runtime.profile };
  const service = await runOpenClawJsonForRuntime<{
    service?: { loaded?: boolean; runtime?: { pid?: number }; command?: { programArguments?: string[] } };
    config?: { cli?: { path?: string }; daemon?: { path?: string } };
    port?: { listeners?: { pid?: number }[] };
    gateway?: { port?: number };
    rpc?: { ok?: boolean };
  }>(["gateway", "status", "--deep", "--json"], environment, {
    executable: runtime.binaryPath ?? undefined, timeoutMs: 15_000, disableFileLogging: true
  });
  const pid = service.service?.runtime?.pid;
  if (!service.service?.loaded || !pid || !service.port?.listeners?.some((listener) => listener.pid === pid) ||
      service.gateway?.port !== runtime.gatewayPort || !service.rpc?.ok ||
      service.config?.cli?.path !== runtime.configPath || service.config?.daemon?.path !== runtime.configPath) {
    throw new Error("The local service must own the connected Gateway port and use this OpenClaw configuration.");
  }
  const nativeNode = service.service.command?.programArguments?.[0];
  const sameNode = typeof createZstdDecompress === "function" && runtime.binaryPath?.endsWith(".mjs") && nativeNode &&
    path.isAbsolute(nativeNode) && await realpath(nativeNode).catch(() => null) === await realpath(process.execPath);
  return { environment, evidence: sameNode ? { sharedNodeWithZstd: process.versions.node } : undefined };
}

export async function runOwnerOpenClawUpdate(input: {
  runtime: GatewayRuntimeDescriptor;
  fromVersion: string;
  version: string;
  fingerprint: string;
  verifyCurrent: () => Promise<boolean>;
}) {
  const { runtime, fromVersion, version } = input;
  if (!isLocalOpenClawOwnerRuntime(runtime, fromVersion)) throw new Error("OpenClaw is not a verified local service managed by this AgentOS.");
  const { environment, evidence } = await probeOwnerRuntimeService(runtime);
  return withReviewedOpenClawPackage(version, input.fingerprint, async (verifiedNpmConfig) => {
    const options = { executable: runtime.binaryPath ?? undefined, verifiedNpmConfig, disableFileLogging: true };
    const args = ["update", "--tag", version, "--json"];
    const preview = await runOpenClawJsonForRuntime<Record<string, unknown>>([...args, "--dry-run"], environment, {
      ...options, timeoutMs: 30_000
    });
    if (!validateOwnerUpdateDryRun(preview, fromVersion, version)) {
      throw new Error("OpenClaw did not confirm the exact npm update or reported a failed preflight. Use its native diagnostics.");
    }
    const backups = path.join(path.dirname(runtime.stateDir), "agentos-openclaw-backups");
    await mkdir(backups, { recursive: true, mode: 0o700 });
    const backup = await runOpenClawForRuntime(["backup", "create", "--verify", "--output", backups, "--json"], environment, {
      executable: options.executable, timeoutMs: 5 * 60_000, disableFileLogging: true
    });
    if (JSON.parse(backup.stdout).verified !== true) throw new Error("OpenClaw did not verify the backup. No update was started.");
    if (!await input.verifyCurrent()) throw new Error("The Gateway changed during preparation. Check its status and review again.");
    // Upstream owns admission, draining, migration, rollback and the durable run ledger.
    return runOpenClawJsonForRuntime<Record<string, unknown>>([...args, "--yes"], environment, {
      ...options, timeoutMs: 10 * 60_000
    });
  }, evidence);
}
