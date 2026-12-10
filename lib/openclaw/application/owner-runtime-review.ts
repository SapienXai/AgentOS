import "server-only";

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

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
  affectedPackages: string[];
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
  void entry.evidence.catch(() => { if (reviews.get(version) === entry) reviews.delete(version); });
  return entry.evidence;
}

export function buildOwnerRuntimeReview(input: {
  version: string;
  certified: boolean;
  target: ReleaseAssessment | null;
  before?: ReleaseAssessment | null;
}): OwnerRuntimeReview {
  const audit = input.target?.audit;
  const identity = input.target?.identity;
  const targetAdvisories = audit?.status !== "unavailable" ? audit?.advisories : undefined;
  const beforeAudit = input.before?.audit;
  const beforeAdvisories = beforeAudit?.status !== "unavailable" ? beforeAudit?.advisories : undefined;
  const compared = Boolean(beforeAdvisories && targetAdvisories && audit?.status !== "unavailable" &&
    beforeAudit?.status !== "unavailable" && audit?.platform === beforeAudit?.platform);
  const previousIds = new Set(beforeAdvisories?.map(({ id }) => id));
  const targetIds = new Set(targetAdvisories?.map(({ id }) => id));
  const material = (targetAdvisories ?? []).filter(({ severity }) => severity === "moderate" || severity === "high" || severity === "critical");
  const affectedPackages = [...new Set(material.map(({ package: name, versions }) => versions.length ? `${name} ${versions.join(", ")}` : name))];
  const detail = {
    version: input.version,
    releaseUrl: `https://github.com/openclaw/openclaw/releases/tag/v${input.version}`,
    highlights: input.target?.notes.slice(0, 360) ?? "",
    assessedAt: audit?.status !== "unavailable" ? audit?.auditedAt ?? null : null,
    comparison: compared ? "registry-packages" as const : "unavailable" as const,
    added: compared ? targetAdvisories!.filter(({ id }) => !previousIds.has(id)).length : null,
    fixed: compared ? beforeAdvisories!.filter(({ id }) => !targetIds.has(id)).length : null,
    remaining: compared ? targetAdvisories!.filter(({ id }) => previousIds.has(id)).length : null,
    affectedPackages
  };
  if (identity?.status === "identity-mismatch" || (identity && (identity.version !== input.version || identity.packageVersion !== input.version))) {
    return { ...detail, status: "blocked", fingerprint: null, reason: "The official package and release identity do not match. Check again after OpenClaw resolves the mismatch." };
  }
  if (!audit || audit.status === "unavailable" || identity?.status !== "verified" || !targetAdvisories ||
      !audit.graphSha256 || audit.packageIntegrity !== identity.packageIntegrity ||
      !Number.isFinite(Date.parse(audit.auditedAt)) || Date.parse(audit.auditedAt) > Date.now() ||
      Date.now() - Date.parse(audit.auditedAt) > reviewLifetimeMs) {
    return { ...detail, status: "unknown", fingerprint: null, reason: input.target
      ? "A current audit for this official package could not be verified. Check again to retry the review."
      : "Check for updates to review the exact OpenClaw package before installing." };
  }
  if (audit.status === "blocked" || audit.counts.high || audit.counts.critical || audit.counts.moderate || material.length) {
    const names = affectedPackages.slice(0, 3).join(", ");
    return { ...detail, status: "blocked", fingerprint: null, reason: `The package audit found unresolved security advisories${names ? ` in ${names}` : ""}. Wait for a patched release or verified remediation.` };
  }
  const fingerprint = createHash("sha256").update(JSON.stringify({
    identity: identity.identityHash, graph: audit.graphSha256, platform: audit.platform,
    advisories: targetAdvisories
  })).digest("hex");
  const reviewRequired = !input.certified || audit.counts.total > 0 || input.version.includes("-beta");
  return {
    ...detail, fingerprint,
    status: reviewRequired ? "review-required" : "recommended",
    reason: audit.counts.total
      ? "The reviewed package contains only informational or low-severity findings. Review the release before installing."
      : input.certified
        ? "The recommended release passed the current package audit."
        : "The package audit found no advisories. AgentOS compatibility testing for this release is pending."
  };
}

export async function getOwnerRuntimeReview(input: {
  version: string;
  currentVersion: string | null;
  certified: boolean;
  refresh: boolean;
}) {
  const [target, before] = await Promise.all([
    findAssessment(input.version, input.refresh)?.catch(() => null),
    isOwnerRuntimeVersion(input.currentVersion) && input.currentVersion !== input.version
      ? findAssessment(input.currentVersion, input.refresh)?.catch(() => null)
      : null
  ]);
  return buildOwnerRuntimeReview({ ...input, target: target ?? null, before });
}

export async function withReviewedOpenClawPackage<T>(
  version: string,
  fingerprint: string,
  run: (npmConfig: string) => Promise<T>
) {
  if (!isOwnerRuntimeVersion(version)) throw new Error("Choose an exact official OpenClaw release.");
  const root = await mkdtemp(path.join(tmpdir(), "agentos-owner-update-"));
  try {
    const cache = path.join(root, "npm-cache");
    const target = await assess(version, cache);
    const review = buildOwnerRuntimeReview({ version, target, certified: false });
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

export async function runOwnerOpenClawUpdate(input: {
  runtime: GatewayRuntimeDescriptor;
  fromVersion: string;
  version: string;
  fingerprint: string;
  verifyCurrent: () => Promise<boolean>;
}) {
  const { runtime, fromVersion, version } = input;
  if (!isLocalOpenClawOwnerRuntime(runtime, fromVersion)) throw new Error("OpenClaw is not a verified local service managed by this AgentOS.");
  const environment = { stateDir: runtime.stateDir, configPath: runtime.configPath, profile: runtime.profile };
  const service = await runOpenClawJsonForRuntime<{
    service?: { loaded?: boolean; runtime?: { pid?: number } };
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
    await runOpenClawForRuntime(["backup", "create", "--verify", "--output", backups, "--json"], environment, {
      executable: options.executable, timeoutMs: 5 * 60_000, disableFileLogging: true
    });
    if (!await input.verifyCurrent()) throw new Error("The Gateway changed during preparation. Check its status and review again.");
    // Upstream owns admission, draining, migration, rollback and the durable run ledger.
    return runOpenClawJsonForRuntime<Record<string, unknown>>([...args, "--yes"], environment, {
      ...options, timeoutMs: 10 * 60_000
    });
  });
}
