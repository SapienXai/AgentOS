import { expect, test } from "@playwright/test";

import { ChannelAcceptanceFixture } from "./channel-fixture.mjs";

const managerId = "key-2-lab-workspace-manager";
const specialistId = "key-2-lab-specialist";
const secondSpecialistId = "key-2-lab-second-specialist";
const automationName = "Advance the distribution plan";
const automationId = "distribution-plan";

class AgentPlacementFixture extends ChannelAcceptanceFixture {
  hasSpecialist = false;
  hasSecondSpecialist = false;
  hasAutomation = false;

  snapshot() {
    const snapshot = super.snapshot();
    const template = snapshot.agents[0];
    snapshot.generatedAt = new Date().toISOString();
    snapshot.agents = [{
      ...template,
      id: managerId,
      name: "Workspace Manager",
      identityName: "Workspace Manager",
      tools: ["browser"]
    }];
    if (this.hasSpecialist) {
      snapshot.agents.unshift({
        ...template,
        id: specialistId,
        name: "Research Specialist",
        identityName: "Research Specialist",
        createdVia: "agent",
        creatorAgentId: managerId
      });
    }
    if (this.hasSecondSpecialist) {
      snapshot.agents.unshift({
        ...template,
        id: secondSpecialistId,
        name: "Second Specialist",
        identityName: "Second Specialist"
      });
    }
    snapshot.workspaces[0].agentIds = snapshot.agents.map(({ id }) => id);
    if (this.hasAutomation) {
      const workspaceId = snapshot.workspaces[0].id;
      snapshot.tasks = [automationId, "weekly-review"].map((id, index) => {
        const name = index === 0 ? automationName : "Review campaign results";
        return {
          id: `operation:${id}`, key: `openclaw-cron:${id}`, title: name, mission: name, subtitle: "Weekly",
          status: "idle", workspaceId, primaryAgentId: specialistId, primaryAgentName: "Research Specialist",
          runtimeIds: [], agentIds: [specialistId], sessionIds: [], runIds: [], runtimeCount: 0,
          updateCount: 0, liveRunCount: 0, warningCount: 0,
          metadata: { source: "openclaw-cron", automationCard: {
            id, name, agentId: specialistId, workspaceId, count: 1, status: "paused", nextRunAt: null
          } }
        };
      });
    }
    return snapshot;
  }
}

for (const mobile of [false, true]) {
  test(`employee automation cards replace the distant saved layout on ${mobile ? "mobile" : "desktop"}`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 740 });
    await page.emulateMedia({ colorScheme: mobile ? "dark" : "light" });
    const fixture = new AgentPlacementFixture();
    fixture.hasSpecialist = true;
    fixture.hasAutomation = true;
    const workspaceId = fixture.snapshot().workspaces[0].id;
    const automationNodeId = `automation:${workspaceId}:${automationId}`;
    const storageKey = `mission-control-node-positions:v4:workspace:${workspaceId}${mobile ? ":compact" : ""}`;
    await page.addInitScript(({ key, id }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ [id]: { x: 72, y: 1611 } }));
    }, { key: storageKey, id: automationNodeId });
    await fixture.install(page);
    await page.goto("/mission-control");

    const agent = page.locator(`.react-flow__node[data-id="${specialistId}"]`);
    const card = page.locator(`.react-flow__node[data-id="${automationNodeId}"]`);
    const automation = card.getByRole("button", { name: `Open automation ${automationName}` });
    const nextAutomation = page.getByRole("button", { name: "Open automation Review campaign results" });
    const gap = async () => {
      const [owner, child] = await Promise.all([agent.boundingBox(), card.boundingBox()]);
      return owner && child ? Math.round((child.y - owner.y - owner.height) / (owner.width / 272)) : -1;
    };
    await expect(automation).toContainText("Paused");
    await expect.poll(gap).toBe(24);
    const connection = page.getByTestId(`rf__edge-edge:${specialistId}:${automationNodeId}`).locator(".mission-edge__path--core");
    await expect.poll(() => connection.evaluate((path) => path.getTotalLength())).toBeLessThan(32);
    const [first, second] = await Promise.all([automation.boundingBox(), nextAutomation.boundingBox()]);
    expect(second.y).toBeGreaterThan(first.y + first.height);
    expect(Math.abs(second.x - first.x)).toBeLessThan(2);

    if (!mobile) {
      await automation.focus();
      await automation.press("ArrowLeft");
      await expect.poll(() => page.evaluate(({ key, id }) =>
        JSON.parse(localStorage.getItem(key))[`attached:${id}`]?.x, { key: storageKey, id: automationNodeId })).toBe(-10);
      await page.reload();
      await expect.poll(gap).toBe(24);
      await expect.poll(async () => {
        const [owner, child] = await Promise.all([agent.boundingBox(), card.boundingBox()]);
        return Math.round((child.x - owner.x) / (owner.width / 272));
      }).toBe(-10);
      await automation.scrollIntoViewIfNeeded();
      await automation.press("Enter");
      await expect(page.getByRole("dialog", { name: automationName })).toBeVisible();
    }
  });
}

