import { expect, test } from "@playwright/test";
import { CHANNEL_FIXTURE_IDS, ChannelAcceptanceFixture } from "./channel-fixture.mjs";

test("chat restores native work and queued input, then reconciles the final on reconnect without sending", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  const { agentId } = CHANNEL_FIXTURE_IDS;
  let posts = 0;
  let done = false;
  await page.route(`**/api/agents/${agentId}/chat**`, async route => {
    const params = new URL(route.request().url()).searchParams;
    if (route.request().method() === "POST") posts++;
    if (params.has("watch")) return route.fulfill({ contentType: "text/event-stream", body: "retry: 5000\n\n" });
    if (params.has("conversations")) return route.fulfill({ json: { conversations: [] } });
    const message = { id: "history:187", messageSeq: 187, role: "assistant", createdAt: 100, status: "sent", runId: "work" };
    return route.fulfill({ json: {
      sessionId: "fixture", execution: { state: done ? "idle" : "running", runIds: done ? [] : ["work"] },
      pendingInputs: done ? null : { total: 1, items: [{ id: "q", runId: "next", state: "queued", text: "Next question" }] },
      messages: [
        { ...message, id: "history:187:commentary", phase: "commentary", text: "Inspecting sources" },
        ...(done ? [{ ...message, phase: "final", text: "Verified result" }] : [])
      ]
    } });
  });
  await page.goto(`/chat?employee=${agentId}`);
  await expect(page.getByText("Inspecting sources", { exact: true })).toBeVisible();
  await expect(page.getByText("Working…", { exact: true })).toBeVisible();
  await expect(page.getByText(/Pending inputs \(1\)/)).toBeVisible();
  await page.reload();
  await expect(page.getByText("Working…", { exact: true })).toBeVisible();
  done = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText("Verified result", { exact: true })).toBeVisible();
  await expect(page.getByText("Working…", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Pending inputs/)).toHaveCount(0);
  expect(posts).toBe(0);
});

