import "server-only";

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { resolveAgentOsRuntimeDir } from "@/lib/agentos/runtime-auth";
import { runOpenClawForRuntime, runOpenClawJsonForRuntime } from "@/lib/openclaw/cli";
import { compareOpenClawReleaseVersions } from "@/lib/openclaw/upstream/release-discovery";
import { stageOwnerNpmRelease, verifyOwnerNpmRelease, type OwnerNpmRelease } from "@/lib/openclaw/upstream/owner-npm-release";
import type { OpenClawRuntimeAudit } from "@/lib/openclaw/upstream/types";
import type { GatewayRuntimeDescriptor } from "@/lib/openclaw/lifecycle/types";
import { readOpenClawNpmAudit } from "@/scripts/lib/openclaw-runtime-audit";

type RuntimeAudit = Exclude<OpenClawRuntimeAudit, { status: "unavailable" }>;
type Advisory = NonNullable<RuntimeAudit["advisories"]>[number];
const auditLifetimeMs = 15 * 60_000;
const audits = new Map<string, { expires: number; result: Promise<OpenClawRuntimeAudit> }>();

export type OwnerRuntimeReview = {
  status: "review-required" | "blocked" | "unknown";
  version: string;
  fingerprint: string | null;
  reason: string;
  releaseUrl: string;
  assessedAt: string | null;
  security: "findings" | "clear" | "unknown";
  advisoryCount: number | null;
  highOrCriticalCount: number | null;
  securityDetails: { advisory: string; component: string; range: string | null; severity: Advisory["severity"] }[];
};

function packageFingerprint(release: OwnerNpmRelease) {
  return createHash("sha256").update(JSON.stringify([release.version, release.tarball, release.packageIntegrity])).digest("hex");
}

export function buildOwnerRuntimeReview(
  version: string,
  release: OwnerNpmRelease | null | undefined,
  audit?: OpenClawRuntimeAudit
): OwnerRuntimeReview {
  const verified = release?.version === version;
  const assessment = verified && audit?.status !== "unavailable" && audit?.packageIntegrity === release.packageIntegrity &&
    Date.now() - Date.parse(audit.auditedAt) >= 0 && Date.now() - Date.parse(audit.auditedAt) <= auditLifetimeMs ? audit : undefined;
  const findings = assessment?.advisories;
  const security = !assessment ? "unknown" : assessment.counts.total > 0 ? "findings" : "clear";
  const component = ({ package: name, versions }: Advisory) => [name, versions.join(", ")].filter(Boolean).join(" ");
  const priority = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };
  return {
    status: verified ? "review-required" : release === undefined ? "unknown" : "blocked",
    version,
    fingerprint: verified ? packageFingerprint(release) : null,
    reason: !verified
      ? release === undefined ? "The official npm registry could not verify this release. Check again." : "This package does not match the official OpenClaw npm release."
      : security === "findings" ? "The npm audit reports known advisories. Review the risks before updating."
      : security === "unknown" ? "The npm package is verified. Dependency advisory information is unavailable."
      : "The npm audit reported no known advisories in the sampled dependency tree.",
    releaseUrl: `https://github.com/openclaw/openclaw/releases/tag/v${version}`,
    assessedAt: assessment?.auditedAt ?? null,
    security,
    advisoryCount: findings?.length ?? null,
    highOrCriticalCount: assessment?.blockingAdvisoryCount ?? null,
    securityDetails: [...(findings ?? [])].sort((a, b) => priority[a.severity] - priority[b.severity]).slice(0, 100).map((item) => ({
      advisory: item.advisory ?? `npm advisory ${item.id}`, component: component(item), range: item.range ?? null, severity: item.severity
    }))
  };
}

async function readOptionalAudit(release: OwnerNpmRelease, refresh: boolean) {
  const key = packageFingerprint(release);
  const now = Date.now();
  const cached = audits.get(key);
  if (cached && cached.expires > now) return cached.result;
  if (!refresh) return undefined;
  for (const [id, entry] of audits) if (entry.expires <= now) audits.delete(id);
  if (audits.size >= 8) return undefined;
  const entry = {
    expires: now + auditLifetimeMs,
    result: readOpenClawNpmAudit(release)
  };
  audits.set(key, entry);
  const result = await entry.result;
  if (result.status === "unavailable") audits.delete(key);
  return result;
}

export async function getOwnerRuntimeReview(version: string, refresh = false) {
  const release = await verifyOwnerNpmRelease(version).catch(() => undefined);
  return buildOwnerRuntimeReview(version, release, release ? await readOptionalAudit(release, refresh) : undefined);
}

