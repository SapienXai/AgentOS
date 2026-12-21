import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { createDisposableOpenClawEnvironment, stopDisposableProcess } from "./disposable-openclaw-env";
import type { OpenClawRuntimeProviderFixture } from "../openclaw-runtime-provider-fixture";

// Run only from a clean build in a disposable checkout. No API interceptions.
export async function proveChatReload(input: {
  root: string; port: number; gatewayPort: number; token: string;
  configPath: string; stateDir: string; provider: OpenClawRuntimeProviderFixture;
}) {
  const token = randomUUID();
  const url = "http://127.0.0.1:" + input.port;
  const browser = await chromium.launch();
  const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(input.port)], {
    env: createDisposableOpenClawEnvironment({
      homeDir: path.join(input.root, "home"),
      overrides: {
        NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", AGENTOS_API_TOKEN: token,
        AGENTOS_RUNTIME_DIR: path.join(input.root, "browser-runtime"),
        AGENTOS_OPENCLAW_GATEWAY_TOKEN: input.token, AGENTOS_OPENCLAW_GATEWAY_URL: "ws://127.0.0.1:" + input.gatewayPort,
        OPENCLAW_CONFIG_PATH: input.configPath, OPENCLAW_STATE_DIR: input.stateDir
      }
    }),
    stdio: "ignore"
  });
  try {
    const page = await browser.newPage();
    const endpoint = url + "/api/agents/main/chat";
    await expect.poll(async () => {
      const reply = await fetch(endpoint, { redirect: "error", signal: AbortSignal.timeout(2000) }).catch(() => null);
      return app.exitCode === null && reply?.status === 401;
    }, { timeout: 15000 }).toBe(true);
    await page.context().addCookies([{ name: "agentos_api_token", url, value: token, httpOnly: true, sameSite: "Strict" }]);
    let posts = 0;
    page.on("request", request => {
      if (request.method() === "POST" && request.url().split("?")[0] === endpoint) posts++;
    });
    const peer = await browser.newPage();
    await peer.context().addCookies([{ name: "agentos_api_token", url, value: token, httpOnly: true, sameSite: "Strict" }]);
    let peerPosts = 0;
    peer.on("request", request => {
      if (request.method() === "POST" && request.url().split("?")[0] === url + "/api/agents/peerproof/chat") peerPosts++;
    });
    await Promise.all([page.goto(url + "/chat?employee=main"), peer.goto(url + "/chat?employee=peerproof")]);
    const peerDraft = peer.locator('textarea[name="message"]:visible');
    await peerDraft.fill("PROOF_PEER");
    const draft = page.locator('textarea[name="message"]:visible');
    const before = input.provider.stats.completionCount;
    await draft.fill("PROOF_BUSY");
    await draft.press("Enter");
    await expect.poll(() => input.provider.stats.completionCount > before &&
      input.provider.stats.lastPrompt.includes("PROOF_BUSY"), { timeout: 15000 }).toBe(true);
    await expect(page.getByRole("combobox", { name: "Send next message as" })).toHaveValue("followup");
    await draft.fill("PROOF_NEXT");
    await draft.press("Enter");
    // The first turn can also be pending during preparation. Require the second input.
    const queue = page.locator(".chat-queue");
    await expect(queue).toBeVisible({ timeout: 8000 });
    await expect(queue).toContainText("PROOF_NEXT", { timeout: 8000 });
    await peerDraft.press("Enter");
    await expect.poll(() => input.provider.stats.lastPrompt.includes("PROOF_PEER"), { timeout: 8000 }).toBe(true);
    await expect(page.getByRole("region", { name: "Reply progress" })).toBeVisible();
    await page.context().setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await expect(page.getByText(/Connection interrupted/)).toBeVisible({ timeout: 8000 });
    await expect(page.getByRole("button", { name: "Stop reply" })).toHaveCount(0);
    const peerTimeline = peer.getByRole("region", { name: "Conversation messages" });
    await expect(peerTimeline.getByText("PEER_RESPONSE", { exact: true })).toBeVisible({ timeout: 15000 });
    await page.context().setOffline(false);
    await page.reload();
    const timeline = page.getByRole("region", { name: "Conversation messages" });
    for (const text of ["NEXT_RESPONSE", "PROOF_BUSY", "PROOF_NEXT", "ORIGINAL_RESPONSE"]) {
      await expect(timeline.getByText(text, { exact: true })).toHaveCount(1, { timeout: 25000 });
    }
    assert.equal(posts, 2);
    assert.equal(peerPosts, 1);
    await expect(timeline.getByText(/PEER_RESPONSE|PROOF_PEER/)).toHaveCount(0);
    await expect(peerTimeline.getByText(/NEXT_RESPONSE|ORIGINAL_RESPONSE|PROOF_BUSY|PROOF_NEXT/)).toHaveCount(0);
    assert.equal(input.provider.stats.completionCount, before + 3);
  } finally {
    await Promise.all([browser.close(), stopDisposableProcess(app)]);
  }
}
