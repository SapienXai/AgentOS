import "server-only";

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { buildVerifiedOpenClawNpmEnv } from "@/lib/openclaw/install";
import { compareOpenClawReleaseVersions, isOwnerRuntimeVersion, isStableOpenClawRelease, OPENCLAW_NPM_REGISTRY_URL } from "./release-discovery";
import type { ReleaseWatcherFetch } from "./release-discovery";

export type OwnerNpmRelease = {
  version: string;
  packageIntegrity: string;
  tarball: string;
};

async function readRegistry(path: string, fetchImpl: ReleaseWatcherFetch = fetch) {
  const response = await fetchImpl(OPENCLAW_NPM_REGISTRY_URL + path, {
    headers: { Accept: "application/vnd.npm.install-v1+json" },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(8_000)
  });
  if (!response.ok) throw new Error("The official npm registry could not verify this OpenClaw package.");
  return response.json();
}

export async function readLatestOwnerNpmRelease(fetchImpl?: ReleaseWatcherFetch) {
  const tags = await readRegistry("/-/package/openclaw/dist-tags", fetchImpl);
  const version = tags?.latest;
  return isOwnerRuntimeVersion(version) && isStableOpenClawRelease(version) ? version : null;
}

export async function listOwnerNpmReleases(includeBeta: boolean) {
  const packument = await readRegistry("/openclaw");
  return Object.keys(packument?.versions ?? {}).filter(isOwnerRuntimeVersion)
    .filter((version) => includeBeta || isStableOpenClawRelease(version))
    .sort((a, b) => compareOpenClawReleaseVersions(b, a))
    .slice(0, 12);
}

export async function verifyOwnerNpmRelease(version: string, fetchImpl?: ReleaseWatcherFetch): Promise<OwnerNpmRelease | null> {
  if (!isOwnerRuntimeVersion(version)) return null;
  const metadata = await readRegistry(`/openclaw/${version}`, fetchImpl);
  const tarball = `${OPENCLAW_NPM_REGISTRY_URL}/openclaw/-/openclaw-${version}.tgz`;
  const integrity = metadata?.dist?.integrity;
  if (metadata?.name !== "openclaw" || metadata.version !== version || metadata.dist?.tarball !== tarball ||
      typeof integrity !== "string" || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) return null;
  return { version, packageIntegrity: integrity, tarball };
}

/** Give the native updater the reviewed bytes while npm resolves their dependencies normally. */
export async function stageOwnerNpmRelease(release: OwnerNpmRelease, directory: string, npmConfig: string) {
  const archive = path.join(directory, `openclaw-${release.version}.tgz`);
  await promisify(execFile)("npm", [
    "pack", release.tarball, "--ignore-scripts", "--registry", OPENCLAW_NPM_REGISTRY_URL,
    "--pack-destination", directory, "--json"
  ], {
    cwd: directory, env: buildVerifiedOpenClawNpmEnv(npmConfig, process.env),
    timeout: 120_000, maxBuffer: 4 * 1024 * 1024
  });
  const digest = createHash("sha512");
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  if (`sha512-${digest.digest("base64")}` !== release.packageIntegrity) {
    throw new Error("The downloaded OpenClaw archive does not match the reviewed npm integrity.");
  }
  return `file:${archive}`;
}
