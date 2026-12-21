import { expect, test } from "@playwright/test";
import { CHANNEL_FIXTURE_IDS, ChannelAcceptanceFixture } from "./channel-fixture.mjs";

const { agentId, defaultAgentId } = CHANNEL_FIXTURE_IDS;
const refresh = page => page.evaluate(() => window.dispatchEvent(new Event("focus")));
const progress = page => page.getByRole("region", { name: "Reply progress" });
const stop = page => page.getByRole("button", { name: "Stop reply" });

async function observe(page) {
  await new ChannelAcceptanceFixture().install(page);
  await page.addInitScript(() => {
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url, options) {
        super(url, options);
        if (String(url).includes("/chat?watch=1")) window.chatWatch = this;
      }
    };
  });
  await page.route("**/api/agents/*/chat?watch=1", route =>
    route.fulfill({ contentType: "text/event-stream", body: "retry: 600000\n\n" }));
}

test("quiet hour-long work keeps its last scoped activity across refresh and clears it at handoff", async ({ page }) => {
  await observe(page);
  await page.setViewportSize({ width: 390, height: 844 });
  let run = "first";
  let reads = 0;
  const startedAt = Date.now() - 3700_000;
  await page.route(`**/api/agents/${agentId}/chat`, route => {
    reads++;
    return route.fulfill({ json: { sessionId: "same", messages: [],
      execution: { state: "running", runIds: [run], startedAt } } });
  });
  await page.goto(`/chat?employee=${agentId}`);
  await expect(progress(page).getByRole("timer")).toHaveText(/^1:01:/);
  await page.evaluate(() => {
    window.chatWatch.dispatchEvent(new MessageEvent("activity", {
      data: JSON.stringify({ runId: "first", message: "Using browser…" })
    }));
  });
  await expect(progress(page)).toContainText("Using browser…");
  const before = reads;
  await refresh(page);
  await expect.poll(() => reads).toBeGreaterThan(before);
  await page.waitForTimeout(250);
  await expect(progress(page)).toContainText("Using browser…", { timeout: 1200 });
  run = "second";
  await refresh(page);
  await expect(progress(page)).not.toContainText("Using browser…");
  await expect(stop(page)).toBeInViewport();
});

test("a visible conversation recovers after the fourth retry without a focus event or mutation", async ({ page }) => {
  await observe(page);
  await page.clock.install();
  let reads = 0;
  let writes = 0;
  let restored = false;
  await page.route(`**/api/agents/${agentId}/chat`, route => {
    if (route.request().method() !== "GET") writes++;
    reads++;
    return restored ? route.fulfill({ json: { sessionId: "restored", messages: [],
      execution: { state: "running", runIds: ["long-run"] } } }) : route.fulfill({ status: 503, json: {} });
  });
  await page.goto(`/chat?employee=${agentId}`);
  await expect(page.getByText(/Connection interrupted/)).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await page.clock.fastForward(31_000);
    await page.waitForTimeout(120);
  }
  expect(reads).toBeGreaterThanOrEqual(5);
  expect(reads).toBeLessThanOrEqual(7);
  restored = true;
  await page.clock.fastForward(31_000);
  await expect(progress(page)).toBeVisible({ timeout: 2000 });
  await expect(page.getByText(/Connection interrupted/)).toHaveCount(0);
  expect(writes).toBe(0);
});

// Keep HTTP observers open independently of the Gateway transcript. Each agent
// deliberately uses the same run IDs to catch accidental cross-chat updates.
async function heldTurns(page) {
  await observe(page);
  await page.addInitScript(() => {
    const original = window.fetch;
    const all = window.turns = {};
    window.fetch = async (url, options) => {
      const match = typeof url === "string" && url.match(/^\/api\/agents\/([^/]+)\/chat(?:\?|$)/);
      if (!match || url.includes("conversations=")) return original(url, options);
      const agent = all[match[1]] ??= { posts: [], finished: 0, reads: 0 };
      if (options?.method === "POST") {
        const payload = JSON.parse(options.body);
        const runId = "run-" + agent.posts.length;
        return new Response(new ReadableStream({
          start(controller) {
            agent.posts.push({ ...payload, runId, controller });
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "admitted", runId }) + "\n"));
          }
        }), { headers: { "Content-Type": "application/x-ndjson" } });
      }
      agent.reads++;
      if (agent.denied) return Response.json({}, { status: 403 });
      const active = agent.posts[agent.finished];
      const pending = agent.posts.slice(agent.finished + 1);
      return Response.json({
        sessionId: match[1],
        execution: active ? { state: "running", runIds: [active.runId] } : { state: "idle", runIds: [] },
        pendingInputs: { total: pending.length, items: pending.map(p => ({
          id: p.runId, runId: p.runId, state: "queued", text: p.message
        })) },
        messages: url.includes("queue=1") ? undefined : agent.posts.slice(0, agent.finished).flatMap((p, index) => [
          { id: "q" + index, role: "user", status: "sent", text: p.message, submissionId: p.idempotencyKey, createdAt: index * 2 },
          { id: "a" + index, role: "assistant", phase: "final", status: "sent", text: "Answer " + p.message, runId: p.runId, createdAt: index * 2 + 1 }
        ])
      });
    };
  });
  await page.goto(`/chat?employee=${agentId}`);
}

async function send(page, text) {
  const field = page.getByPlaceholder(/^Message /);
  await field.fill(text);
  await field.press("Enter");
}