test("observer loss, outage and native completion never replay the admitted message", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  const { agentId } = CHANNEL_FIXTURE_IDS;
  let state = "initial";
  let posts = 0;
  const user = { id: "u", role: "user", text: "Check sources", createdAt: 10, status: "sent" };
  await page.route(`**/api/agents/${agentId}/chat**`, async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("watch")) return route.fulfill({ contentType: "text/event-stream", body: "retry: 5000\n\n" });
    if (params.has("conversations")) return route.fulfill({ json: { conversations: [] } });
    if (route.request().method() === "POST") {
      posts++;
      state = "offline";
      return route.fulfill({ contentType: "application/x-ndjson", body:
        '{"type":"admitted","runId":"active"}\n{"type":"assistant","text":"Checking"}\n' });
    }
    if (state === "offline") return route.fulfill({ status: 503, json: {} });
    const running = state === "running";
    const note = { id: "n", messageSeq: 8, role: "assistant", createdAt: 11, status: "sent", text: "Checking", phase: "commentary", runId: "active" };
    return route.fulfill({ json: {
      sessionId: "fixture",
      execution: { state: running ? "running" : "idle", runIds: running ? ["active"] : [] },
      messages: state === "initial" ? [] : [user, note, ...(state === "done" ? [{ ...note, phase: "final", text: "Finished" }] : [])]
    } });
  });
  await page.goto(`/chat?employee=${agentId}`);
  await page.getByPlaceholder(/^Message /).fill(user.text);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByText(/Connection interrupted/)).toBeVisible();
  state = "running";
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByText("Working…", { exact: true })).toBeVisible();
  await expect(page.getByText(user.text, { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Stop reply" })).toBeVisible();
  state = "unconfirmed";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText(/Final reply not confirmed/)).toBeVisible();
  state = "done";
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText("Finished", { exact: true })).toBeVisible();
  await expect(page.getByText(/Final reply not confirmed/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stop reply" })).toHaveCount(0);
  expect(posts).toBe(1);
});

test("a settled turn can restore its final while another POST is still queued", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch;
    const streams = [];
    const encoder = new TextEncoder();
    let settled = false;
    window.finishFirst = () => {
      settled = true;
      streams[0].enqueue(encoder.encode('{"type":"settled"}\n'));
      streams[0].close();
    };
    window.fetch = async (input, options) => {
      if (typeof input !== "string" || !input.includes("/chat") || !input.includes("/api/agents/")) return fetchOriginal(input, options);
      if (input.includes("conversations=")) return Response.json({ conversations: [] });
      if (options?.method === "POST") {
        const runId = "run-" + streams.length;
        return new Response(new ReadableStream({
          start(controller) {
            streams.push(controller);
            controller.enqueue(encoder.encode(JSON.stringify({ type: "admitted", runId }) + "\n"));
          }
        }), { headers: { "Content-Type": "application/x-ndjson" } });
      }
      const queued = streams.length === 2 && !settled;
      return Response.json({
        sessionId: "fixture",
        pendingInputs: queued ? { total: 1, items: [{ id: "next", state: "queued", runId: "run-1" }] } : null,
        execution: { state: streams.length ? "running" : "idle", runIds: streams.length ? [settled ? "run-1" : "run-0"] : [] },
        messages: settled && !input.includes("queue=1") ? [{
          id: "history:1", role: "assistant", text: "First answer", phase: "final", runId: "run-0", createdAt: Date.now(), status: "sent"
        }] : []
      });
    };
  });
  await page.route("**/chat?watch=1", route => route.fulfill({ contentType: "text/event-stream", body: "retry: 5000\n\n" }));
  await page.goto(`/chat?employee=${CHANNEL_FIXTURE_IDS.agentId}`);
  for (const message of ["Question A", "Question B"]) {
    await page.getByPlaceholder(/^Message /).fill(message);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
  }
  await expect(page.getByText("Queued", { exact: true }).filter({ visible: true })).toHaveCount(1);
  await expect(page.getByText("Sending…", { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.finishFirst());
  await expect(page.getByText("First answer", { exact: true })).toBeVisible();
  await expect(page.getByText("Question B", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Stop reply" })).toBeVisible();
});

test("one pinned Piko shows active tool and elapsed time across reload, then retires on completion", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  const { agentId } = CHANNEL_FIXTURE_IDS;
  const startedAt = Date.now() - 75_000;
  let running = true;
  let reads = 0;
  await page.route(`**/api/agents/${agentId}/chat**`, async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("watch")) return route.fulfill({ contentType: "text/event-stream", body: "retry: 30000\n\n" });
    if (params.has("conversations")) return route.fulfill({ json: { conversations: [] } });
    reads++;
    return route.fulfill({ json: { sessionId: "s", messages: [],
      pendingInputs: running ? { total: 1, items: [{ id: "q", runId: "next", state: "queued", text: "Later" }] } : null,
      execution: running ? { state: "running", runIds: ["current"], startedAt,
        recentActivity: ["Web search completed", "Using browser…"] } : { state: "idle", runIds: [] }
    } });
  });
  await page.goto(`/chat?employee=${agentId}`);
  const panel = page.getByRole("region", { name: "Reply progress" });
  await expect(panel).toBeVisible();
  await expect(panel.locator("video source[src*='pikoLoader']")).toHaveCount(1);
  await expect(panel.getByText("Using browser…")).toBeVisible();
  await expect(panel.getByRole("timer")).toHaveText(/^1:[1-5]\d$/);
  const time = await panel.getByRole("timer").innerText();
  const before = reads;
  await expect(panel.getByRole("timer")).not.toHaveText(time);
  expect(reads).toBeLessThanOrEqual(before + 1);
  const activity = page.getByRole("region", { name: "Recent activity" });
  await expect(activity.getByText("Web search completed")).toBeVisible();
  await activity.locator("summary").click();
  await expect(activity.getByText("Web search completed")).not.toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(panel.getByText("Using browser…")).toBeVisible();
  await expect(panel.locator("video")).toHaveCount(0);
  await expect(panel.getByRole("timer")).toHaveText(/^1:[1-5]\d$/);
  running = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(panel).toHaveCount(0);
});

