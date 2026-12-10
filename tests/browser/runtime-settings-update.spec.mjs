import { chromium, expect, test, webkit } from "@playwright/test";

import { ChannelAcceptanceFixture } from "./channel-fixture.mjs";

for (const { engine, theme, width } of [
  { engine: chromium, theme: "dark", width: 1440 },
  { engine: webkit, theme: "light", width: 1060 }
]) {
  test(`runtime settings shows the Gateway update in ${engine.name()} ${theme}`, async ({ baseURL }) => {
    const browser = await engine.launch();
    const page = await browser.newPage({
      viewport: { width, height: 640 },
      colorScheme: theme,
      reducedMotion: theme === "light" ? "reduce" : "no-preference"
    });
    try {
      await page.addInitScript((mode) => localStorage.setItem("mission-control-surface-theme", mode), theme);
      await new ChannelAcceptanceFixture().install(page);

      await page.route("**/api/settings/gateway", (route) => route.fulfill({ json: { authStatus: { native: { ok: true } } } }));
      const reads = [];
      let gatewayRecovered = false;
      await page.route("**/api/openclaw/native-doctor?view=update-summary*", async (route) => {
        const probe = new URL(route.request().url()).searchParams.has("probe");
        reads.push({ method: route.request().method(), probe });
        if (!gatewayRecovered && !probe) return route.fulfill({ status: 503, json: { error: "Gateway unavailable" } });
        gatewayRecovered = true;
        return route.fulfill({ json: {
          state: probe ? "available-uncertified" : "up-to-date",
          currentVersion: probe ? "2026.12.5" : "2026.12.7",
          availableVersion: probe ? "2026.12.7" : null,
          channel: "stable",
          canReview: probe,
          reason: "Gateway update status"
        } });
      });

      await page.goto(`${baseURL}/`);
      await expect.poll(() => page.locator("html").evaluate((element) => element.classList.contains("dark"))).toBe(theme === "dark");
      const trigger = page.getByRole("button", { name: "Open settings", exact: true });
      const panel = page.getByRole("region", { name: "Runtime settings" });
      await trigger.press("Enter");
      await expect(panel.getByText("Update status unavailable", { exact: true })).toBeVisible();
      await expect(panel.getByText("Couldn’t reach OpenClaw. Try checking again.")).toBeVisible();

      await panel.getByRole("button", { name: "Check again" }).click();
      await expect(panel.getByText("Update available", { exact: true })).toBeVisible();
      await expect(panel).toContainText("Running version v2026.12.5");
      await expect(panel).toContainText("Available version v2026.12.7");
      await expect(panel).not.toContainText("certified version");
      await expect(panel.getByRole("link", { name: "Review update" })).toHaveAttribute("href", "/updates");
      const menuBounds = await panel.boundingBox();
      expect(menuBounds.x).toBeGreaterThanOrEqual(0);
      expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(width);
      expect(menuBounds.y + menuBounds.height).toBeLessThanOrEqual(640);

      await panel.getByRole("link", { name: "Review update" }).press("Escape");
      await expect(trigger).toBeFocused();
      await expect(panel).toBeHidden();
      await trigger.press("Enter");
      await expect(panel.getByText("OpenClaw is up to date", { exact: true })).toBeVisible();
      await expect(panel.getByRole("link", { name: "Review update" })).toHaveCount(0);
      expect(reads.every(({ method }) => method === "GET")).toBe(true);
      expect(reads[0].probe).toBe(false);
      expect(reads.some(({ probe }) => probe)).toBe(true);
      expect(reads.at(-1).probe).toBe(false);
    } finally {
      await browser.close();
    }
  });
}
