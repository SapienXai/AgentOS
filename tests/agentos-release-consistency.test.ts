import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const rootDir = process.cwd();
const releaseCheckScript = path.join(rootDir, "packages/agentos/scripts/check-release-consistency.mjs");
const releaseCheckFiles = [
  "package.json",
  "README.md",
  "SECURITY.md",
  "docs/agentos-clean-install-smoke-checklist.md",
  "docs/release-notes-agentos-template.md",
  "install.sh",
  "install.ps1",
  ".github/workflows/ci.yml",
  ".github/workflows/release-agentos.yml",
  ".github/workflows/publish-agentos.yml",
  ".github/workflows/desktop-release.yml",
  "apps/desktop/src-tauri/Cargo.toml",
  "apps/desktop/src-tauri/tauri.conf.json",
  "scripts/desktop/finalize-release-assets.mjs",
  "scripts/mission-control-browser-smoke.mjs",
  "packages/agentos/package.json",
  "packages/agentos/README.md",
  "packages/agentos/bin/agentos.js",
  "packages/agentos/bin/update.js",
  "packages/agentos/scripts/check-release-consistency.mjs",
  "packages/agentos/scripts/prepare-bundle.mjs",
  "packages/agentos/scripts/run-prepack.mjs",
  "packages/agentos/scripts/smoke-package.mjs",
  "lib/openclaw/runtime-target.json"
];

test("AgentOS release metadata stays consistent", () => {
  const packageVersion = readPackageVersion(rootDir);
  const result = runReleaseCheck(rootDir);

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, new RegExp(`AgentOS release consistency check passed for @sapienx/agentos@${escapeRegExp(packageVersion)}`));
  assert.match(result.stdout, /Root package is private/);
});

test("AgentOS release check rejects stale README version references", async () => {
  const staleVersion = readPackageVersion(rootDir);
  const tempRoot = await copyReleaseCheckFixture();
  const packageJsonPath = path.join(tempRoot, "packages/agentos/package.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as { version: string };
  packageJson.version = "9.9.9";
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");

  const result = runReleaseCheck(tempRoot);

  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    new RegExp(`README\\.md: macOS/Linux AGENTOS_VERSION example uses ${escapeRegExp(staleVersion)}, expected 9\\.9\\.9`)
  );
  assert.match(
    result.stderr,
    new RegExp(`README\\.md: release tag example uses ${escapeRegExp(staleVersion)}, expected 9\\.9\\.9`)
  );
});

test("AgentOS release check rejects missing root Node engine", async () => {
  const tempRoot = await copyReleaseCheckFixture();
  const packageJsonPath = path.join(tempRoot, "package.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as { engines?: Record<string, string> };
  delete packageJson.engines;
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");

  const result = runReleaseCheck(tempRoot);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /package\.json: engines\.node is undefined, expected ">=24\.22\.1 <25 \|\| >=26\.12\.1"/);
});

test("AgentOS release check rejects Desktop version drift before packaging", async () => {
  const tempRoot = await copyReleaseCheckFixture();
  const configPath = path.join(tempRoot, "apps/desktop/src-tauri/tauri.conf.json");
  const config = JSON.parse(await readFile(configPath, "utf8")) as { version: string };
  config.version = "9.9.9";
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");

  const result = runReleaseCheck(tempRoot);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /tauri\.conf\.json: version is "9\.9\.9", expected "\d+\.\d+\.\d+"/);
});

test("AgentOS release check rejects vague README Node prerequisites", async () => {
  const tempRoot = await copyReleaseCheckFixture();
  const readmePath = path.join(tempRoot, "README.md");
  const readme = await readFile(readmePath, "utf8");
  await writeFile(readmePath, readme.replaceAll("- Node.js 24.22.1+ or 26.12.1+", "- A recent Node.js runtime"), "utf8");

  const result = runReleaseCheck(tempRoot);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /README\.md: Expected to find "- Node\.js 24\.22\.1\+ or 26\.12\.1\+"/);
});

