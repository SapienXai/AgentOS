// Real OpenClaw Telegram plugin, disposable Bot API and model fixtures.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createOfficialBackedOpenClawGatewayClient } from "@/lib/openclaw/client/official-gateway-factory";
import { channelPluginState } from "@/lib/openclaw/application/channel-connect-service";
import { OPENCLAW_TARGET_VERSION } from "@/lib/openclaw/versions";
import { createDisposableOpenClawEnvironment, stopDisposableProcess } from "./lib/disposable-openclaw-env";
import { createOpenClawRuntimeProviderFixture } from "./openclaw-runtime-provider-fixture";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  return address.port;
}

async function certify() {
  const home = await mkdtemp(path.join(os.tmpdir(), "agentos-channel-"));
  const token = randomUUID();
  const nonce = randomUUID();
  const answer = "Received " + nonce;
  const deliveries: Array<{chat_id: number; text: string}> = [];
  const bot = { id: 123456789, is_bot: true, first_name: "Fixture", username: "local_fixture_bot" };
  let sent = false;
  const api = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const method = req.url?.split("/").at(-1)?.toLowerCase();
    let result: unknown = true;
    if (method === "getme") result = bot;
    if (method === "getupdates") {
      await delay(250);
      result = sent ? [] : [9821, 9822].map((id, i) => ({
        update_id: 900 + i, message: {
          message_id: 40 + i, date: Math.floor(Date.now()/1000), text: i ? nonce : "unauthorized",
          chat: { id, type: "private", first_name: "Test" },
          from: { id, first_name: "Test", is_bot: false }
        }
      }));
      sent = true;
    }
    if (method === "sendmessage") {
      const payload = JSON.parse(body);
      deliveries.push({ chat_id: Number(payload.chat_id), text: payload.text });
      result = { message_id: 51, date: Math.floor(Date.now()/1000), chat: { id: Number(payload.chat_id), type: "private" }, from: bot, text: payload.text };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, result }));
  });
  const portServer = createServer();
  const port = await listen(portServer);
  portServer.close();
  const fixture = await createOpenClawRuntimeProviderFixture({ resolveResponse: prompt =>
    ({ content: prompt.includes(nonce) ? answer : "unexpected" }) });
  const client = createOfficialBackedOpenClawGatewayClient({
    url: "ws://127.0.0.1:" + port, token, role: "operator", scopes: ["operator.admin","operator.read"],
    timeoutMs: 10000, clientName: "gateway-client", clientVersion: "0.1.0-agentos-certification", sharedStateMode: "read-only", stateDir: home
  });
  let child: ChildProcess | null = null;
  try {
    const config = path.join(home, "openclaw.json");
    await writeFile(config, JSON.stringify({
      gateway: { mode: "local", bind: "loopback", auth: { mode: "token", token } },
      plugins: { entries: { telegram: { enabled: true } } },
      channels: { telegram: { enabled: true, apiRoot: "http://127.0.0.1:" + await listen(api),
        botToken: "123456789:" + randomUUID().replaceAll("-", ""), dmPolicy: "allowlist", allowFrom: ["9822"], streaming: { mode: "off" } } },
      session: { dmScope: "per-account-channel-peer" },
      bindings: [{ agentId: "support", match: { channel: "telegram", accountId: "default" } }],
      agents: { ownership: "explicit", defaults: { systemAgent: { agentId: "main" }, model: { primary: "fixture/" + fixture.modelId } },
        entries: { main: { workspace: path.join(home,"main") }, support: { workspace: path.join(home,"support") } } },
      models: { providers: { fixture: { baseUrl: fixture.baseUrl, apiKey: randomUUID(), api: "openai-completions",
        models: [{ id: fixture.modelId, name: "Proof", input: ["text"], contextWindow: 32768, maxTokens: 128 }] } } },
      cron: { enabled: false }
    }), { mode: 0o600 });
    const cli = path.resolve("packages/openclaw-agentos/node_modules/openclaw/openclaw.mjs");
    child = spawn(process.execPath, [cli, "gateway", "run", "--port", String(port), "--bind", "loopback"], {
      cwd: home, env: createDisposableOpenClawEnvironment({ homeDir: home, overrides: {
        TMPDIR: home, OPENCLAW_STATE_DIR: path.join(home,"state"), OPENCLAW_CONFIG_PATH: config, OPENCLAW_GATEWAY_TOKEN: token
      } }), stdio: "ignore"
    });
    for (let i=0; i<240 && !deliveries.length; i++) {
      assert.equal(child.exitCode, null, "Disposable Gateway stopped");
      await delay(250);
    }
    await delay(1500);
    assert(sent, "The Telegram plugin did not request updates");
    assert.equal(fixture.stats.completionCount, 1);
    assert.deepEqual(deliveries, [{ chat_id: 9822, text: answer }]);
    const hello = await client.probeNativeHandshake({ timeoutMs: 10000 });
    assert.equal(hello.server?.version, OPENCLAW_TARGET_VERSION);
    const inventory = await client.listPlugins({ timeoutMs: 10000 });
    const telegram = inventory.plugins.find(plugin => plugin.id === "telegram");
    assert.deepEqual(channelPluginState(telegram), { pluginInstalled: true, pluginEnabled: true });
    const sessions = await client.listSessions({ limit: 30 });
    const matches = sessions.sessions.filter(s => s.key?.includes(":telegram:"));
    assert.equal(matches.length, 1);
    assert.equal(matches[0].key, "agent:support:telegram:default:direct:9822");
    console.log("Verified one Telegram fixture delivery and one agent session. No unauthorized completion.");
  } finally {
    client.close("Fixture complete");
    await stopDisposableProcess(child);
    api.closeAllConnections();
    api.close();
    await fixture.close();
    await rm(home, { recursive: true, force: true });
  }
}
certify().catch(error => { console.error(error instanceof assert.AssertionError ? error.message : "Channel verification failed"); process.exitCode = 1; });
