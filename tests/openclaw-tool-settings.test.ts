import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setOpenClawAdapterForTesting, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import {
  readOpenClawToolSettings,
  updateOpenClawToolSettings
} from "@/lib/openclaw/application/tool-settings-service";

afterEach(() => setOpenClawAdapterForTesting(null));

const initial = {
  valid: true, hash: "revision-1",
  config: {
    gateway: { mode: "remote" },
    browser: { enabled: true, cdpPort: 9222 },
    tools: { web: { fetch: { enabled: true, maxChars: 5000 }, search: { enabled: false, provider: "example" } } }
  }
};
const input = { browserEnabled: false, webFetchEnabled: true, webSearchEnabled: true };

function gateway(...responses: unknown[]) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  setOpenClawAdapterForTesting({
    async call(method: string, params: Record<string, unknown>, options: { allowCliFallback?: boolean }) {
      assert.equal(options.allowCliFallback, false);
      calls.push({ method, params });
      const result = responses.shift();
      if (result instanceof Error) throw result;
      return result;
    }
  } as unknown as OpenClawAdapter);
  return calls;
}

test("tool settings read only the Gateway projection and patch only changed flags with baseHash", async () => {
  const calls = gateway(initial, initial, { ok: true }, {
    valid: true, hash: "revision-2",
    config: { browser: { enabled: false }, tools: { web: { fetch: { enabled: true }, search: { enabled: true } } } }
  });
  assert.deepEqual(await readOpenClawToolSettings(), { browserEnabled: true, webFetchEnabled: true, webSearchEnabled: false });
  assert.deepEqual(await updateOpenClawToolSettings(input), input);
  assert.deepEqual(calls.map(c => c.method), ["config.get", "config.get", "config.patch", "config.get"]);
  assert.equal(calls[2].params.baseHash, "revision-1");
  assert.deepEqual(JSON.parse(String(calls[2].params.raw)), {
    browser: { enabled: false }, tools: { web: { search: { enabled: true } } }
  });
});

test("tool settings fail closed for unknown snapshots and never replay ambiguous writes", async () => {
  for (const snapshot of [null, {}, { ...initial, valid: false }, { ...initial, hash: "" }, { ...initial, config: [] }]) {
    const calls = gateway(snapshot);
    await assert.rejects(updateOpenClawToolSettings(input), /configuration/i);
    assert.deepEqual(calls.map(c => c.method), ["config.get"]);
  }
  for (const response of [new Error("private detail"), { ok: false }, { ok: true }]) {
    const calls = gateway(initial, response, initial);
    await assert.rejects(updateOpenClawToolSettings(input), /refresh/i);
    assert.equal(calls.filter(c => c.method === "config.patch").length, 1);
  }
});

test("unchanged explicit tool settings skip the write", async () => {
  const calls = gateway(initial);
  await updateOpenClawToolSettings({ browserEnabled: true, webFetchEnabled: true, webSearchEnabled: false });
  assert.deepEqual(calls.map(c => c.method), ["config.get"]);
});

test("one toggle preserves unrelated settings changed since the page loaded", async () => {
  const calls = gateway(initial, { ok: true }, {
    ...initial, config: { ...initial.config, browser: { enabled: false } }
  });
  assert.deepEqual(await updateOpenClawToolSettings({ browserEnabled: false }), {
    browserEnabled: false, webFetchEnabled: true, webSearchEnabled: false
  });
  assert.deepEqual(JSON.parse(String(calls[1].params.raw)), { browser: { enabled: false } });
});