test("AgentOS release check rejects stale or missing OpenClaw target documentation", async () => {
  const tempRoot = await copyReleaseCheckFixture();
  const paths = ["README.md", "packages/agentos/README.md", "docs/agentos-clean-install-smoke-checklist.md"];
  for (const relativePath of paths) {
    const filePath = path.join(tempRoot, relativePath);
    const contents = await readFile(filePath, "utf8");
    assert.match(contents, /OpenClaw development target:/);
    await writeFile(filePath, contents.replace(/OpenClaw development target:[^\n]+/, "OpenClaw development target: 2026.1.1."), "utf8");
  }
  const result = runReleaseCheck(tempRoot);
  assert.notEqual(result.status, 0);
  for (const relativePath of paths) assert.ok(result.stderr.includes(relativePath));
  assert.match(result.stderr, /OpenClaw development target/);
});

function runReleaseCheck(repoRoot: string) {
  return spawnSync(process.execPath, [releaseCheckScript, "--repo-root", repoRoot], {
    cwd: rootDir,
    encoding: "utf8"
  });
}

async function copyReleaseCheckFixture() {
  const tempRoot = await mkdtemp(path.join(tmpdir(), "agentos-release-check-"));

  for (const relativePath of releaseCheckFiles) {
    const sourcePath = path.join(rootDir, relativePath);
    const targetPath = path.join(tempRoot, relativePath);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await cp(sourcePath, targetPath);
  }

  return tempRoot;
}

function readPackageVersion(repoRoot: string) {
  const packageJson = JSON.parse(readFileSync(path.join(repoRoot, "packages/agentos/package.json"), "utf8")) as {
    version: string;
  };

  return packageJson.version;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("unified release checks the plugin, skill, CLI fixture and desktop lock", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "agentos-sync-"));
  t.after(async () => (await import("node:fs/promises")).rm(dir, { recursive: true, force: true }));
  for (const file of ["packages/agentos/package.json", "packages/openclaw-agentos/package.json",
    "packages/openclaw-agentos/openclaw.plugin.json", "packages/openclaw-agentos/release.json",
    "apps/desktop/src-tauri/tauri.conf.json", "apps/desktop/src-tauri/Cargo.toml", "apps/desktop/src-tauri/Cargo.lock",
    "README.md", "packages/agentos/README.md", "packages/openclaw-agentos/README.md"]) {
    await cp(path.join(rootDir, file), path.join(dir, file));
  }
  const run = (...args: string[]) => spawnSync(process.execPath, [path.join(rootDir, "scripts/sync-release.mjs"), ...args], { cwd: dir, encoding: "utf8" });
  for (const file of ["Cargo.toml", "Cargo.lock"]) {
    const location = path.join(dir, "apps/desktop/src-tauri", file);
    await writeFile(location, (await readFile(location, "utf8")).replace(/\r?\n/g, "\r\n"));
  }
  assert.equal(run("invalid").status, 1);
  assert.equal(run("9.8.7").status, 0);
  const metadata = path.join(dir, "packages/openclaw-agentos/release.json");
  const release = JSON.parse(await readFile(metadata, "utf8"));
  assert.equal(release.skill.version, "9.8.7");
  assert.equal(release.agentOsSmokeVersion, "9.8.7");
  assert.match(await readFile(path.join(dir, "apps/desktop/src-tauri/Cargo.lock"), "utf8"), /agentos-desktop"\r\nversion = "9\.8\.7"/);
  release.skill.version = "0.0.1";
  await writeFile(metadata, JSON.stringify(release));
  assert.match(run().stderr, /Version drift.*release.json/);
});

test("npm prepack can validate release versions from the CLI package directory", () => {
  const result = spawnSync(process.execPath, [releaseCheckScript], {
    cwd: path.join(rootDir, "packages/agentos"), encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
});
