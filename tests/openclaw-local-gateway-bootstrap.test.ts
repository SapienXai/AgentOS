import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeLocalGatewayBootstrapConfig } from "@/lib/openclaw/client/local-gateway-bootstrap";

test("offline bootstrap sends private CLI input, preserves explicit settings and cleans failed attempts", async t => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-bootstrap-test-"));
  const previous = process.env.OPENCLAW_CONFIG_PATH;
  const config = join(dir, "fixture.json");
  process.env.OPENCLAW_CONFIG_PATH = config;
  t.after(async () => {
    if (previous === undefined) delete process.env.OPENCLAW_CONFIG_PATH;
    else process.env.OPENCLAW_CONFIG_PATH = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const secret = "fixture-private";
  let batch = "";
  await writeLocalGatewayBootstrapConfig(secret, async args => {
    assert.deepEqual(args.slice(0, 3), ["config", "set", "--batch-file"]);
    assert.equal(args.join(" ").includes(secret), false);
    batch = args[3];
    if (process.platform !== "win32") assert.equal((await stat(batch)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(batch, "utf8")), [
      { path: "gateway.mode", value: "local" }, { path: "gateway.auth.mode", value: "token" },
      { path: "gateway.auth.token", value: secret }, { path: "browser.enabled", value: true },
      { path: "browser.defaultProfile", value: "openclaw" }, { path: "tools.web.fetch.enabled", value: false },
      { path: "tools.web.search.enabled", value: false }
    ]);
    return true;
  });
  await assert.rejects(stat(batch), { code: "ENOENT" });
  const authored = JSON.stringify({
    browser: { enabled: false, defaultProfile: "custom" }, tools: { web: { fetch: { enabled: true }, search: { enabled: true } } }
  });
  await writeFile(config, authored);
  await assert.rejects(writeLocalGatewayBootstrapConfig(secret, async args => {
    batch = args[3];
    assert.equal(JSON.parse(await readFile(batch, "utf8")).length, 3);
    return false;
  }), /could not confirm/);
  await assert.rejects(stat(batch), { code: "ENOENT" });
  assert.equal(await readFile(config, "utf8"), authored);
});
