import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const [, , cliPath, artifact, corePath, previousVersion, previousCli] = process.argv;
assert.ok(cliPath && artifact && corePath, "Pass the OpenClaw entry, ClawPack artifact, and AgentOS CLI entry.");
const temp = mkdtempSync(path.join(os.tmpdir(), "agentos-native-smoke-"));
const upstream = path.resolve(cliPath);
const core = path.resolve(corePath);
const sourceSkill = path.resolve(import.meta.dirname, "../skills/agentos");
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
const { version: coreVersion } = JSON.parse(readFileSync(path.join(core, "../../package.json")));
const registryInstall = artifact.startsWith("clawhub:");
const pluginSpec = registryInstall ? artifact : path.resolve(artifact);
const installFlags = registryInstall ? [] : ["--force"];
const platformEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(PATH|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|PATHEXT|WINDIR|TEMP|TMPDIR|TMP)$/i.test(name)));

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function profile(name, gatewayPort) {
  const home = path.join(temp, name);
  const state = path.join(home, "state");
  const config = path.join(state, "openclaw.json");
  mkdirSync(state, { recursive: true });
  writeFileSync(config, JSON.stringify({
    gateway: { mode: "local", bind: "loopback", port: gatewayPort },
    session: { scope: "per-sender" }
  }));
  return {
    ...platformEnv,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    OPENCLAW_STATE_DIR: state,
    OPENCLAW_CONFIG_PATH: config,
    OPENCLAW_DISABLE_BUNDLED_PLUGINS: "1",
    AGENTOS_INSTALL_ROOT: path.join(home, "core"),
    CI: "true",
    NO_COLOR: "1"
  };
}

function openclaw(env, args, expectedCode = 0, entry = upstream) {
  const run = spawnSync(process.execPath, [entry, ...args], {
    env, cwd: env.HOME, encoding: "utf8", timeout: 120_000, windowsHide: true
  });
  assert.ifError(run.error);
  assert.equal(run.status, expectedCode, `OpenClaw ${args.join(" ")}\n${run.stdout}\n${run.stderr}`);
  return { stdout: run.stdout, stderr: run.stderr };
}

function checkSkill(env) {
  const result = JSON.parse(openclaw(env, ["skills", "info", "agentos", "--json"]).stdout);
  assert.equal(result.eligible, true);
  assert.equal(result.modelVisible, true);
  assert.equal(result.userInvocable, true);
  for (const file of ["SKILL.md", "references/recovery.md"]) {
    assert.deepEqual(readFileSync(path.join(result.baseDir, file)), readFileSync(path.join(sourceSkill, file)));
  }
}

try {
  const env = profile("fresh", await unusedPort());
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const runtimeVersion = openclaw(env, ["--version"]).stdout.trim();
  if (previousVersion) {
    const previousRuntime = previousCli ? path.resolve(previousCli) : upstream;
    const upgrade = profile("upgrade", await unusedPort());
    openclaw(upgrade, [
      "plugins", "install", `clawhub:@sapienx/openclaw-agentos@${previousVersion}`, "--accept-capabilities"
    ], 0, previousRuntime);
    openclaw(upgrade, ["config", "set", "plugins.entries.agentos.config", "{}"], 0, previousRuntime);
    const before = JSON.parse(readFileSync(upgrade.OPENCLAW_CONFIG_PATH));
    openclaw(upgrade, ["plugins", "install", path.resolve(artifact), "--force", "--no-enable", "--accept-capabilities"]);
    const after = JSON.parse(readFileSync(upgrade.OPENCLAW_CONFIG_PATH));
    assert.deepEqual(after.plugins.entries.agentos, before.plugins.entries.agentos);
    assert.deepEqual(after.plugins.allow, before.plugins.allow);
    assert.deepEqual(after.session, before.session);
    assert.equal(JSON.parse(readFileSync(path.join(upgrade.OPENCLAW_STATE_DIR, "extensions/agentos/package.json"))).version, version);
    assert.equal(openclaw({ ...upgrade, AGENTOS_BIN: core }, ["agentos", "version"]).stdout.trim(), coreVersion);
    console.log(`PASS: public ${previousVersion} → ${version} upgrade and configuration preservation`);
  }

  openclaw(env, ["plugins", "install", pluginSpec, ...installFlags, "--accept-capabilities"]);
  const marker = path.join(env.HOME, "invocations.log");
  const fixture = path.join(env.HOME, "agentos.js");
  writeFileSync(fixture, `require("node:fs").appendFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`);
  const fixtureEnv = { ...env, AGENTOS_BIN: fixture };
  assert.match(openclaw(fixtureEnv, ["agentos", "--help"]).stdout, /doctor\s+Run AgentOS/);
  openclaw(fixtureEnv, ["--version"]);
  assert.throws(() => readFileSync(marker), { code: "ENOENT" });
  openclaw(fixtureEnv, ["agentos"]);
  openclaw(fixtureEnv, ["agentos", "open", "--plain"]);
  openclaw(fixtureEnv, ["agentos", "start", "--port", "3101"]);
  assert.deepEqual(readFileSync(marker, "utf8").trim().split(/\r?\n/).map(JSON.parse), [
    ["start", "--open"], ["start", "--open", "--plain"], ["start", "--port", "3101"]
  ]);
  const emptyPath = path.join(env.HOME, "empty-path");
  mkdirSync(emptyPath);
  const missing = openclaw({ ...env, [pathKey]: emptyPath }, ["agentos", "version"], 127);
  assert.match(missing.stderr, /AgentOS CLI is unavailable/);

  let installed = { ...env, AGENTOS_BIN: core };
  if (process.platform === "win32") {
    const bin = path.join(env.HOME, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "agentos.cmd"), `@echo off\r\nsetlocal\r\nnode "${core}" %*\r\n`);
    installed = { ...env, [pathKey]: `${bin};${env[pathKey]}` };
  } else {
    const openClawBin = path.resolve(upstream, "../../.bin/openclaw");
    installed.OPENCLAW_BIN = openClawBin;
  }
  assert.equal(openclaw(installed, ["agentos", "version"]).stdout.trim(), coreVersion);
  checkSkill(env);
  console.log(`PASS: ${runtimeVersion} native commands, idle delegation, missing CLI, and bundled skill on ${process.platform}`);
  if (previousVersion) {
    const standalone = profile("standalone", await unusedPort());
    openclaw(standalone, ["skills", "install", sourceSkill, "--as", "agentos"]);
    checkSkill(standalone);
    console.log("PASS: standalone native skill installation, eligibility, and exact reference bytes");
  }

  const port = String(await unusedPort());
  const report = openclaw(installed, ["agentos", "doctor", "--deep", "--port", port]);
  assert.match(report.stdout, /AGENTOS DOCTOR/);
  const doctor = JSON.parse(openclaw(installed, ["agentos", "doctor", "--deep", "--json", "--port", port]).stdout);
  assert.equal(doctor.deep, true);
  assert.equal(doctor.targetUrl, `http://localhost:${port}`);
  const gateway = doctor.checks.find(({ label }) => label === "Gateway");
  assert.ok(["disabled", "warning", "failed"].includes(gateway?.state),
    `Invalid offline Gateway report: ${JSON.stringify(gateway)}`);
  if (process.platform !== "win32") {
    assert.equal(doctor.checks.find(({ label }) => label === "OpenClaw")?.state, "ok");
    assert.equal(doctor.checks.find(({ label }) => label === "Required methods")?.state, "warning");
  }
  console.log("PASS: truthful offline Gateway and machine-readable diagnostics");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
