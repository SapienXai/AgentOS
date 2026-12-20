import { expect, test } from "@playwright/test";
import { ChannelAcceptanceFixture } from "./channel-fixture.mjs";

for (const [theme, width] of [["light", 1280], ["dark", 390]]) {
  test(`recheck preserves uncertain delivery without resending · ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(mode => localStorage.setItem("mission-control-surface-theme", mode), theme);
    await new ChannelAcceptanceFixture().install(page);
    const checks = [];
    const writes = [];
    await page.route("**/api/human-control**", async route => {
      const request = route.request();
      const params = new URL(request.url()).searchParams;
      if (request.method() !== "GET") writes.push(request.method());
      if (params.has("recheck")) checks.push(params.get("taskId"));
      await route.fulfill({ json: {
        items: [{
          id: "one", type: "runtime-issue", source: { taskId: "work-1", kind: "task", system: "openclaw" },
          worker: { id: "worker-1", label: "Operations" }, mission: { id: "m1", title: "Send report" },
          title: "Delivery unconfirmed", summary: "Response lost", severity: "high", status: "pending",
          availableActions: [{ id: "inspect", label: "Inspect" }],
          recovery: { reason: "unconfirmed", elapsedMs: 91000, profile: "…123456", activeFallback: "test/local" }
        }],
        summary: { totalPending: 1, runtimeIssues: 1 }, sources: { runtime: "available" },
        recheck: params.has("recheck") ? { doctor: "healthy", task: "unverified" } : undefined
      } });
    });
    await page.goto("/human-control");
    const button = page.getByRole("button", { name: "Recheck Send report" });
    await expect(button).toBeVisible();
    await expect(page.getByText(/Total wait at last check 1m 31s/)).toBeVisible();
    await button.focus();
    await button.press("Enter");
    await expect(page.getByText(/Task recovery is unverified/)).toBeVisible();
    await expect(button).toBeFocused();
    expect(checks).toEqual(["work-1"]);
    expect(writes).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
