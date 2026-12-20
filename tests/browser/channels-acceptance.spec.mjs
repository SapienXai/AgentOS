import { expect, test } from "@playwright/test";

import {
  CHANNEL_FIXTURE_IDS,
  CHANNEL_FIXTURE_TOKEN,
  ChannelAcceptanceFixture
} from "./channel-fixture.mjs";

const ids = CHANNEL_FIXTURE_IDS;

async function openMissionControl(page, fixture) {
  await fixture.install(page);
  await page.goto("/mission-control");
  await expect(page.getByText("Key 2 Lead", { exact: true }).first()).toBeVisible({ timeout: 45_000 });
}

async function openAgentConnections(page, provider) {
  await page.getByRole("button", { name: "Open connection menu for Key 2 Lead" }).click();
  await page.getByRole("menuitem", { name: /^Connect apps/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: `Open ${provider}`, exact: true }).click();
  await expect(dialog.getByRole("heading", { name: provider, exact: true })).toBeVisible();
  return dialog;
}

async function closeDialog(page) {
  const dialog = page.getByRole("dialog");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

test("Telegram online human acceptance completes all 26 steps", async ({ page }) => {
  const fixture = new ChannelAcceptanceFixture({ scenario: "telegram-online" });
  await openMissionControl(page, fixture);
  const passed = [];
  const step = async (number, assertion) => {
    await assertion();
    passed.push(number);
    console.log(`PASS Telegram acceptance step ${number}`);
  };

  await step(1, async () => expect(page.getByText("Key 2 Lab", { exact: true }).first()).toBeVisible());
  await step(2, async () => expect(page.getByText("Key 2 Lead", { exact: true }).first()).toBeVisible());
  await step(3, async () => expect(page.getByRole("button", { name: "Open connection menu for Key 2 Lead" })).toBeVisible());
  await step(4, async () => {
    await page.getByRole("button", { name: "Open connection menu for Key 2 Lead" }).click();
    await expect(page.getByRole("menuitem", { name: /^Connect apps/ })).toBeVisible();
  });
  await step(5, async () => {
    await page.getByRole("menuitem", { name: /^Connect apps/ }).click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Connect apps" })).toBeVisible();
  });
  const dialog = page.getByRole("dialog");
  const telegram = dialog.getByRole("button", { name: "Open Telegram", exact: true });
  await step(6, async () => expect(telegram).toBeVisible());
  await step(7, async () => {
    await telegram.click();
    await expect(dialog.getByRole("heading", { name: "Telegram", exact: true })).toBeVisible();
  });
  await step(8, async () => expect(dialog.getByText("Telegram · Support Bot", { exact: true })).toBeVisible());
  await step(9, async () => expect(dialog).toContainText("Online"));
  await step(10, async () => expect(dialog.getByText("Support Group", { exact: true })).toBeVisible());
  await step(11, async () => expect(dialog.getByText("Reservations Group", { exact: true })).toBeVisible());
  await step(12, async () => {
    await dialog.getByRole("combobox", { name: /^Inbound agent/ }).first().selectOption(ids.agentId);
    await expect(dialog.getByRole("button", { name: "Assign agent", exact: true })).toBeEnabled();
  });
  await step(13, async () => await dialog.getByRole("button", { name: "Assign agent", exact: true }).click());
  await step(14, async () => {
    await expect.poll(() => fixture.routeMutations.length).toBe(1);
    expect(fixture.routeMutations[0].route.routeId).toBe(ids.telegramSupportRouteId);
  });
  await step(15, async () => expect(page.getByText("Telegram route updated.", { exact: true })).toBeVisible());
  await step(16, async () => expect(dialog).toContainText("Explicit route"));
  await step(17, async () => await closeDialog(page));
  await step(18, async () => expect(page.getByRole("button", { name: "Open Telegram connections for Key 2 Lead" })).toBeVisible());
  await step(19, async () => await page.getByRole("button", { name: "Open Telegram connections for Key 2 Lead" }).click());
  await step(20, async () => {
    const reopened = page.getByRole("dialog");
    await expect(reopened.getByRole("heading", { name: "Telegram", exact: true })).toBeVisible();
    await expect(reopened.getByText("Telegram · Support Bot", { exact: true })).toBeVisible();
  });
  await step(21, async () => expect(page.getByRole("dialog")).toContainText("Support Group"));
  await step(22, async () => {
    await page.getByRole("link", { name: "Open Channel Center" }).click();
    await expect(page).toHaveURL(/\/channels$/);
  });
  await step(23, async () => {
    await expect(page.getByRole("heading", { name: "Channels", exact: true })).toBeVisible();
    await expect(page.getByText("Support Group", { exact: true }).first()).toBeVisible();
  });
  await step(24, async () => {
    await page.goto("/mission-control");
    await expect(page.getByText("Key 2 Lead", { exact: true }).first()).toBeVisible();
    const reopened = await openAgentConnections(page, "Telegram");
    await expect(reopened).toContainText("Support Group");
  });
  await step(25, async () => {
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox", { name: /^Inbound agent/ }).first().selectOption("");
    await dialog.getByRole("button", { name: "Remove route", exact: true }).click();
    await expect.poll(() => fixture.routeMutations.length).toBe(2);
  });
  await step(26, async () => {
    await closeDialog(page);
    await expect(page.getByRole("button", { name: "Open Telegram connections for Key 2 Lead" })).toHaveCount(0);
    expect(fixture.bindings.size).toBe(0);
    const state = await page.evaluate(async () => {
      const [directory, routes, snapshot] = await Promise.all([
        fetch("/api/openclaw/channels/directory?provider=telegram&accountId=telegram-support-bot&kind=groups").then((response) => response.json()),
        fetch("/api/openclaw/channels/agent-routes?agentId=agent-key-2-lead").then((response) => response.json()),
        fetch("/api/snapshot").then((response) => response.json())
      ]);
      return { directory, routes, snapshot };
    });
    expect(state.directory.entries.find((entry) => entry.routeId === ids.telegramSupportRouteId).agentId).toBeNull();
    expect(state.routes.routes).toHaveLength(0);
    expect(state.snapshot.nativeChannelRouteBadges?.[ids.agentId]).toBeUndefined();
  });

  expect(passed).toEqual(Array.from({ length: 26 }, (_, index) => index + 1));
});

test("Telegram STOPPED start is issued once and progresses to ONLINE", async ({ page }) => {
  const fixture = new ChannelAcceptanceFixture({ scenario: "telegram-stopped" });
  await openMissionControl(page, fixture);
  const dialog = await openAgentConnections(page, "Telegram");
  await expect(dialog).toContainText("Stopped");
  await dialog.getByRole("button", { name: "Start and continue" }).click();
  await expect(dialog.getByText("Support Group", { exact: true })).toBeVisible({ timeout: 20_000 });
  expect(fixture.startRequests).toEqual([{ provider: "telegram", accountId: ids.telegramAccountId }]);
  expect(fixture.startSequences.get(`telegram:${ids.telegramAccountId}`).states).toEqual(["STOPPED", "STOPPED", "STARTING", "ONLINE"]);
});

test("Telegram group permissions use native policy presets and reload from OpenClaw state", async ({ page }) => {
  const fixture = new ChannelAcceptanceFixture({ scenario: "telegram-online" });
  await openMissionControl(page, fixture);
  const connections = await openAgentConnections(page, "Telegram");

  await connections.getByRole("button", { name: "Open permissions for Support Group" }).click();
  const permissions = page.getByRole("dialog").last();
  await expect(permissions).toContainText("Who can trigger this agent?");
  await expect(permissions).toContainText("Capabilities in this group");
  await expect(permissions.getByRole("radio", { name: /Agent defaults/ })).toBeChecked();

  await permissions.getByRole("radio", { name: /Chat only/ }).check();
  await permissions.getByRole("radio", { name: /Selected people/ }).check();
  await permissions.getByRole("textbox", { name: "Telegram sender ID" }).fill("24680");
  await permissions.getByRole("button", { name: "Add" }).click();
  await permissions.getByRole("button", { name: "Save permissions" }).click();
  await expect.poll(() => fixture.permissionMutations.length).toBe(1);
  expect(fixture.permissionMutations[0].patch).toMatchObject({
    access: { mode: "selected", senderIds: ["24680"] },
    capabilities: { preset: "chat-only" }
  });

  await connections.getByRole("button", { name: "Open permissions for Support Group" }).click();
  const reloaded = page.getByRole("dialog").last();
  await expect(reloaded.getByRole("radio", { name: /Selected people/ })).toBeChecked();
  await expect(reloaded.getByRole("button", { name: "Remove sender 24680" })).toBeVisible();
  await expect(reloaded.getByRole("radio", { name: /Chat only/ })).toBeChecked();
  await expect(reloaded).toContainText("Agent-level OpenClaw restrictions still apply");
});

test("Telegram token setup never projects the credential and continues to the directory", async ({ page }) => {
  const fixture = new ChannelAcceptanceFixture({ scenario: "telegram-setup" });
  const consoleMessages = [];
  const responseBodies = [];
  page.on("console", (message) => consoleMessages.push(message.text()));
  page.on("response", async (response) => {
    if (!response.url().includes("/api/")) return;
    try {
      const body = await response.text();
      if (body) responseBodies.push(body);
    } catch {
      // Response may already be disposed; the acceptance assertion does not need it.
    }
  });
  await openMissionControl(page, fixture);
  const dialog = await openAgentConnections(page, "Telegram");
  await dialog.getByRole("button", { name: "Start setup" }).click();
  const token = dialog.getByLabel("Telegram bot token");
  await expect(token).toHaveAttribute("type", "password");
  await token.fill(CHANNEL_FIXTURE_TOKEN);
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await dialog.getByRole("button", { name: "Start and continue" }).click();
  await expect(dialog.getByText("Support Group", { exact: true })).toBeVisible({ timeout: 20_000 });
  expect(fixture.accountCreates).toEqual([{ provider: "telegram" }]);
  expect(fixture.startRequests).toEqual([{ provider: "telegram", accountId: fixture.createdTelegramAccountId }]);
  expect(consoleMessages.join("\n")).not.toContain(CHANNEL_FIXTURE_TOKEN);
  expect(responseBodies.join("\n")).not.toContain(CHANNEL_FIXTURE_TOKEN);
  expect(await page.locator("body").innerText()).not.toContain(CHANNEL_FIXTURE_TOKEN);
  const snapshot = await page.evaluate(async () => (await fetch("/api/snapshot")).json());
  const routes = await page.evaluate(async () => (await fetch("/api/openclaw/channels/agent-routes?agentId=agent-key-2-lead")).json());
  expect(JSON.stringify(snapshot)).not.toContain(CHANNEL_FIXTURE_TOKEN);
  expect(JSON.stringify(routes)).not.toContain(CHANNEL_FIXTURE_TOKEN);
});

test("Discord hierarchy keeps thread routing inherited from #support", async ({ page }) => {
  const fixture = new ChannelAcceptanceFixture({ scenario: "discord" });
  await openMissionControl(page, fixture);
  const dialog = await openAgentConnections(page, "Discord");
  await expect(dialog.getByText("SapienX Server", { exact: true })).toBeVisible();
  await expect(dialog.getByText("#support", { exact: true })).toBeVisible();
  await expect(dialog.getByText("#sales", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Connect to Key 2 Lead" }).nth(1).click();
  await expect.poll(() => fixture.routeMutations.length).toBe(1);
  await expect(dialog).toContainText("Connected");
  await closeDialog(page);
  await expect(page.getByRole("button", { name: "Open Discord connections for Key 2 Lead" })).toBeVisible();

  await page.goto("/channels?provider=discord");
  await expect(page.getByText("SapienX Server", { exact: true }).first()).toBeVisible();
  await page.getByText("#support", { exact: true }).first().click();
  await expect(page.getByText("#support", { exact: true }).last()).toBeVisible();
  await expect(page.locator('select:has(option:checked[value="agent-key-2-lead"])')).toBeVisible();
  await expect(page.getByText("Support thread", { exact: true })).toBeVisible();
  await page.getByText("Support thread", { exact: true }).click();
  await expect(page.locator("body")).toContainText("Threads inherit their parent peer in this OpenClaw release.");
  expect(await page.locator('select:has(option[value="agent-key-2-lead"])').count()).toBe(0);

  const boundState = await page.evaluate(async () => (await fetch("/api/openclaw/channels/directory?provider=discord&accountId=discord-support-bot&kind=groups")).json());
  const boundSupport = boundState.entries.find((entry) => entry.routeId === "discord-support");
  expect(boundSupport).toMatchObject({ agentId: ids.agentId, bindingMatch: "exact" });

  await page.goto("/mission-control");
  await expect(page.getByText("Key 2 Lead", { exact: true }).first()).toBeVisible();
  const reopened = await openAgentConnections(page, "Discord");
  await expect(reopened.getByText("#support", { exact: true }).first()).toBeVisible();
  const disconnect = reopened.getByRole("button", { name: "Disconnect", exact: true });
  await expect(disconnect).toHaveCount(1);
  await disconnect.click();
  await expect.poll(() => fixture.routeMutations.length).toBe(2);
  expect(fixture.routeMutations[1]).toMatchObject({
    route: {
      provider: "discord",
      accountId: ids.discordAccountId,
      kind: "channel",
      routeId: ids.discordSupportRouteId,
      parentRouteId: ids.discordServerRouteId
    },
    agentId: null
  });

  const removedState = await page.evaluate(async () => {
    const [directory, routes, snapshot] = await Promise.all([
      fetch("/api/openclaw/channels/directory?provider=discord&accountId=discord-support-bot&kind=groups").then((response) => response.json()),
      fetch("/api/openclaw/channels/agent-routes?agentId=agent-key-2-lead").then((response) => response.json()),
      fetch("/api/snapshot").then((response) => response.json())
    ]);
    return { directory, routes, snapshot };
  });
  const removedSupport = removedState.directory.entries.find((entry) => entry.routeId === ids.discordSupportRouteId);
  const removedThread = removedState.directory.entries.find((entry) => entry.routeId === ids.discordThreadRouteId);
  expect(removedSupport).toMatchObject({ agentId: null, bindingMatch: "none", inheritedFrom: null });
  expect(removedThread).toMatchObject({ agentId: null, bindingMatch: "none", inheritedFrom: null });
  expect(removedState.routes.routes).toHaveLength(0);
  expect(removedState.snapshot.nativeChannelRouteBadges?.[ids.agentId]).toBeUndefined();
  expect(fixture.routeMutations.filter(({ route }) => route.routeId === ids.discordThreadRouteId)).toHaveLength(0);

  await closeDialog(page);
  await expect(page.getByRole("button", { name: "Open Discord connections for Key 2 Lead" })).toHaveCount(0);

  await page.goto("/channels?provider=discord");
  await expect(page.getByText("SapienX Server", { exact: true }).first()).toBeVisible();
  await page.getByText("#support", { exact: true }).first().click();
  await expect(page.locator('select:has(option:checked[value="agent-key-2-lead"])')).toHaveCount(0);
  await expect(page.getByText("Support thread", { exact: true })).toBeVisible();
  await page.getByText("Support thread", { exact: true }).click();
  await expect(page.locator("body")).toContainText("Threads inherit their parent peer in this OpenClaw release.");
  expect(await page.locator('select:has(option[value="agent-key-2-lead"])').count()).toBe(0);
});

test("Agent badges show Telegram 2 and Discord 1 while default-only routes stay unbadged", async ({ page }) => {
  const fixture = new ChannelAcceptanceFixture({
    scenario: "discord",
    seedBindings: [
      { provider: "telegram", accountId: ids.telegramAccountId, kind: "group", routeId: ids.telegramSupportRouteId, parentRouteId: null, agentId: ids.agentId },
      { provider: "telegram", accountId: ids.telegramAccountId, kind: "group", routeId: ids.telegramReservationsRouteId, parentRouteId: null, agentId: ids.agentId },
      { provider: "discord", accountId: ids.discordAccountId, kind: "channel", routeId: ids.discordSupportRouteId, parentRouteId: ids.discordServerRouteId, agentId: ids.agentId },
      { provider: "telegram", accountId: ids.telegramAccountId, kind: "group", routeId: "telegram-default-only", parentRouteId: null, agentId: ids.defaultAgentId }
    ]
  });
  await openMissionControl(page, fixture);
  const telegramBadge = page.getByRole("button", { name: "Open Telegram connections for Key 2 Lead" });
  const discordBadge = page.getByRole("button", { name: "Open Discord connections for Key 2 Lead" });
  await expect(telegramBadge).toBeVisible();
  await expect(discordBadge).toBeVisible();
  await telegramBadge.hover();
  await expect(page.getByRole("tooltip")).toContainText("Telegram · 2 routes");
  await discordBadge.focus();
  await expect(page.getByRole("tooltip")).toContainText("Discord · 1 route");
  expect(await page.getByRole("button", { name: "Open Telegram connections for Main" }).count()).toBe(0);
});

for (const [theme, width] of [["light", 1280], ["dark", 390]]) {
  test(`MCP sign-in refreshes on the native deadline and after reconnect · ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(mode => localStorage.setItem("mission-control-surface-theme", mode), theme);
    await new ChannelAcceptanceFixture().install(page);
    let reads = 0;
    let renewed = false;
    let expired = false;
    await page.route("**/api/integrations/mcp", async route => {
      expect(route.request().method()).toBe("GET");
      reads++;
      await route.fulfill({ json: {
        servers: [{ name: "calendar", auth: "shared", enabled: true, transport: "streamable-http",
          sharedSignIn: !expired || renewed ? "authorized" : "requires-authorization" }],
        ...(!expired ? { recheckAfterMs: 1800 } : {})
      } });
    });
    await page.goto(`/mission-control?connectApp=mcp&connectAgent=${ids.agentId}&connectWorkspace=${ids.workspaceId}`);
    const verified = page.getByText("Shared sign-in verified at last refresh.");
    await expect(verified).toBeVisible({ timeout: 25000 });
    expired = true;
    const before = reads;
    await expect(page.getByText("Shared sign-in needs authorization.")).toBeVisible({ timeout: 6000 });
    expect(reads).toBe(before + 1);
    renewed = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(verified).toBeVisible();
    expect(reads).toBe(before + 2);
  });
}

for (const mobileRetry of [false, true]) {
  test(`chat roster recovery does not send a message · ${mobileRetry ? "mobile retry" : "desktop"}`, async ({ page }) => {
    const fixture = new ChannelAcceptanceFixture();
    if (mobileRetry) await page.setViewportSize({ width: 390, height: 844 });
    await fixture.install(page);
    let reads = 0;
    const sends = [];
    page.on("request", request => {
      if (request.method() === "POST" && request.url().includes("/chat")) sends.push(request.method());
    });
    await page.route("**/api/stream**", route => route.fulfill({
      contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n"
    }));
    await page.route("**/api/snapshot?force=true", route => {
      reads++;
      if (mobileRetry && reads === 1) return route.fulfill({ status: 503 });
      return route.fulfill({ json: fixture.snapshot() });
    });
    await page.goto(`/chat?employee=${ids.agentId}`);
    if (mobileRetry) {
      const retry = page.getByRole("button", { name: "Retry loading employees" });
      await expect(retry).toBeVisible({ timeout: 12000 });
      expect(reads).toBe(1);
      await retry.click();
    }
    await expect(page.getByRole("textbox", { name: "Message Key 2 Lead", exact: true })).toBeVisible({ timeout: 12000 });
    expect(reads).toBe(mobileRetry ? 2 : 1);
    expect(sends).toEqual([]);
  });
}
