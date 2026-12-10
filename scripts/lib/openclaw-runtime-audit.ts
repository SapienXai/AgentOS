import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

import { OPENCLAW_NPM_REGISTRY_URL } from "@/lib/openclaw/upstream/release-discovery";
import type { OpenClawReleaseIdentity, OpenClawRuntimeAudit } from "@/lib/openclaw/upstream/types";

const exec = promisify(execFile);
const count = z.number().int().nonnegative();
const countsSchema = z.object({ info: count, low: count, moderate: count, high: count, critical: count, total: count });
const severity = z.enum(["info", "low", "moderate", "high", "critical"]);
const npmReport = z.object({
  auditReportVersion: z.literal(2),
  metadata: z.object({ vulnerabilities: countsSchema }),
  vulnerabilities: z.record(z.string(), z.object({
    severity,
    nodes: z.array(z.string()).optional(),
    via: z.array(z.union([z.string(), z.object({ source: count, severity, range: z.string().optional(), url: z.string().optional() })]))
  }))
});

export function readOpenClawAuditReport(raw: string, exitCode: number, packages: Record<string, { version?: string }> = {}) {
  const { metadata, vulnerabilities } = npmReport.parse(JSON.parse(raw));
  const counts = metadata.vulnerabilities;
  const entries = Object.entries(vulnerabilities);
  const blockingAdvisories = new Set<number>();
  const advisories = new Map<number, NonNullable<Extract<OpenClawRuntimeAudit, { packageIntegrity: string }>["advisories"]>[number]>();
  for (const [name, finding] of entries) {
    for (const advisory of finding.via) {
      if (typeof advisory === "string") {
        if (!Object.hasOwn(vulnerabilities, advisory)) throw new Error("Unresolved audit dependency.");
      } else {
        if (advisory.severity === "high" || advisory.severity === "critical") blockingAdvisories.add(advisory.source);
        const locations = [...new Set(finding.nodes ?? [])].sort();
        const versions = [...new Set(locations.flatMap((node) => packages[node]?.version ?? []))].sort();
        const advisoryId = advisory.url?.match(/^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/)?.[1];
        advisories.set(advisory.source, { id: advisory.source, severity: advisory.severity, package: name, versions,
          range: advisory.range, advisory: advisoryId, locations: locations.every((node) => packages[node]?.version) ? locations : undefined });
      }
    }
    if (finding.via.length === 0 || !/^(?:@[a-z0-9_][a-z0-9._-]*\/)?[a-z0-9_][a-z0-9._-]*$/i.test(name)) {
      throw new Error("Invalid audit package entry.");
    }
  }
  if (counts.total !== entries.length ||
    severity.options.some((level) => counts[level] !== entries.filter(([, entry]) => entry.severity === level).length) ||
    exitCode !== Number(counts.total > 0)) {
    throw new Error("Inconsistent npm audit result.");
  }
  const blockingPackages = entries.filter(([, entry]) => entry.severity === "high" || entry.severity === "critical")
    .map(([name]) => name).sort();
  if (blockingPackages.length > 0 && blockingAdvisories.size === 0) throw new Error("Missing direct advisory evidence.");
  return { counts, blockingPackages, blockingAdvisoryCount: blockingAdvisories.size, advisories: [...advisories.values()].sort((a, b) => a.id - b.id) };
}

export async function auditOpenClawRuntime(identity: OpenClawReleaseIdentity, options?: { cacheDirectory: string }): Promise<OpenClawRuntimeAudit> {
  if (identity.status !== "verified" || identity.packageVersion !== identity.version ||
    !/^\d{4}\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(identity.version) || !identity.packageIntegrity) {
    return { status: "unavailable", reason: "Official package identity must be verified before audit." };
  }
  const directory = await mkdtemp(path.join(tmpdir(), "agentos-openclaw-audit-"));
  try {
    // npm otherwise searches parents for a project manifest. Pin the package
    // root even when TMPDIR is inside another project or workspace.
    await writeFile(path.join(directory, "package.json"), '{"name":"agentos-openclaw-audit","private":true}\n', { mode: 0o600 });
    const config = path.join(directory, "empty.npmrc");
    const commandOptions = {
      cwd: directory,
      encoding: "utf8" as const,
      env: { NODE_ENV: "production" as const, PATH: process.env.PATH, HOME: directory, USERPROFILE: directory, SystemRoot: process.env.SystemRoot },
      maxBuffer: 8 * 1024 * 1024,
      timeout: 180_000
    };
    const common = [
      "--prefix", directory, "--registry", OPENCLAW_NPM_REGISTRY_URL,
      "--userconfig", config, "--globalconfig", path.join(directory, "empty-global.npmrc"),
      "--cache", options?.cacheDirectory ?? path.join(directory, "cache"), "--ignore-scripts"
    ];
    await exec("npm", ["install", ...common, "--omit=dev", "--no-audit", "--no-fund", "--save-exact", `openclaw@${identity.version}`], commandOptions);
    const lock = await readFile(path.join(directory, "package-lock.json"));
    const packages = JSON.parse(lock.toString("utf8")).packages;
    const root = packages?.["node_modules/openclaw"];
    if (root?.version !== identity.version || root.integrity !== identity.packageIntegrity) {
      return { status: "unavailable", reason: "Installed npm package did not match official identity." };
    }
    const ws = packages["node_modules/openclaw/node_modules/ws"] ?? packages["node_modules/ws"];

    let raw: string;
    let exitCode = 0;
    try {
      ({ stdout: raw } = await exec("npm", ["audit", ...common, "--omit=dev", "--audit-level=info", "--json"], commandOptions));
    } catch (error) {
      const failure = error as { code?: number; stdout?: string };
      if (failure.code !== 1 || typeof failure.stdout !== "string") throw error;
      raw = failure.stdout;
      exitCode = failure.code;
    }
    const report = readOpenClawAuditReport(raw, exitCode, packages);
    const graph = Object.keys(packages).filter(Boolean).sort().map((name) => [name, packages[name]]);
    if (options) {
      // Native dry-run and exact-target selection read full packument metadata.
      await exec("npm", ["view", ...common, `openclaw@${identity.version}`, "version", "--json"], commandOptions);
    }
    return {
      status: report.blockingPackages.length ? "blocked" : "no-high-or-critical-findings",
      packageIntegrity: identity.packageIntegrity,
      auditedAt: new Date().toISOString(),
      graphSha256: createHash("sha256").update(JSON.stringify(graph)).digest("hex"),
      lockSha256: createHash("sha256").update(lock).digest("hex"),
      platform: `${process.platform}/${process.arch}`,
      gatewayWebSocketVersion: root.dependencies?.ws === ws?.version ? ws?.version : undefined,
      ...report
    };
  } catch {
    return { status: "unavailable", reason: "The isolated npm install or dependency audit did not produce valid evidence." };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
