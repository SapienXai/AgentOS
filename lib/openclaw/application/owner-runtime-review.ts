import "server-only";

import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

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