test("burst handoff restores confirmed finals while the original POSTs are still open", async ({ page }) => {
  await heldTurns(page);
  for (let i = 0; i < 8; i++) await send(page, "Item " + i);
  await expect(page.getByText(/Pending inputs \(7\)/)).toBeVisible();
  const finish = count => page.evaluate(({ agentId, count }) => {
    window.turns[agentId].finished = count;
    for (let i = 0; i < 100; i++) window.chatWatch.dispatchEvent(new Event("history"));
  }, { agentId, count });
  await finish(6);
  await expect(page.getByText("Answer Item 5", { exact: true })).toBeVisible({ timeout: 2500 });
  await expect(page.getByText(/Pending inputs \(1\)/)).toBeVisible();
  await expect(progress(page)).toHaveCount(1);
  await finish(8);
  await expect(progress(page)).toHaveCount(0);
  await expect(stop(page)).toHaveCount(0);
  for (let i = 0; i < 8; i++) {
    await expect(page.getByText("Item " + i, { exact: true })).toHaveCount(1);
    await expect(page.getByText("Answer Item " + i, { exact: true })).toHaveCount(1);
  }
  const counts = await page.evaluate(id => {
    const { posts, reads } = window.turns[id];
    return [posts.length, new Set(posts.map(p => p.idempotencyKey)).size, reads];
  }, agentId);
  expect(counts.slice(0, 2)).toEqual([8, 8]);
  expect(counts[2]).toBeLessThan(20);
});

test("parallel agents keep separate observers, drafts and stop controls across a late completion", async ({ page }) => {
  await heldTurns(page);
  await send(page, "Alpha");
  await expect(progress(page)).toContainText("Working");
  const employees = page.getByRole("region", { name: "Employees" });
  await employees.getByRole("button", { name: /Main/ }).click();
  await expect(page.getByPlaceholder("Message Main…")).toBeVisible();
  await send(page, "Beta");
  await expect.poll(() => page.evaluate(id => window.turns[id]?.posts.length, defaultAgentId)).toBe(1);
  await expect(progress(page)).toContainText("Working");
  await page.getByPlaceholder(/^Message /).fill("Draft B");
  await page.evaluate(id => { window.turns[id].finished = 1; }, agentId);
  await employees.getByRole("button", { name: /Key 2 Lead/ }).click();
  await expect(page.getByText("Answer Alpha", { exact: true })).toBeVisible({ timeout: 2500 });
  await expect(stop(page)).toHaveCount(0);
  await employees.getByRole("button", { name: /Main/ }).click();
  await expect(page.getByPlaceholder(/^Message /)).toHaveValue("Draft B");
  await expect(stop(page)).toBeVisible();
  await expect(page.getByText("Answer Alpha", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(id => window.turns[id].posts.length, defaultAgentId)).toBe(1);
});

test("denied history hides active controls and cannot expose late stream output", async ({ page }) => {
  await heldTurns(page);
  await send(page, "Private");
  await expect(stop(page)).toBeVisible();
  await page.evaluate(id => { window.turns[id].denied = true; }, agentId);
  await refresh(page);
  await expect(page.getByText(/requires an authorized operator/)).toBeVisible();
  await page.evaluate(id => {
    const stream = window.turns[id].posts[0].controller;
    stream.enqueue(new TextEncoder().encode(JSON.stringify({ type: "assistant", text: "Late text" }) + "\n"));
    stream.close();
  }, agentId);
  await expect(stop(page)).toHaveCount(0);
  await expect(page.getByText("Late text", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Private", { exact: true })).toHaveCount(0);
});

test("choosing an employee switches the composer before the next keystroke", async ({ page }) => {
  await heldTurns(page);
  await expect(page.getByPlaceholder("Message Key 2 Lead…")).toBeVisible();
  const main = page.getByRole("button", { name: "Main Employee", exact: true });
  await expect(main).toBeVisible();
  const recipient = await main.evaluate(async button => {
    button.click();
    await Promise.resolve();
    return document.querySelector('textarea[name="message"]')?.placeholder;
  });
  expect(recipient).toBe("Message Main…");
  await page.goBack();
  await expect(page.getByPlaceholder("Message Key 2 Lead…")).toBeVisible();
  await page.goForward();
  await expect(page.getByPlaceholder("Message Main…")).toBeVisible();
});

test("network loss rechecks an active run immediately, then restores the draft without resending", async ({ page }) => {
  await observe(page);
  let offline = false;
  let posts = 0;
  await page.route(`**/api/agents/${agentId}/chat`, route => {
    if (route.request().method() !== "GET") posts++;
    if (offline) return route.abort("internetdisconnected");
    return route.fulfill({ json: { sessionId: "same", messages: [],
      execution: { state: "running", runIds: ["run"] } } });
  });
  await page.goto(`/chat?employee=${agentId}`);
  await expect(stop(page)).toBeVisible();
  const draft = page.getByPlaceholder(/^Message /);
  await draft.fill("Unsent");
  await page.waitForTimeout(500);
  offline = true;
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.getByText(/Connection interrupted/)).toBeVisible({ timeout: 2000 });
  await expect(stop(page)).toHaveCount(0);
  offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(stop(page)).toBeVisible();
  await expect(draft).toHaveValue("Unsent");
  expect(posts).toBe(0);
});
