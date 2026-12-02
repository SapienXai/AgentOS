import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";
import {
  buildAgentOsDoctorArgs,
  buildAgentOsStartArgs,
  buildAgentOsStatusArgs,
  resolveAgentOsTarget,
  runAgentOsCommand
} from "../src/launcher.ts";

test("builds only the supported AgentOS start arguments", () => {
  assert.deepEqual(buildAgentOsStartArgs({ port: "3100", host: "127.0.0.1", plain: true }, true), [
    "start",
    "--port",
    "3100",
    "--host",
    "127.0.0.1",
    "--open",
    "--plain"
  ]);
});

test("builds status and doctor arguments without arbitrary passthrough", () => {
  assert.deepEqual(buildAgentOsStatusArgs({ port: "3100", host: "localhost" }), [
    "status",
    "--port",
    "3100",
    "--host",
    "localhost"
  ]);
  assert.deepEqual(buildAgentOsDoctorArgs({ deep: true, json: true, port: "3100" }), [
    "doctor",
    "--deep",
    "--json",
    "--port",
    "3100"
  ]);
});

test("requires an absolute usable executable for AGENTOS_BIN", () => {
  assert.equal(resolveAgentOsTarget({ AGENTOS_BIN: "agentos", PATH: "" }), null);
});

test("delegates to an explicit AgentOS executable and propagates its exit code", async () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "agentos-plugin-test-"));
  const fakeAgentOs = path.join(tempDir, "agentos.js");

  writeFileSync(
    fakeAgentOs,
    `process.exit(process.argv[4] === "literal;argument&value" ? 7 : 8);\n`,
    { mode: 0o600 }
  );

  try {
    const exitCode = await runAgentOsCommand(["status", "--host", "literal;argument&value"], {
      AGENTOS_BIN: fakeAgentOs,
      PATH: ""
    });

    assert.equal(exitCode, 7);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("rejects an unusable explicit path without falling through to PATH", () => {
  assert.equal(resolveAgentOsTarget({ AGENTOS_BIN: "missing", PATH: process.env.PATH }), null);
});

test("returns a conventional exit code when the child exits on a signal", {
  skip: process.platform === "win32"
}, async (t) => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "agentos-signal-test-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const entry = path.join(temp, "agentos.js");
  writeFileSync(entry, 'process.kill(process.pid, "SIGTERM");\n');
  assert.equal(await runAgentOsCommand(["version"], { AGENTOS_BIN: entry }), 143);
});

test("resolves Windows npm and pnpm shims to their Node entry without executing the shim", {
  skip: process.platform !== "win32"
}, (t) => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "agentos-shim-test-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const modules = path.join(temp, "node_modules");
  const nodeEntry = path.join(modules, "@sapienx", "agentos", "bin", "agentos.js");
  mkdirSync(path.dirname(nodeEntry), { recursive: true });
  writeFileSync(nodeEntry, "process.exit(0);\n");
  const projectBin = path.join(modules, ".bin");
  mkdirSync(projectBin);
  writeFileSync(path.join(temp, "agentos.cmd"), String.raw`"%dp0%\node_modules\@sapienx\agentos\bin\agentos.js" %*`);
  writeFileSync(path.join(projectBin, "agentos.cmd"), String.raw`"%~dp0\..\@sapienx\agentos\bin\agentos.js" %*`);
  for (const directory of [temp, projectBin]) {
    assert.deepEqual(resolveAgentOsTarget({ Path: `"${directory}"` }), {
      command: process.execPath, argsPrefix: [nodeEntry], source: "path"
    });
  }
  const storeEntry = path.join(temp, "global", "5", "node_modules", "@sapienx", "agentos", "bin", "agentos.js");
  mkdirSync(path.dirname(storeEntry), { recursive: true });
  writeFileSync(storeEntry, "process.exit(0);\n");
  writeFileSync(path.join(temp, "agentos.cmd"), String.raw`"%~dp0\global\5\node_modules\@sapienx\agentos\bin\agentos.js" %*`);
  assert.deepEqual(resolveAgentOsTarget({ Path: temp }), {
    command: process.execPath, argsPrefix: [storeEntry], source: "path"
  });
  const unrecognized = path.join(temp, "custom.cmd");
  writeFileSync(unrecognized, "@echo off\n");
  assert.equal(resolveAgentOsTarget({ AGENTOS_BIN: unrecognized }), null);
});
