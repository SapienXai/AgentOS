import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = "packages/openclaw-agentos";
const skillPath = `${root}/skills/agentos`;
const { name, version, openclaw } = JSON.parse(readFileSync(`${root}/package.json`));
const release = JSON.parse(readFileSync(`${root}/release.json`));
const [mode, reference] = process.argv.slice(2);
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const clawhub = (...args) => JSON.parse(execFileSync("clawhub", [
  "--registry", "https://clawhub.ai", ...args, "--json"
], { encoding: "utf8", timeout: 120_000 }));

function compareVersions(left, right) {
  assert.match(left, /^\d+\.\d+\.\d+$/);
  assert.match(right, /^\d+\.\d+\.\d+$/);
  const [major, minor, patch] = left.split(".").map(Number);
  const [previousMajor, previousMinor, previousPatch] = right.split(".").map(Number);
  return (major - previousMajor) || (minor - previousMinor) || (patch - previousPatch);
}

if (mode === "changes") {
  assert.match(reference, /^[a-f0-9]{40}$/);
  const changed = git("diff", "--name-only", reference, "HEAD", "--", root).split("\n");
  const skillChanged = changed.some((file) => file.startsWith(`${skillPath}/`));
  const pluginChanged = changed.some((file) =>
    file.startsWith(`${root}/src/`) ||
    ["package.json", "openclaw.plugin.json", "README.md", "CHANGELOG.md"].some((name) => file === `${root}/${name}`));
  if (pluginChanged || skillChanged) {
    const previous = JSON.parse(git("show", `${reference}:${root}/package.json`)).version;
    // A standalone-only update may leave the existing plugin version in place.
    // The bundle-change evaluation remains visible until the two releases converge.
    if (pluginChanged) {
      const published = clawhub("package", "inspect", name).package.latestVersion;
      assert.ok(compareVersions(version, previous) >= 0 && compareVersions(version, published) > 0,
        "Plugin source, manifest, or shipped documentation changed. Prepare an unpublished plugin version.");
    }
    if (skillChanged) {
      let previousSkill;
      try {
        previousSkill = JSON.parse(git("show", `${reference}:${root}/release.json`)).skill.version;
      } catch {
        previousSkill = previous;
      }
      const published = clawhub("inspect", "sapienx/agentos").latestVersion.version;
      assert.ok(compareVersions(release.skill.version, previousSkill) >= 0 && compareVersions(release.skill.version, published) > 0,
        "Canonical skill changed. Prepare an unpublished standalone version.");
      if (version === previous) console.log("Review required: the canonical skill has changed since the current plugin bundle.");
    }
  }
} else {
  assert.ok(["watch", "plugin", "skill"].includes(mode));
  const plugin = clawhub("package", "inspect", name).package;
  const skill = clawhub("inspect", "sapienx/agentos").latestVersion;
  const issues = [];
  if (mode === "plugin" && (compareVersions(version, plugin.latestVersion) <= 0 ||
    release.previousPluginVersion !== plugin.latestVersion)) {
    issues.push(`Plugin release or upgrade baseline drift: candidate ${version}, expected previous ${release.previousPluginVersion}, registry ${plugin.latestVersion}.`);
  }
  if (mode === "skill" && compareVersions(release.skill.version, skill.version) <= 0) {
    issues.push(`Skill release must advance ${skill.version}; candidate is ${release.skill.version}.`);
  }
  if (mode === "watch") {
    const temp = mkdtempSync(path.join(os.tmpdir(), "agentos-clawhub-watch-"));
    try {
      if (plugin.latestVersion === version) {
        const expected = clawhub("package", "pack", root, "--pack-destination", temp).sha256;
        if (expected !== plugin.artifact.sha256) issues.push("Current plugin artifact bytes differ from ClawHub.");
      }
      if (skill.version === release.skill.version) {
        for (const file of ["SKILL.md", "references/recovery.md"]) {
          const { file: published } = clawhub("inspect", "sapienx/agentos", "--version", skill.version, "--file", file);
          if (!published || !readFileSync(`${skillPath}/${file}`).equals(Buffer.from(published.contentBase64, "base64"))) {
            issues.push(`Canonical skill file differs from ClawHub: ${file}.`);
          }
        }
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    if (plugin.latestVersion !== version) issues.push(`Plugin version drift: source ${version}, registry ${plugin.latestVersion}.`);
    if (skill.version !== release.skill.version) issues.push(`Skill version drift: source ${release.skill.version}, registry ${skill.version}.`);
    if (plugin.compatibility.builtWithOpenClawVersion !== openclaw.build.openclawVersion ||
        plugin.compatibility.pluginApiRange !== openclaw.compat.pluginApi) {
      issues.push("The public plugin SDK build or API range differs from source.");
    }
    const response = await fetch("https://registry.npmjs.org/openclaw/latest", { signal: AbortSignal.timeout(20_000) });
    assert.ok(response.ok, `OpenClaw npm lookup returned HTTP ${response.status}`);
    const stable = (await response.json()).version;
    if (stable !== openclaw.build.openclawVersion) {
      issues.push(`Review OpenClaw ${stable}; the bridge is built with ${openclaw.build.openclawVersion}.`);
      // Probe the new SDK without changing the declared install range or publishing.
      const reports = mkdtempSync(path.join(os.tmpdir(), "agentos-clawhub-inspector-"));
      try {
        const { status, issues: findings } = clawhub("package", "validate", root,
          "--openclaw-version", stable, "--out", reports);
        issues.push(`ClawHub Plugin Inspector for ${stable}: ${status} (${findings.length} findings).`);
      } catch {
        issues.push(`ClawHub Plugin Inspector failed for ${stable}. Review the workflow log.`);
      } finally {
        rmSync(reports, { recursive: true, force: true });
      }
    }
  }
  const lines = [
    "## AgentOS ClawHub release check",
    "",
    `- Plugin source: ${version}, ClawHub: ${plugin.latestVersion}`,
    `- Standalone skill source: ${release.skill.version}, ClawHub: ${skill.version}`,
    ...issues.map((issue) => `- ${issue}`),
    ""
  ];
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
  if (issues.length) process.exitCode = 1;
}