test("an already open run receives tool updates without a new POST, polling, or leakage from a different run", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  const { agentId } = CHANNEL_FIXTURE_IDS;
  const traffic = [];
  await page.addInitScript(() => {
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url, options) {
        super(url, options);
        if (String(url).includes("/chat?watch=1")) window.chatEvents = this;
      }
    };
  });
  await page.route(`**/api/agents/${agentId}/chat**`, async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("watch")) return route.fulfill({ contentType: "text/event-stream", body: "retry: 30000\n\n" });
    if (params.has("conversations")) return route.fulfill({ json: { conversations: [] } });
    traffic.push(route.request().method());
    return route.fulfill({ json: { sessionId: "s", execution: { state: "running", runIds: ["active"] }, messages: [] } });
  });
  await page.goto(`/chat?employee=${agentId}`);
  const panel = page.getByRole("region", { name: "Reply progress" });
  await expect(panel).toBeVisible();
  await page.evaluate(() => {
    for (const [runId, message] of [["active", "Using browser…"], ["other", "Wrong run"]]) {
      window.chatEvents.dispatchEvent(new MessageEvent("activity", { data: JSON.stringify({ runId, message }) }));
    }
  });
  await expect(panel.getByText("Using browser…")).toBeVisible();
  await expect(panel.getByText("Wrong run")).toHaveCount(0);
  expect(traffic.every(method => method === "GET")).toBe(true);
});

test("delegated work remains visible after the parent finishes and recovers without sending", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  const { agentId } = CHANNEL_FIXTURE_IDS;
  await page.setViewportSize({ width: 360, height: 720 });
  let phase = "running";
  const methods = [];
  await page.route(`**/api/agents/${agentId}/chat**`, async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("watch")) return route.fulfill({ contentType: "text/event-stream", body: "retry: 30000\n\n" });
    if (params.has("conversations")) return route.fulfill({ json: { conversations: [] } });
    methods.push(route.request().method());
    if (phase === "denied") return route.fulfill({ status: 403, json: {} });
    const active = phase === "running";
    return route.fulfill({ json: { sessionId: "s", messages: [], execution: { state: "idle", runIds: [] },
      delegation: phase === "missing" ? { active: true, partial: true, items: [] } : {
        active, partial: false, items: [
          { id: "a", label: "Review sources", state: active ? "running" : "completed" },
          { id: "b", label: "Check metrics", state: active ? "queued" : "failed" }
        ]
      } } });
  });
  await page.goto(`/chat?employee=${agentId}`);
  const panel = page.getByRole("region", { name: "Delegated work" });
  await expect(panel.getByText(/1 running/)).toBeVisible();
  await expect(panel.getByText(/1 queued/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop reply" })).toHaveCount(0);
  await page.reload();
  await panel.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByText("Review sources")).toBeVisible();
  await expect(panel.getByText("Check metrics")).toBeVisible();
  await expect(page.getByRole("form", { name: "Send an agent message" })).toBeInViewport();
  phase = "missing";
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(panel.getByText("Review sources")).toHaveCount(0);
  await expect(panel.getByText(/unavailable/i)).toBeVisible();
  phase = "done";
  await panel.getByRole("button", { name: "Check again" }).click();
  await expect(panel.getByText(/1 completed/)).toBeVisible();
  await expect(panel.getByText(/1 failed/)).toBeVisible();
  await expect(panel.getByText(/1 running/)).toHaveCount(0);
  phase = "denied";
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(panel).toHaveCount(0);
  expect(methods.every(method => method === "GET")).toBe(true);
});
