import { expect, test } from "@playwright/test";
import { CHANNEL_FIXTURE_IDS, ChannelAcceptanceFixture } from "./channel-fixture.mjs";

async function chat(page, canvas = false) {
  await new ChannelAcceptanceFixture().install(page);
  const { agentId } = CHANNEL_FIXTURE_IDS;
  const state = { writes: 0, watches: 0, more: false };
  await page.route(`**/api/agents/${agentId}/chat**`, async route => {
    const params = new URL(route.request().url()).searchParams;
    if (route.request().method() !== "GET") state.writes++;
    if (params.has("watch")) {
      state.watches++;
      return route.fulfill({ contentType: "text/event-stream", body: "retry: 90000\n\n" });
    }
    if (params.has("conversations")) return route.fulfill({ json: { conversations: [{ id: "saved" }] } });
    const messages = Array.from({ length: state.more ? 26 : 25 }, (_, i) => ({
      id: "history:" + i, messageSeq: i, createdAt: 100 + i, role: "assistant", phase: "final", status: "sent",
      text: "Section " + i + " — " + "A long response from the agent. ".repeat(10)
    }));
    return route.fulfill({ json: { sessionId: "chat", execution: { state: "idle", runIds: [] }, messages } });
  });
  await page.goto(canvas ? "/mission-control" : `/chat?employee=${agentId}`);
  if (canvas) await page.locator(".agent-node").first().getByRole("button", { name: /^Message / }).click();
  await expect(page.getByText(/^Section 24/)).toBeVisible();
  return state;
}

const control = (page, name) => page.getByRole("button", { name, exact: true });
const timeline = page => page.getByRole("region", { name: "Conversation messages" });

test("focused chat keeps confirmation dialogs above the conversation and gives Escape to them first", async ({ page }) => {
  const state = await chat(page);
  await control(page, "Focus chat").click();
  await page.getByLabel("Conversation", { exact: true }).selectOption("saved");
  await expect(control(page, "Archive conversation")).toHaveCount(0);
  await control(page, "Chat options").click();
  await control(page, "Archive conversation").click({ timeout: 4000 });
  const dialog = page.getByRole("dialog", { name: "Archive conversation?" });
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate(el => el.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2)))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(control(page, "Exit focus")).toBeVisible();
  expect(state.writes).toBe(0);
});

test("mobile canvas chat uses the entire viewport and releases the canvas on back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  const state = await chat(page, true);
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = page.locator("[data-chat-full]");
  await expect.poll(() => panel.boundingBox({ timeout: 2000 })).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  await expect(page.getByPlaceholder(/^Message /)).toBeInViewport();
  await control(page, "Back from agent chat").click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator("[data-chat-obscured]")).toHaveCount(0);
  expect(state.writes).toBe(0);
});

