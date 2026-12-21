import { expect, test } from "@playwright/test";
import { CHANNEL_FIXTURE_IDS, ChannelAcceptanceFixture } from "./channel-fixture.mjs";

const { agentId } = CHANNEL_FIXTURE_IDS;

async function workspace(page, theme, canvas, running = true, runtime) {
  const fixture = new ChannelAcceptanceFixture();
  const snapshot = fixture.snapshot.bind(fixture);
  fixture.snapshot = () => {
    const value = snapshot();
    value.models[0].thinkingLevels = [{ id: "low", label: "Low" }, { id: "medium", label: "Medium" }];
    if (runtime) value.runtimes = [runtime];
    return value;
  };
  await page.addInitScript(value => localStorage.setItem("mission-control-surface-theme", value), theme);
  await fixture.install(page);
  const writes = [];
  const state = { running, writes, snapshot: () => fixture.snapshot() };
  await page.route(`**/api/agents/${agentId}/chat**`, async route => {
    const req = route.request();
    const params = new URL(req.url()).searchParams;
    if (params.has("watch")) return route.fulfill({ contentType: "text/event-stream", body: "retry: 90000\n\n" });
    if (params.has("conversations")) return route.fulfill({ json: { conversations: [] } });
    if (req.method() !== "GET") {
      writes.push(req.postDataJSON());
      return req.method() === "POST"
        ? route.fulfill({ contentType: "application/x-ndjson", body: '{"type":"settled"}\n' })
        : route.fulfill({ json: { aborted: true } });
    }
    const time = Date.now();
    const base = { createdAt: time, status: "sent", runId: "r" };
    return route.fulfill({ json: {
      sessionId: "fixture",
      messages: [
        { ...base, id: "u", messageSeq: 1, role: "user", text: "Find 20 free directories for AgentOS and check each submission link." },
        { ...base, id: "a", messageSeq: 2, role: "assistant", phase: "final", text: "I found **20 candidates**. Eight links are verified so far.",
          deliverables: [{ path: "AgentOS directories.csv", href: "/api/agents/test/chat?file=report" }] }
      ],
      execution: state.running ? { state: "running", runIds: ["r"], startedAt: time - 38000,
        recentActivity: ["Reviewed the project brief", "Checking submission links…"] } : { state: "idle", runIds: [] },
      delegation: { active: false, partial: false, items: [
        { id: "growth", label: "Growth Manager", agent: "Growth Manager", state: "completed" },
        { id: "web", label: "Browser Specialist", agent: "Browser Specialist", state: "failed" }
      ] },
      pendingInputs: state.running ? { total: 1, queuedCount: 1, items: [
        { id: "q", runId: "later", queued: true, text: "Rank them by traffic.", state: "queued" }
      ] } : null
    } });
  });
  await page.goto(canvas ? "/mission-control" : `/chat?employee=${agentId}`);
  if (canvas) await page.locator(".agent-node").first().getByRole("button", { name: /^Message / }).click();
  await expect(page.getByText("20 candidates")).toBeVisible();
  return state;
}

