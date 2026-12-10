import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, createReadStream, openSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import {
  OPENCLAW_IDENTITY_CONTRACT_BUILD,
  OPENCLAW_IDENTITY_CONTRACT_GATEWAY_CLIENT_INTEGRITY,
  OPENCLAW_IDENTITY_CONTRACT_GATEWAY_PROTOCOL_INTEGRITY,
  OPENCLAW_IDENTITY_CONTRACT_PACKAGE_INTEGRITY,
  OPENCLAW_IDENTITY_CONTRACT_SOURCE_COMMIT,
  OPENCLAW_IDENTITY_CONTRACT_TAG
} from "@/lib/openclaw/identity/contract";
import { openClawRuntimePromotionBlocker } from "@/lib/openclaw/upstream/runtime-eligibility";
import { verifyOfficialOpenClawRelease } from "@/lib/openclaw/upstream/release-identity";
import { LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST } from "@/lib/openclaw/update-compatibility";
import {
  OPENCLAW_INSTALL_TARGET_VERSION,
  OPENCLAW_NATIVE_CONTRACT_VERSION,
  OPENCLAW_RECOMMENDED_VERSION,
  OPENCLAW_SUPPORTED_BASELINE_VERSION
} from "@/lib/openclaw/versions";
import { checkCertificationFreshness } from "@/scripts/check-certification-freshness.mjs";
import { auditOpenClawRuntime } from "@/scripts/lib/openclaw-runtime-audit";
import { loadOpenClawCertifiedEvidence, readOpenClawProductionConfigPin } from "@/scripts/openclaw-release-watch";

const cliPlatforms = {
  "darwin-arm64": { platform: "cli-macos-arm64", runner: "macos-15" },
  "darwin-x64": { platform: "cli-macos-x64", runner: "macos-15-intel" },
  "win32-x64": { platform: "cli-windows-x64", runner: "windows-latest" },
  "linux-x64": { platform: "cli-linux-x64", runner: "ubuntu-latest" }
} as const;

const desktopPackages = [
  { name: "macos-arm64.dmg", platform: "macos-arm64", launch: "macos-arm64", target: "darwin-aarch64-app", update: "macos-arm64.app.tar.gz", checks: ["cleanInstall", "distributionSigning", "notarization", "autoUpdate"] },
  { name: "windows-x64-setup.exe", platform: "windows-x64", launch: "windows-x64", target: "windows-x86_64-nsis", update: "windows-x64-setup.exe", checks: ["cleanInstall", "distributionSigning", "autoUpdate"] },
  { name: "linux-x64.AppImage", platform: "linux-x64", launch: "linux-x64-appimage", target: "linux-x86_64-appimage", update: "linux-x64.AppImage", checks: ["cleanInstall", "updaterSignature", "autoUpdate"] },
  { name: "linux-x64.deb", platform: "linux-x64", launch: "linux-x64-deb", target: "linux-x86_64-deb", update: "linux-x64.deb", checks: ["cleanInstall", "updaterSignature", "autoUpdate"] },
  { name: "linux-x64.rpm", platform: "linux-x64", launch: "linux-x64-rpm", target: "linux-x86_64-rpm", update: "linux-x64.rpm", checks: ["cleanInstall", "updaterSignature", "autoUpdate"] }
] as const;

