import { expect, test } from "@playwright/test";

import { ChannelAcceptanceFixture } from "./channel-fixture.mjs";

const managerId = "key-2-lab-workspace-manager";
const specialistId = "key-2-lab-specialist";
const secondSpecialistId = "key-2-lab-second-specialist";

class AgentPlacementFixture extends ChannelAcceptanceFixture {
  hasSpecialist = false;
  hasSecondSpecialist = false;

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
    return snapshot;
  }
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