test("canvas compact, expanded and focus views keep one live chat, draft and previous width", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  const state = await chat(page, true);
  const box = page.locator(".mission-inspector");
  const width = async () => Math.round((await box.boundingBox()).width);
  const draft = page.getByPlaceholder(/^Message /);
  await draft.fill("Keep this draft");
  const anchor = page.getByText(/^Section 12 /);
  await anchor.evaluate(el => el.scrollIntoView({ block: "start" }));
  await expect.poll(width).toBe(380);
  await control(page, "Expand chat").click({ timeout: 3000 });
  await expect.poll(width).toBe(720);
  await expect(anchor).toBeInViewport();
  await control(page, "Focus chat").click();
  await expect.poll(width).toBe(1440);
  await expect(anchor).toBeInViewport();
  await expect(page.getByRole("separator", { name: "Resize inspector" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect.poll(width).toBe(720);
  await expect(control(page, "Focus chat")).toBeFocused();
  await control(page, "Compact chat").click();
  await expect.poll(width).toBe(380);
  await expect(anchor).toBeInViewport();
  await expect(draft).toHaveValue("Keep this draft");
  expect(state.watches).toBe(1);
  expect(state.writes).toBe(0);
});

test("reading a finished answer can return to latest before another message arrives", async ({ page }) => {
  await chat(page);
  const list = timeline(page);
  await list.evaluate(el => { el.scrollTop = 0; });
  const latest = control(page, "Scroll to the latest message");
  await expect(latest).toBeVisible();
  await latest.click();
  await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await expect(latest).toHaveCount(0);
});

test("full page focus keeps the reader anchored across reflow and background replies", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = await chat(page);
  const section = page.getByText(/^Section 10 /);
  await section.evaluate(el => el.scrollIntoView({ block: "start" }));
  await control(page, "Focus chat").click({ timeout: 3000 });
  await expect(page.getByRole("region", { name: "Employees" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Key 2 Lead", exact: true })).toBeInViewport();
  expect(await page.evaluate(() => !!document.elementFromPoint(52, 30)?.closest("[data-chat-full]"))).toBe(true);
  await expect(section).toBeInViewport();
  state.more = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText(/^Section 25/)).toBeVisible();
  await expect(section).toBeInViewport();
  await control(page, "Exit focus").click();
  await expect(section).toBeInViewport();
  await expect(page.getByRole("region", { name: "Employees" })).toBeVisible();
  expect(state.writes).toBe(0);
});

test("mobile conversation fills the viewport and the composer follows the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await chat(page);
  const top = page.getByRole("heading", { name: "Key 2 Lead", exact: true });
  await expect(top).toBeVisible();
  expect((await top.boundingBox()).y).toBeLessThan(48);
  const draft = page.getByPlaceholder(/^Message /);
  await draft.fill("A mobile draft");
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", { configurable: true, value: 370 });
    Object.defineProperty(visualViewport, "offsetTop", { configurable: true, value: 35 });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await expect.poll(async () => {
    const rect = await draft.boundingBox();
    return rect.y + rect.height;
  }).toBeLessThanOrEqual(405);
  await expect(draft).toHaveValue("A mobile draft");
  await control(page, "Back to employees").click();
  await expect(page.getByRole("region", { name: "Employees" })).toBeVisible();
  expect(state.writes).toBe(0);
});

test("short keyboard viewport keeps a multiline draft and active run controls reachable", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await new ChannelAcceptanceFixture().install(page);
  const { agentId } = CHANNEL_FIXTURE_IDS;
  await page.route(`**/api/agents/${agentId}/chat**`, route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("watch")) return route.fulfill({ contentType: "text/event-stream", body: "retry: 60000\n\n" });
    if (params.has("conversations")) return route.fulfill({ json: { conversations: [] } });
    return route.fulfill({ json: { messages: [], sessionId: "s", execution: { state: "running", runIds: ["now"] },
      pendingInputs: { total: 1, items: [{ id: "q", state: "queued", runId: "next", text: "Later" }] } } });
  });
  await page.goto(`/chat?employee=${agentId}`);
  const stop = control(page, "Stop reply");
  await expect(stop).toBeVisible();
  await page.getByPlaceholder(/^Message /).fill("A detailed follow-up\n".repeat(9));
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", { configurable: true, value: 310 });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await expect.poll(async () => {
    const rect = await stop.boundingBox();
    return rect.y + rect.height;
  }).toBeLessThanOrEqual(310);
  await expect(stop).toBeInViewport();
  await expect(timeline(page)).toBeInViewport();
  await expect(page.getByRole("region", { name: "Reply progress" })).toBeVisible();
});

test("team chat opens the same conversation and exits focus without losing the draft", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await new ChannelAcceptanceFixture().install(page);
  await page.goto("/agents");
  await page.getByRole("link", { name: "Chat", exact: true }).first().click();
  const draft = page.getByPlaceholder(/^Message /);
  await draft.fill("Draft from team");
  await control(page, "Focus chat").click();
  await page.keyboard.press("Escape");
  await expect(control(page, "Focus chat")).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = page.locator("[data-chat-full]");
  await expect.poll(async () => (await panel.boundingBox())?.height).toBe(844);
  await expect(draft).toHaveValue("Draft from team");
  await control(page, "Back to employees").click();
  await expect(page.getByRole("region", { name: "Employees" })).toBeVisible();
});
