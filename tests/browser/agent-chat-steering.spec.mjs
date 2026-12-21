import { expect, test } from "@playwright/test";
import { CHANNEL_FIXTURE_IDS, ChannelAcceptanceFixture } from "./channel-fixture.mjs";

async function openChat(page, items = [], delegation) {
  await new ChannelAcceptanceFixture().install(page);
  const { agentId } = CHANNEL_FIXTURE_IDS;
  const state = { items, posts: [], patches: [], active: "current", result: { status: "interrupted" } };
  await page.route(`**/api/agents/${agentId}/chat**`, async route => {
    const req = route.request();
    const params = new URL(req.url()).searchParams;
    if (params.has("watch")) return route.fulfill({ contentType: "text/event-stream", body: "retry: 5000\n\n" });
    if (params.has("conversations")) return route.fulfill({ json: { conversations: [] } });
    if (req.method() === "PATCH") {
      state.patches.push(req.postDataJSON());
      return route.fulfill({ json: state.result });
    }
    if (req.method() === "POST") {
      state.posts.push(req.postDataJSON());
      return route.fulfill({ contentType: "application/x-ndjson", body: '{"type":"settled"}\n' });
    }
    return route.fulfill({ json: {
      sessionId: "fixture", messages: [], delegation,
      pendingInputs: { total: state.items.length, items: state.items },
      execution: state.active ? { state: "running", runIds: [state.active] } : { state: "idle", runIds: [] }
    } });
  });
  await page.goto(`/chat?employee=${agentId}`);
  await expect(page.getByText("Working…", { exact: true })).toBeVisible();
  return state;
}

const refresh = page => page.evaluate(() => window.dispatchEvent(new Event("online")));

test("steering is explicit, applies once and uses the same submit path on Enter and click", async ({ page }) => {
  const state = await openChat(page);
  const delivery = page.getByLabel("Send next message as");
  await expect(delivery).toHaveValue("followup");
  await delivery.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(delivery).toHaveValue("steer");
  const field = page.getByPlaceholder(/^Message /);
  await field.fill("Use the second file");
  await field.press("Shift+Enter");
  expect(state.posts).toHaveLength(0);
  await field.press("Enter");
  await expect.poll(() => state.posts.map(p => p.queueMode)).toEqual(["steer"]);
  await expect(delivery).toHaveValue("followup");
  await field.fill("A separate question");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect.poll(() => state.posts.map(p => p.queueMode)).toEqual(["steer", "followup"]);
  await delivery.selectOption("steer");
  await field.fill("Keep this draft");
  state.active = null;
  await refresh(page);
  await expect(delivery).toHaveCount(0);
  await expect(field).toHaveValue("Keep this draft");
  state.active = "another";
  await refresh(page);
  await expect(delivery).toHaveValue("followup");
  expect(state.posts).toHaveLength(2);
});

test("native pending actions are visible and use the queued run, never the current run", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await openChat(page, [
    { id: "q", state: "queued", runId: "later", queued: true, text: "Second question", steerNow: { status: "available", tools: ["search"] } },
    { id: "old", state: "cancelled", text: "Stopped question" }
  ]);
  await expect(page.getByText("Second question")).toBeVisible();
  await page.getByRole("button", { name: "Steer now" }).click();
  await expect.poll(() => state.patches).toEqual([{ action: "steer", sessionId: "fixture", runId: "later" }]);
  state.result = { aborted: true };
  await page.getByRole("button", { name: "Remove from queue" }).click();
  await expect.poll(() => state.patches[1]).toEqual({ action: "remove", sessionId: "fixture", runId: "later" });
  state.result = { dismissedIds: ["old"] };
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect.poll(() => state.patches[2]).toEqual({ action: "dismiss", sessionId: "fixture", inputId: "old" });
  expect(state.posts).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("a blocked steer explains the delay and retries the existing input without replay", async ({ page }) => {
  const state = await openChat(page, [{
    id: "q", runId: "later", state: "queued", text: "Prioritize sources", queued: true,
    steerOutcome: { status: "queued", reason: "busy" }, steerNow: { status: "blocked", tools: [] }
  }]);
  await expect(page.getByText(/Agent is busy/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Steer now" })).toHaveCount(0);
  state.result = { status: "queued", reason: "incompatible" };
  await page.getByRole("button", { name: "Retry steering" }).click();
  await expect.poll(() => state.patches).toEqual([{ action: "retry-steer", sessionId: "fixture", runId: "later" }]);
  await expect(page.getByText(/cannot accept steering/).first()).toBeVisible();
  expect(state.posts).toHaveLength(0);
});

test("short screens preserve conversation space and unavailable controls never imply success", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem("mission-control-surface-theme", "dark"));
  const state = await openChat(page, [{
    id: "plain", state: "queued", text: "Waiting", steerNow: { status: "blocked", tools: [] }
  }]);
  const summary = page.getByText("Pending inputs (1)", { exact: true });
  await expect(summary).toBeInViewport();
  await expect(page.getByText("Waiting", { exact: true })).not.toBeVisible();
  await summary.click();
  await expect(page.getByText(/Running tools cannot be interrupted/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Steer now|Retry steering|Remove from queue|Dismiss/ })).toHaveCount(0);
  await expect(page.getByPlaceholder(/^Message /)).toBeInViewport();
  expect(state.posts).toHaveLength(0);
  expect(state.patches).toHaveLength(0);
});