for (const theme of ["light", "dark"]) for (const mobile of [false, true]) {
  test(`chat workspace keeps activity in the transcript and controls compact · ${theme} · ${mobile ? "mobile" : "desktop"}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 930 });
    const state = await workspace(page, theme, true);
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(theme === "dark");
    const timeline = page.getByRole("region", { name: "Conversation messages" });
    const form = page.getByRole("form", { name: "Send an agent message" });
    await expect(timeline.getByRole("region", { name: "Delegated work" })).toBeVisible();
    await expect(timeline.getByRole("link", { name: /AgentOS directories.csv/ })).toBeVisible();
    await expect(timeline.getByText("Reviewed the project brief")).toBeVisible();
    const failure = timeline.getByRole("group", { name: "Browser Specialist · Failed" });
    await failure.locator("summary").click({ timeout: 2500 });
    await expect(failure.getByText(/No failure details/)).toBeVisible();
    await failure.locator("summary").click();
    await expect(form.getByLabel("Send next message as")).toBeInViewport();
    await expect(page.getByRole("button", { name: "Remove from queue" })).toBeInViewport();
    await expect(page.getByRole("button", { name: "Stop reply" })).toBeInViewport();
    await expect.poll(async () => (await timeline.boundingBox()).height).toBeGreaterThan(mobile ? 510 : 580);
    expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.getByRole("button", { name: "Chat options" }).click();
    await expect(page.getByRole("button", { name: "Summary", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(state.writes).toEqual([]);
    state.running = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByRole("region", { name: "Reply progress" })).toHaveCount(0);
    await expect(form.getByLabel("Send next message as")).toHaveCount(0);
    await expect(timeline.getByText("1 failed")).toBeVisible();
  });
}

test("only explicit, supported thinking reaches the next chat turn", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await workspace(page, "dark", false, false);
  const form = page.getByRole("form", { name: "Send an agent message" });
  await form.getByRole("button", { name: /Model and reasoning/ }).click({ timeout: 3000 });
  const thinking = page.getByLabel("Thinking for next message");
  await expect(thinking.locator("option")).toHaveText(["OpenClaw default", "Low", "Medium"]);
  await thinking.selectOption("low");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(form.getByText("Low", { exact: true })).toBeVisible();
  const draft = form.getByRole("textbox");
  for (const question of ["Check", "Again"]) {
    await draft.fill(question);
    await draft.press("Enter");
  }
  await expect.poll(() => state.writes.map(item => item.thinking)).toEqual(["low", undefined]);
});

test("session model is lazy, scoped and only applies a confirmed selection", async ({ page }) => {
  const key = `agent:${agentId}:agentos-direct:fixture`;
  const runtime = { id: "fixture", source: "session", key, agentId, sessionId: "fixture", title: "Test chat",
    modelId: "fixture-model", status: "idle", metadata: {} };
  const reads = [];
  const writes = [];
  const state = await workspace(page, "light", false, false, runtime);
  await page.route("**/api/models/management**", route => {
    const query = new URL(route.request().url()).searchParams;
    reads.push(query.get("sessionKey"));
    return route.fulfill({ json: {
      checkedAt: new Date().toISOString(), selection: { scope: "session", sessionKey: key, agentId, effectiveStatus: "known", effectiveModelId: runtime.modelId },
      models: [true, false].map(available => ({ id: available ? "fixture/next" : "fixture/disabled",
        name: available ? "Next" : "Disabled", available, provider: "fixture", tags: [], advanced: {} })),
      diagnostics: {}
    } });
  });
  await page.route("**/api/sessions/model", route => {
    writes.push(route.request().postDataJSON());
    runtime.modelId = "fixture/next";
    return route.fulfill({ json: { ok: true, snapshot: state.snapshot() } });
  });
  expect(reads).toEqual([]);
  await page.getByRole("button", { name: /Model and reasoning/ }).click();
  const select = page.getByRole("combobox", { name: "Session model" });
  await expect(select.locator("option")).toHaveText(["Keep current model", "Next"]);
  await select.selectOption("fixture/next");
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "Save session model" }).click();
  await expect(page.getByRole("button", { name: /Model and reasoning · next/i })).toBeVisible();
  expect(writes).toEqual([{ action: "set", agentId, sessionKey: key, modelId: "fixture/next" }]);
  expect(reads).toEqual([key]);
  expect(state.writes).toEqual([]);
});

test("team quick details uses one chat header and preserves the draft across focus changes", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  await page.goto("/agents");
  const quick = page.getByRole("button", { name: "Quick details for Key 2 Lead" });
  if (await quick.getAttribute("aria-expanded", { timeout: 4000 }) !== "true") await quick.click();
  await page.getByRole("button", { name: "Message", exact: true }).click({ timeout: 4000 });
  const dialog = page.getByRole("dialog", { name: "Key 2 Lead" });
  await expect(dialog.getByLabel("Conversation", { exact: true })).toBeVisible();
  const conversation = await dialog.getByLabel("Conversation", { exact: true }).boundingBox();
  expect(conversation.y + conversation.height - (await dialog.boundingBox()).y).toBeLessThan(95);
  const draft = dialog.getByPlaceholder(/^Message /);
  await draft.fill("Keep this draft");
  await dialog.getByRole("button", { name: "Focus chat" }).click();
  await page.keyboard.press("Escape");
  await expect(draft).toHaveValue("Keep this draft");
  await page.setViewportSize({ width: 375, height: 700 });
  await dialog.getByRole("button", { name: "Back to agent control center" }).click();
  await expect(dialog).toHaveCount(0);
});

test("model controls do not offer a write when the catalog belongs to a different agent", async ({ page }) => {
  const key = `agent:${agentId}:agentos-direct:fixture`;
  await workspace(page, "dark", false, false, { id: "fixture", source: "session", key, agentId, sessionId: "fixture",
    title: "Test chat", modelId: "fixture-model", status: "idle", metadata: {} });
  await page.route("**/api/models/management**", route => route.fulfill({ json: {
    checkedAt: new Date().toISOString(), selection: { scope: "session", sessionKey: key, agentId: "different", effectiveStatus: "known" },
    models: [], diagnostics: {}
  } }));
  await page.getByRole("button", { name: /Model and reasoning/ }).click();
  await expect(page.getByText(/Session model unconfirmed/)).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Session model" })).toHaveCount(0);
});

test("a partial roster checks the missing recipient once without opening the default agent", async ({ page }) => {
  const fixture = new ChannelAcceptanceFixture();
  await fixture.install(page);
  const partial = fixture.snapshot();
  partial.agents = partial.agents.filter(agent => agent.id !== agentId);
  await page.route("**/api/stream**", route => route.fulfill({
    contentType: "text/event-stream", body: `retry: 60000\nevent: snapshot\ndata: ${JSON.stringify(partial)}\n\n`
  }));
  let reads = 0;
  await page.route("**/api/snapshot?force=true", route => {
    reads++;
    return route.fulfill({ json: fixture.snapshot() });
  });
  const recipients = new Set();
  page.on("request", request => {
    const id = new URL(request.url()).pathname.match(/^\/api\/agents\/([^/]+)\/chat$/)?.[1];
    if (id) recipients.add(id);
  });
  await page.goto(`/chat?employee=${agentId}`);
  await expect(page.getByPlaceholder("Message Key 2 Lead…")).toBeVisible();
  await expect.poll(() => [...recipients]).toEqual([agentId]);
  expect(reads).toBe(1);
});
