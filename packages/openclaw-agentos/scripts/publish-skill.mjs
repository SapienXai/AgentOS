import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const { skill } = JSON.parse(readFileSync(path.join(root, "release.json")));
const relativePath = "packages/openclaw-agentos/skills/agentos";
const args = [
  "--registry", "https://clawhub.ai", "skill", "publish", path.join(root, "skills/agentos"),
  "--slug", "agentos", "--owner", "sapienx", "--name", skill.name, "--version", skill.version,
  "--topics", skill.topics, "--changelog", skill.changelog, "--json",
  "--source-repo", "SapienXai/AgentOS",
  "--source-commit", execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  "--source-path", relativePath
];

const cliEnvironment = { ...process.env, CLAWHUB_TOKEN: "" };
const preview = JSON.parse(execFileSync("clawhub", [...args, "--dry-run"], {
  encoding: "utf8", timeout: 120_000, env: cliEnvironment
}));
assert.equal(preview.status, "would-publish");
assert.equal(preview.version, skill.version);
assert.equal(preview.slug, "agentos");
assert.match(preview.fingerprint, /^[a-f0-9]{64}$/);
console.log(JSON.stringify(preview));

if (process.argv.includes("--publish")) {
  assert.equal(process.env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(process.env.GITHUB_REF, "refs/heads/main");
  assert.ok(process.env.CLAWHUB_TOKEN, "The ClawHub skill release requires a GitHub Actions CLAWHUB_TOKEN secret.");
  const authDir = mkdtempSync(path.join(os.tmpdir(), "agentos-clawhub-auth-"));
  try {
    const configPath = path.join(authDir, "config.json");
    writeFileSync(configPath, JSON.stringify({
      registry: "https://clawhub.ai", token: process.env.CLAWHUB_TOKEN
    }), { mode: 0o600 });
    const authenticated = (args) => JSON.parse(execFileSync("clawhub", args, {
      encoding: "utf8",
      timeout: 120_000,
      env: { ...cliEnvironment, CLAWHUB_CONFIG_PATH: configPath }
    }));
    const result = authenticated(args);
    assert.equal(result.version, preview.version);
    assert.equal(result.fingerprint, preview.fingerprint);
    console.log(JSON.stringify(result));

    let stage;
    for (let attempt = 0; attempt < 80; attempt++) {
      const status = authenticated([
        "--registry", "https://clawhub.ai", "skill", "publication", "sapienx/agentos", "--version", skill.version, "--json"
      ]);
      stage = status.publication?.stage;
      if (stage === "published") break;
      if (["checks_failed", "failed", "blocked", "expired", "unavailable"].includes(stage)) {
        throw new Error(`ClawHub skill publication is ${stage}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 15000));
    }
    assert.equal(stage, "published", "ClawHub skill publication did not reach published state within 20 minutes");
    console.log(JSON.stringify({ version: skill.version, state: stage }));
  } finally {
    rmSync(authDir, { recursive: true, force: true });
  }
}