for (const mobile of [false, true]) {
  test(`new workspace agents are placed beside the Manager and revealed on ${mobile ? "mobile" : "desktop"}`, async ({ page }) => {
    if (mobile) {
      await page.setViewportSize({ width: 390, height: 740 });
    }
    await page.emulateMedia({ colorScheme: mobile ? "light" : "dark", reducedMotion: mobile ? "reduce" : "no-preference" });
    const fixture = new AgentPlacementFixture();
    await fixture.install(page);
    await page.goto("/mission-control");

    const manager = page.locator(`.react-flow__node[data-id="${managerId}"]`);
    const specialist = page.locator(`.react-flow__node[data-id="${specialistId}"]`);
    await expect(manager).toBeVisible();
    const zoom = page.getByRole("button", { name: "Fit canvas to view" });
    // The initial frame depends on the measured Manager card and viewport.
    await expect.poll(async () => (await manager.boundingBox())?.y ?? 0).toBeGreaterThan(100);
    const initialZoom = Number.parseInt(await zoom.innerText(), 10);
    await expect(manager.locator("[data-agent-creation-state]")).toHaveCount(0);
    fixture.hasSpecialist = true;

    await expect(specialist.locator('[data-agent-creation-state="online"]')).toBeVisible();
    await expect.poll(async () => {
      const [frame, original, added] = await Promise.all([
        page.locator(".react-flow").boundingBox(), manager.boundingBox(), specialist.boundingBox()
      ]);
      if (!frame || !original || !added) return false;
      return Math.abs(added.y - original.y) < 2 &&
        added.x - (original.x + original.width) > 45 &&
        Math.abs(added.x + added.width / 2 - (frame.x + frame.width / 2)) < 2 &&
        Math.abs(added.y + added.height / 2 - (frame.y + frame.height / 2)) < 2 &&
        added.height < frame.height - 100;
    }).toBe(true);
    await expect(specialist.getByText("Agent online", { exact: true })).toBeVisible();
    const revealedZoom = Number.parseInt(await zoom.innerText(), 10);
    expect(revealedZoom).toBeGreaterThan(initialZoom);
    expect(revealedZoom - initialZoom).toBeLessThanOrEqual(12);

    if (!mobile) {
      const savedPosition = await specialist.evaluate((node) => node.style.transform);
      fixture.hasSecondSpecialist = true;
      const second = page.locator(`.react-flow__node[data-id="${secondSpecialistId}"]`);
      await expect(second.getByText("Agent online", { exact: true })).toBeVisible();
      expect(await specialist.evaluate((node) => node.style.transform)).toBe(savedPosition);
      const [firstPosition, secondPosition] = await Promise.all([specialist.boundingBox(), second.boundingBox()]);
      expect(secondPosition.x).toBeGreaterThan(firstPosition.x + firstPosition.width);
      expect(Math.abs(secondPosition.y - firstPosition.y)).toBeLessThan(2);
    }
  });
}

for (const width of [320, 1440]) {
  test(`canvas frames the workspace and opens usable automation details at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: width === 320 ? "dark" : "light" });
    const fixture = new AgentPlacementFixture();
    fixture.hasSpecialist = true;
    fixture.hasAutomation = true;
    await fixture.install(page);
    const workspaceId = fixture.snapshot().workspaces[0].id;
    const job = {
      id: automationId, name: automationName, agentId: specialistId, workspaceId, status: "paused",
      enabled: false, capabilities: { mutable: true, runHistory: true }, health: { degraded: false },
      trigger: { kind: "cron", expression: "0 9 * * 1-5", timezone: "Europe/Istanbul" },
      prompt: "Check the distribution plan.", lastRunAt: null, nextRunAt: null
    };
    let unavailable = true;
    await page.route("**/api/operations?group=*", route => {
      if (unavailable) return route.fulfill({ status: 503, json: { error: "Schedule check failed" } });
      return route.fulfill({ json: {
        scheduler: { state: "available", enabled: true, mutable: true }, notices: [], runs: [],
        jobs: width === 320 ? [1, 2].map(slot => ({
          ...job, id: automationId + slot, series: { id: "series:review", slot: String(slot) },
          trigger: { kind: "at", at: `2026-12-1${slot}T06:00:00Z` }
        })) : [job]
      } });
    });
    await page.goto("/mission-control");
    const frame = page.locator(".react-flow");
    const header = page.getByRole("navigation", { name: "Workspace views" }).locator("..");
    await expect(header).toBeInViewport();
    await expect.poll(async () => {
      const [view, title] = await Promise.all([frame.boundingBox(), header.boundingBox()]);
      return Math.abs(title.x + title.width / 2 - view.x - view.width / 2);
    }).toBeLessThan(2);
    await expect(page.getByText("Workspace setup", { exact: true })).toHaveCount(0);
    const opener = page.getByRole("button", { name: "Open automation " + automationName });
    await opener.press("Enter");
    const dialog = page.getByRole("dialog", { name: automationName });
    await expect(dialog.getByRole("alert")).toContainText("Schedule check failed");
    unavailable = false;
    await dialog.getByRole("button", { name: "Retry" }).click();
    await expect(dialog.getByText("Next run")).toBeVisible();
    const controls = dialog.locator("article");
    expect((await controls.boundingBox()).width).toBeGreaterThan((await dialog.boundingBox()).width * 0.82);
    if (width === 320) {
      const slot = dialog.getByRole("combobox", { name: "Scheduled time" });
      await slot.click();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(slot).toHaveValue(automationId + "2");
    }
    const edit = dialog.getByRole("button", { name: /Edit automation/ });
    await edit.click();
    await expect(page.getByRole("dialog", { name: "Edit automation" })).toBeVisible();
    const frequency = page.getByRole("combobox", { name: "Frequency" });
    await expect(frequency).toHaveCSS("background-image", /url\(/);
    await expect(frequency).toHaveCSS("appearance", /^(none|base-select)$/);
    await frequency.click();
    await page.keyboard.press("Escape");
    await expect(frequency).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(edit).toBeFocused();
    await dialog.getByRole("button", { name: /^Delete / }).click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(opener).toBeFocused();
  });
}
