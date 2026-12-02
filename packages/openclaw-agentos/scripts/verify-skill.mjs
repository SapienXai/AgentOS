import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const openclaw = path.resolve(import.meta.dirname, "../node_modules/openclaw/openclaw.mjs");
const canonical = path.resolve(import.meta.dirname, "../skills/agentos");
const { skill } = JSON.parse(readFileSync(new URL("../release.json", import.meta.url)));
const published = process.argv.includes("--registry");
const home = mkdtempSync(path.join(os.tmpdir(), "agentos-skill-smoke-"));
const state = path.join(home, "state");
const env = {
  PATH: process.env.PATH,
  HOME: home,
  OPENCLAW_STATE_DIR: state,
  OPENCLAW_CONFIG_PATH: path.join(state, "openclaw.json"),
  NO_COLOR: "1"
};
const cli = (...args) => execFileSync(process.execPath, [openclaw, ...args], { env, cwd: home, encoding: "utf8", timeout: 120_000 });
try {
  cli("skills", "install", ...(published ? ["@sapienx/agentos", "--version", skill.version] : [canonical, "--as", "agentos"]));
  const info = JSON.parse(cli("skills", "info", "agentos", "--json"));
  assert.equal(info.eligible, true);
  assert.equal(info.modelVisible, true);
  assert.equal(info.userInvocable, true);
  for (const file of ["SKILL.md", "references/recovery.md"]) {
    assert.deepEqual(readFileSync(path.join(info.baseDir, file)), readFileSync(path.join(canonical, file)));
  }
  console.log(`PASS: native install and skill parity (${published ? "public ClawHub" : "release candidate"})`);
} finally {
  rmSync(home, { recursive: true, force: true });
}
