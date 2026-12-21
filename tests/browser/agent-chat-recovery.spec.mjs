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