async function requirePassingMainCI() {
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim()) {
    throw new Error("Production release requires a clean tracked checkout.");
  }
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com/repos/SapienXai/AgentOS/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1`, {
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
    signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) throw new Error(`GitHub could not verify main CI (HTTP ${response.status}).`);
  const { workflow_runs: [run] } = await response.json();
  if (run?.head_sha !== sha || run.event !== "push" || run.status !== "completed" || run.conclusion !== "success") {
    throw new Error(`Development CI must pass on main for release checkout ${sha}.`);
  }
}

const acceptanceSchema = z.object({
  version: z.string(),
  candidateCommit: z.string().regex(/^[0-9a-f]{40}$/),
  runtime: z.object({
    packageIntegrity: z.string(),
    lockSha256: z.string().regex(/^[0-9a-f]{64}$/),
    platform: z.string(),
    imageDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/)
  }),
  desktopPreviewCandidates: z.array(z.enum(["windows-x64", "linux-x64-deb"])).default([]),
  releaseArtifact: z.object({
    runId: z.number().int().positive(),
    id: z.number().int().positive(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    cliArchiveProofs: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)).default({})
  }).optional(),
  checks: z.record(z.string(), z.record(z.string(), z.object({
    status: z.enum(["PASS", "FAIL", "BLOCKED"]),
    evidence: z.string().url().refine((value) => new URL(value).protocol === "https:")
  })))
});

async function requireSingleRuntimeAlignment(repoRoot: string) {
  const target = OPENCLAW_NATIVE_CONTRACT_VERSION;
  if (!/^\d{4}\.\d+\.\d+$/.test(target)) throw new Error("The production runtime must be an exact stable version.");
  const [rootPackageText, bridgePackageText, bridgeReleaseText, lockfile, image] = await Promise.all([
    readFile(join(repoRoot, "package.json"), "utf8"),
    readFile(join(repoRoot, "packages/openclaw-agentos/package.json"), "utf8"),
    readFile(join(repoRoot, "packages/openclaw-agentos/release.json"), "utf8"),
    readFile(join(repoRoot, "pnpm-lock.yaml"), "utf8"),
    readOpenClawProductionConfigPin({ configPath: join(repoRoot, "Dockerfile.railway") })
  ]);
  const gatewayDependencies = JSON.parse(rootPackageText).dependencies;
  const bridge = JSON.parse(bridgePackageText);
  const bridgeTestVersions = JSON.parse(bridgeReleaseText).openClawTestVersions;
  const manifest = LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST;
  const certified = manifest.versions.filter(({ status }) => status === "certified");
  const pins = {
    "supported minimum": OPENCLAW_SUPPORTED_BASELINE_VERSION,
    "recommended runtime": OPENCLAW_RECOMMENDED_VERSION,
    "installer": OPENCLAW_INSTALL_TARGET_VERSION,
    "Gateway client": gatewayDependencies?.["@openclaw/gateway-client"],
    "Gateway protocol": gatewayDependencies?.["@openclaw/gateway-protocol"],
    "bridge SDK dependency": bridge.devDependencies?.openclaw,
    "bridge build": bridge.openclaw?.build?.openclawVersion,
    "bridge build SDK": bridge.openclaw?.build?.pluginSdkVersion,
    "bridge peer runtime": bridge.peerDependencies?.openclaw,
    "bridge plugin API": bridge.openclaw?.compat?.pluginApi,
    "bridge test runtime": Array.isArray(bridgeTestVersions) ? bridgeTestVersions.join(", ") : null,
    "Railway image": image.status === "found" && image.digest ? image.version : null,
    "compatibility manifest recommendation": manifest.recommendedVersion,
    "compatibility manifest certification": certified.length === 1 ? certified[0].version : null
  };
  const mismatches = Object.entries(pins).filter(([, version]) => version !== target)
    .map(([surface, version]) => `${surface} (${version ?? "missing"})`);
  for (const [name, integrity] of [
    ["gateway-client", OPENCLAW_IDENTITY_CONTRACT_GATEWAY_CLIENT_INTEGRITY],
    ["gateway-protocol", OPENCLAW_IDENTITY_CONTRACT_GATEWAY_PROTOCOL_INTEGRITY]
  ]) {
    const sdkLockEntry = `  '@openclaw/${name}@${target}':\n    resolution: {integrity: ${integrity}}`;
    if (!lockfile.includes(sdkLockEntry)) mismatches.push(`locked ${name} identity`);
  }
  if (mismatches.length) {
    throw new Error(`Single OpenClaw runtime alignment requires ${target}. Mismatched surfaces: ${mismatches.join(", ")}.`);
  }
}

async function main() {
  const repoRoot = process.cwd();
  if (process.argv.includes("--check-runtime-policy")) {
    if (process.argv.includes("--plan")) throw new Error("Runtime alignment diagnostics cannot generate a release plan.");
    await requireSingleRuntimeAlignment(repoRoot);
    console.log("Single OpenClaw runtime alignment: PASS.");
    return;
  }

  const freshness = checkCertificationFreshness({ repoRoot });
  if (!freshness.ok || !freshness.expectedVersion || !freshness.certifiedCodeHead) {
    throw new Error(freshness.reason);
  }
  await requirePassingMainCI();
  execFileSync("pnpm", ["audit", "--prod", "--audit-level", "high"], { stdio: ["ignore", 2, 2], timeout: 120_000 });
  const certification = await loadOpenClawCertifiedEvidence({ version: freshness.expectedVersion, repositoryPath: repoRoot });
  if (certification.status !== "found") {
    throw new Error(certification.reason);
  }
  if (certification.evidence?.sourceCommit !== OPENCLAW_IDENTITY_CONTRACT_SOURCE_COMMIT ||
      certification.evidence.buildId !== OPENCLAW_IDENTITY_CONTRACT_BUILD) {
    throw new Error("OpenClaw final certification must identify the exact pinned release build.");
  }

  await requireSingleRuntimeAlignment(repoRoot);
  const { identity } = await verifyOfficialOpenClawRelease({
    version: freshness.expectedVersion,
    githubToken: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN
  });
  if (identity.status !== "verified" || identity.tag !== OPENCLAW_IDENTITY_CONTRACT_TAG ||
      identity.sourceCommit !== OPENCLAW_IDENTITY_CONTRACT_SOURCE_COMMIT ||
      identity.packageIntegrity !== OPENCLAW_IDENTITY_CONTRACT_PACKAGE_INTEGRITY ||
      identity.gatewayClientPackage.integrity !== OPENCLAW_IDENTITY_CONTRACT_GATEWAY_CLIENT_INTEGRITY ||
      identity.gatewayProtocolPackage.integrity !== OPENCLAW_IDENTITY_CONTRACT_GATEWAY_PROTOCOL_INTEGRITY ||
      identity.gatewayClientPackage.version !== freshness.expectedVersion ||
      identity.gatewayProtocolPackage.version !== freshness.expectedVersion) {
    throw new Error("The official OpenClaw package and SDK identities must match the certified production contract.");
  }
  const { version } = JSON.parse(await readFile(join(repoRoot, "packages/agentos/package.json"), "utf8"));
  const evidencePath = join(repoRoot, "docs/evidence", `agentos-${version}-production-acceptance.json`);
  const acceptance = acceptanceSchema.parse(JSON.parse(await readFile(evidencePath, "utf8")));
  if (acceptance.version !== version || acceptance.candidateCommit !== freshness.certifiedCodeHead) {
    throw new Error("Production acceptance must cover the same candidate commit as OpenClaw certification.");
  }

  const pass = (platform: string, check: string) => acceptance.checks[platform]?.[check]?.status === "PASS";
  const pin = await readOpenClawProductionConfigPin({ configPath: join(repoRoot, "Dockerfile.railway") });
  const certifiedPin = certification.evidence?.deploymentPin;
  if (pin.status !== "found" || !pin.digest || certifiedPin?.version !== freshness.expectedVersion ||
      certifiedPin.digest !== pin.digest || acceptance.runtime.packageIntegrity !== identity.packageIntegrity) {
    throw new Error("The approved OpenClaw deployment and package identities must match production pins.");
  }
  const blocker = openClawRuntimePromotionBlocker({
    version: freshness.expectedVersion,
    evidence: {
      identity,
      audit: await auditOpenClawRuntime(identity),
      acceptedArtifact: acceptance.runtime.imageDigest,
      activationArtifact: pin.digest,
      lockSha256: acceptance.runtime.lockSha256,
      platform: acceptance.runtime.platform,
      candidateCommit: acceptance.candidateCommit,
      certifiedCommit: freshness.certifiedCodeHead,
      approved: pass("production-runtime", "artifactApproval"),
      rollbackVerified: pass("production-runtime", "rollback") && pass("production-runtime", "imageSecurity")
    }
  });
  if (blocker) throw new Error(blocker);
  if (process.argv.includes("--check-deployment")) {
    if (!pass("production-runtime", "railwayAcceptance")) throw new Error("Verified Railway platform acceptance is required.");
    console.log(`Railway runtime authorization: PASS for AgentOS ${version} and OpenClaw ${freshness.expectedVersion}.`);
    return;
  }

  const missing = Object.values(cliPlatforms).map(({ platform }) => platform)
    .filter((platform) => !pass(platform, "cleanInstall") || !pass(platform, "updateCheck"));

  if (process.argv.includes("--plan") || process.argv.includes("--publish-npm")) {
    const { releaseArtifact } = acceptance;
    if (!releaseArtifact) throw new Error("The certified release artifact must be identified.");
    const targets = Object.keys(cliPlatforms) as (keyof typeof cliPlatforms)[];
    const cli = targets.filter((target) => pass(cliPlatforms[target].platform, "cleanInstall"));
    const cliProofs = Object.fromEntries(cli.flatMap((target) => {
      const digest = releaseArtifact.cliArchiveProofs[target];
      return digest && pass(cliPlatforms[target].platform, "updateCheck") ? [[target, digest] as const] : [];
    }));
    const cliSmokes = cli.flatMap((target) => cliProofs[target] ? [] : [{ target, runner: cliPlatforms[target].runner }]);
    const desktop = desktopPackages.map(({ name, update, launch, platform, target, checks }) => {
      const provenLaunch = pass(launch, "packagedLaunch");
      const stable = provenLaunch && checks.every((check) => pass(platform, check));
      const candidate = acceptance.desktopPreviewCandidates.some((item) => item === launch);
      return {
        name: `AgentOS-${version}-${name}`,
        update: `AgentOS-${version}-${update}`,
        target,
        channel: stable ? "stable" : provenLaunch || candidate ? "preview" : "withheld",
        verifyInstaller: launch === "windows-x64" || launch === "linux-x64-deb"
      };
    });
    if (process.argv.includes("--publish-npm")) {
      if (missing.length) throw new Error(`Missing CLI package acceptance for ${missing.join(", ")}.`);
      await publishNpm(releaseArtifact, freshness.certifiedCodeHead, cliProofs["linux-x64"]);
      return;
    }
    console.log(JSON.stringify({ version, commit: freshness.certifiedCodeHead, source: releaseArtifact, cli, cliProofs, cliSmokes, desktop }));
    return;
  }

  if (missing.length) throw new Error(`Missing CLI package acceptance for ${missing.join(", ")}.`);
  console.log(`CLI package acceptance: PASS for AgentOS ${version} with OpenClaw ${freshness.expectedVersion}.`);
}

async function sha256(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function publishNpm(source: NonNullable<z.infer<typeof acceptanceSchema>["releaseArtifact"]>, commit: string, digest?: string) {
  if (!digest) throw new Error("The npm tarball requires exact Linux x64 install and update acceptance.");
  const run = JSON.parse(execFileSync("gh", ["api", `repos/SapienXai/AgentOS/actions/runs/${source.runId}`], { encoding: "utf8", timeout: 30_000 }));
  const artifact = JSON.parse(execFileSync("gh", ["api", `repos/SapienXai/AgentOS/actions/artifacts/${source.id}`], { encoding: "utf8", timeout: 30_000 }));
  if (run.head_sha !== commit || run.conclusion !== "success" || run.path !== ".github/workflows/release-agentos.yml" ||
      artifact.workflow_run?.id !== source.runId || artifact.name !== "finalized-agentos-release" ||
      artifact.digest !== `sha256:${source.sha256}` || artifact.expired !== false) {
    throw new Error("The npm candidate artifact does not match certified provenance.");
  }
  const directory = await mkdtemp(join(tmpdir(), "agentos-npm-release-"));
  try {
    const zip = join(directory, "release.zip");
    const tarball = join(directory, "agentos-linux-x64.tgz");
    const output = openSync(zip, "w", 0o600);
    try {
      execFileSync("gh", ["api", `repos/SapienXai/AgentOS/actions/artifacts/${source.id}/zip`], {
        stdio: ["ignore", output, 2], timeout: 180_000
      });
    } finally {
      closeSync(output);
    }
    if (await sha256(zip) !== source.sha256) throw new Error("The release archive digest changed.");
    execFileSync("unzip", ["-jq", zip, "agentos-linux-x64.tgz", "-d", directory], { timeout: 60_000 });
    if (await sha256(tarball) !== digest) throw new Error("The npm tarball digest changed.");
    execFileSync("npm", ["publish", tarball, "--access", "public", "--ignore-scripts"], { stdio: "inherit", timeout: 180_000 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`Production release gate: FAIL. ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