test("a stale queue action never turns into a stop or a second send", async ({ page }) => {
  const state = await openChat(page, [{ id: "next", runId: "later", state: "queued", queued: true, text: "Waiting" }]);
  state.result = { aborted: false };
  await page.getByRole("button", { name: "Remove from queue" }).click();
  await expect(page.getByText("This message is no longer waiting.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop reply" })).toBeVisible();
  await page.getByLabel("Send next message as").selectOption("steer");
  state.active = "later";
  state.items = [];
  await refresh(page);
  await expect(page.getByText(/Pending inputs/)).toHaveCount(0);
  await expect(page.getByLabel("Send next message as")).toHaveValue("followup");
  expect(state.patches).toEqual([{ action: "remove", runId: "later", sessionId: "fixture" }]);
  expect(state.posts).toHaveLength(0);
});

test("parallel work, a queued message and the active reply stay distinct during refresh", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const state = await openChat(page, [{ id: "q", runId: "later", state: "queued", text: "Follow up" }], {
    active: true, partial: false, items: [{ id: "a", label: "Review", agent: "Research", state: "running" }]
  });
  const work = page.getByRole("region", { name: "Delegated work" });
  await page.getByLabel("Send next message as").selectOption("steer");
  await page.getByPlaceholder(/^Message /).fill("One more detail");
  await expect(work).toHaveCount(1);
  const timeline = page.getByRole("region", { name: "Conversation messages" });
  await expect(timeline).toBeInViewport();
  expect((await timeline.boundingBox()).height).toBeGreaterThanOrEqual(48);
  await work.locator("summary").click();
  await expect(work.getByText("Research")).toBeVisible();
  await expect(page.getByRole("region", { name: "Reply progress" })).toHaveCount(1);
  await expect(page.getByPlaceholder(/^Message /)).toBeInViewport();
  await expect(page.getByRole("button", { name: "Stop reply" })).toBeInViewport();
  expect(state.posts).toHaveLength(0);
  expect(state.patches).toHaveLength(0);
});

test("a confirmed dismissal survives stale native history without hiding new work", async ({ page }) => {
  const retired = { id: "old", state: "cancelled", runId: "cancelled-run", text: "" };
  const state = await openChat(page, [retired]);
  const dismiss = page.getByRole("button", { name: "Dismiss", exact: true });
  state.result = { dismissedIds: ["other"] };
  await dismiss.click();
  await expect(page.getByRole("status").filter({ hasText: "Dismissal unconfirmed" })).toBeVisible();
  state.result = { dismissedIds: [retired.id] };
  await dismiss.click();
  await expect(page.getByText(/Pending inputs/)).toHaveCount(0);
  await refresh(page);
  await expect(page.getByText(/Pending inputs/)).toHaveCount(0);
  state.items = [retired, { id: "new", state: "queued", runId: "next", queued: true, text: "Next question" }];
  await refresh(page);
  await expect(page.getByText(/Pending inputs \(1\)/)).toBeVisible();
  await expect(page.getByText("Next question")).toBeVisible();
  await expect(dismiss).toHaveCount(0);
  state.items = [{ ...retired, state: "queued", queued: true, text: "Requeued" }];
  await refresh(page);
  await expect(page.getByText("Requeued")).toBeVisible();
  expect(state.posts).toHaveLength(0);
  expect(state.patches).toHaveLength(2);
});