export async function withReviewedOpenClawPackage<T>(
  version: string,
  fingerprint: string,
  run: (npmConfig: string, archiveSpec: string) => Promise<T>
) {
  const release = await verifyOwnerNpmRelease(version);
  if (!release || packageFingerprint(release) !== fingerprint) {
    throw new Error("The exact OpenClaw npm package changed. Review the release again.");
  }
  const root = await mkdtemp(path.join(tmpdir(), "agentos-owner-update-"));
  try {
    const cache = path.join(root, "npm-cache");
    const npmConfig = path.join(root, "npmrc");
    await writeFile(npmConfig, `registry=https://registry.npmjs.org/\ncache=${cache}\nglobalconfig=${path.join(root, "empty-global.npmrc")}\n`, { mode: 0o600 });
    return await run(npmConfig, await stageOwnerNpmRelease(release, root, npmConfig));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export function isLocalOpenClawService(runtime: Pick<GatewayRuntimeDescriptor, "ownership" | "deploymentMode" | "managementStrategy" | "gatewayUrl">) {
  if (runtime.ownership !== "agentos-managed" || runtime.deploymentMode !== "local" ||
      runtime.managementStrategy !== "openclaw-service") return false;
  const url = URL.parse(runtime.gatewayUrl);
  return Boolean(url?.protocol === "ws:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) &&
    url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash);
}

export function isLocalOpenClawOwnerRuntime(runtime: GatewayRuntimeDescriptor | null, currentVersion: string | null) {
  return Boolean(runtime && isLocalOpenClawService(runtime) && runtime.binaryPath && runtime.authenticated &&
    runtime.ready && currentVersion && runtime.version === currentVersion);
}

export function validateOwnerUpdateDryRun(value: Record<string, unknown>, sourceVersion: string, targetVersion: string) {
  return value.dryRun === true && value.mode === "npm" && value.currentVersion === sourceVersion &&
    value.targetVersion === targetVersion && (!value.status || value.status === "ok" || value.status === "success") &&
    !value.error && !value.downgradeRisk && compareOpenClawReleaseVersions(targetVersion, sourceVersion) > 0;
}

async function probeOwnerRuntimeService(runtime: GatewayRuntimeDescriptor) {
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
  return environment;
}

export async function runOwnerOpenClawUpdate(input: {
  runtime: GatewayRuntimeDescriptor;
  fromVersion: string;
  version: string;
  fingerprint: string;
  verifyCurrent: () => Promise<boolean>;
  onActivity?: (phase: import("./update-progress-service").OwnerUpdateActivity["phase"]) => void;
}) {
  const { runtime, fromVersion, version } = input;
  if (!isLocalOpenClawOwnerRuntime(runtime, fromVersion)) throw new Error("OpenClaw is not a verified local service managed by this AgentOS.");
  const environment = await probeOwnerRuntimeService(runtime);
  return withReviewedOpenClawPackage(version, input.fingerprint, async (verifiedNpmConfig, archiveSpec) => {
    const options = { executable: runtime.binaryPath ?? undefined, verifiedNpmConfig, disableFileLogging: true };
    const args = ["update", "--tag", version, "--json"];
    input.onActivity?.("preflight");
    const preview = await runOpenClawJsonForRuntime<Record<string, unknown>>([...args, "--dry-run"], environment, {
      ...options, timeoutMs: 30_000
    });
    if (!validateOwnerUpdateDryRun(preview, fromVersion, version)) {
      throw new Error("OpenClaw did not confirm the exact npm update or reported a failed preflight. Use its native diagnostics.");
    }
    input.onActivity?.("backup");
    const backupDirectory = path.join(resolveAgentOsRuntimeDir(), "openclaw-backups");
    await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
    const backups = await realpath(backupDirectory);
    const backup = await runOpenClawForRuntime(["backup", "create", "--verify", "--output", backups, "--json"], environment, {
      executable: options.executable, timeoutMs: 5 * 60_000, disableFileLogging: true
    });
    if (JSON.parse(backup.stdout).verified !== true) throw new Error("OpenClaw did not verify the backup. No update was started.");
    input.onActivity?.("confirming");
    if (!await input.verifyCurrent()) throw new Error("The Gateway changed during preparation. Check its status and review again.");
    // Upstream owns admission, draining, migration, rollback and the durable run ledger.
    input.onActivity?.("handoff");
    return runOpenClawJsonForRuntime<Record<string, unknown>>(["update", "--tag", archiveSpec, "--json", "--yes"], environment, {
      ...options, timeoutMs: 10 * 60_000
    });
  });
}
