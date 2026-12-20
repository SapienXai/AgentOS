import { expect, test } from "@playwright/test";
import { CHANNEL_FIXTURE_IDS, ChannelAcceptanceFixture } from "./channel-fixture.mjs";

test("a worker's assigned model loses its positive badge and actions on cooldown", async ({ page }) => {
  const { agentId } = CHANNEL_FIXTURE_IDS;
  await new ChannelAcceptanceFixture().install(page);
  let cooldown = false;
  const reads = [];
  await page.route("**/api/models/management**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("view") === "all") reads.push(params.get("agentId"));
    const blocked = cooldown && params.get("agentId") === agentId;
    await route.fulfill({
      json: {
        checkedAt: new Date().toISOString(),
        diagnostics: {},
        permissions: { canManageModels: true, canManageAgentModels: true },
        selection: { scope: "worker", agentId, configuredModelId: "openai/a" },
        models: ["a", "b"].map((id) => ({
          id: "openai/" + id,
          provider: "openai",
          providerName: "OpenAI",
          name: "Model " + id,
          tags: ["configured"],
          advanced: {},
          available: !blocked,
          availability: blocked ? "cooldown" : "ready"
        }))
      }
    });
  });
  await page.goto("/models?view=all&provider=openai&agent=" + agentId);
  const use = page.getByRole("button", { name: "Use Model b for Key 2 Lead" });
  await expect(use).toBeVisible();
  await expect(page.getByText("Assigned", { exact: true })).toBeVisible();
  await expect(page.getByText(/shared across the workspace/)).toBeVisible();
  cooldown = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(use).toHaveCount(0);
  await expect(page.getByText("Assigned", { exact: true })).toHaveCount(0);
  await expect(page.getByText("In use", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Cooling down", { exact: true })).toHaveCount(2);
  expect(reads.length).toBeGreaterThanOrEqual(2);
  expect(reads.every((id) => id === agentId)).toBe(true);
});
