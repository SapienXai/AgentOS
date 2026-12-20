import { chromium, expect, test, webkit } from "@playwright/test";

import { ChannelAcceptanceFixture } from "./channel-fixture.mjs";

for (const [engine, theme, width] of [[chromium, "dark", 1440], [webkit, "light", 390]]) {
  test(`shared tools submit only the selected flag in ${engine.name()} ${theme}`, async ({ baseURL }) => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: theme });
      await page.addInitScript(mode => localStorage.setItem("mission-control-surface-theme", mode), theme);
      await new ChannelAcceptanceFixture().install(page);
      const writes = [];
      const toolSettings = { browserEnabled: false, webFetchEnabled: true, webSearchEnabled: false };
      await page.route("**/api/settings/tools", route => {
        if (route.request().method() === "PATCH") {
          writes.push(route.request().postDataJSON());
          if (writes.length > 1) return route.fulfill({ status: 503, json: { error: "Refresh before retrying." } });
          toolSettings.browserEnabled = true;
          toolSettings.webFetchEnabled = false;
        }
        return route.fulfill({ json: { toolSettings } });
      });
      await page.goto(`${baseURL}/settings#ai-tools`);
      const toggle = page.getByRole("switch", { name: /^Browser access/ });
      const fetchToggle = page.getByRole("switch", { name: /^Web fetch/ });
      await expect(fetchToggle).toBeChecked();
      await toggle.press("Space");
      await expect(toggle).toBeChecked();
      await expect(fetchToggle).not.toBeChecked();
      await expect(toggle).toBeEnabled();
      await toggle.click();
      await expect(page.getByText("Refresh before retrying.")).toBeVisible();
      await expect(toggle).toBeChecked();
      expect(writes).toEqual([{ browserEnabled: true }, { browserEnabled: false }]);
    } finally {
      await browser.close();
    }
  });
}
