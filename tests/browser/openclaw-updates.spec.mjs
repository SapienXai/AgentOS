import { expect, test, chromium, webkit } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { ChannelAcceptanceFixture } from "./channel-fixture.mjs";

const screenshotDir = process.env.AGENTOS_UPDATE_SCREENSHOTS;
const before = process.env.AGENTOS_UPDATE_BEFORE === "1";

for (const [browserName, engine] of [["chromium", chromium], ["webkit", webkit]]) {
  for (const [theme, viewport] of [
    ["light", { width: 1440, height: 920 }], ["dark", { width: 390, height: 844 }],
    ["dark", { width: 1440, height: 920 }], ["light", { width: 390, height: 844 }]
  ]) {
    test(`Updates: ${browserName}, ${theme}, ${viewport.width}px`, async ({ baseURL }) => {
      const browser = await engine.launch();
      const page = await browser.newPage({ viewport, colorScheme: theme });
      try {
        await page.addInitScript((mode) => localStorage.setItem("mission-control-surface-theme", mode), theme);
        await new ChannelAcceptanceFixture({ scenario: "telegram-online" }).install(page);
        let allowed = false;
        let requested = null;
        let runState = null;
        await page.route("**/api/openclaw/update-progress", async (route) => {
          const now = Date.now();
          const done = runState === "succeeded";
          const payload = {
            observedAt: new Date(now).toISOString(), connected: true, currentVersion: done ? "2026.12.7" : "2026.12.4",
            verification: { status: done ? "verified" : "pending" },
            run: runState ? { runId: "fixture-run", createdAtMs: now, updatedAtMs: now, status: runState,
              phase: done || runState === "rolled-back" ? "finished" : "activating", targetVersion: "2026.12.7", beforeVersion: "2026.12.4",
              reason: runState === "rolled-back" ? "OpenClaw restored the previous runtime after verification failed." : undefined, steps: [] } : null
          };
          await route.fulfill({ contentType: "text/event-stream", body: `event: progress\ndata: ${JSON.stringify(payload)}\n\n` });
        });
        await page.route("**/api/openclaw/updates?official=1&beta=*", async (route) => {
          const beta = new URL(route.request().url()).searchParams.get("beta") === "1";
          return route.fulfill({ json: { versions: beta ? ["2026.12.9-beta.2", "2026.12.7", "2026.12.6"] : ["2026.12.7", "2026.12.6"] } });
        });
        await page.route("**/api/openclaw/native-doctor*", async (route) => {
          if (route.request().method() === "POST") {
            requested = route.request().postDataJSON();
            return route.fulfill({ status: 409, json: { error: "The reviewed package identity changed." } });
          }
          const selected = new URL(route.request().url()).searchParams.get("target");
          const target = selected ?? "2026.12.7";
          const state = allowed ? "available-uncertified" : "blocked";
          await route.fulfill({ json: {
            snapshot: { update: { currentVersion: "2026.12.4", latestVersion: "2026.12.7", effectiveChannel: "stable" } },
            policy: {
              state, canRunNormalUpdate: allowed, recommendedVersion: "2026.11.5",
              requiresInformedConfirmation: allowed, effectiveChannel: "stable",
              reason: allowed ? "The package audit found no advisories." : "The package audit found unresolved advisories in ws.",
              productUpdate: { state, currentVersion: "2026.12.4", availableVersion: target,
                reason: allowed ? "The package audit found no advisories." : "The package audit found unresolved advisories in ws." },
              ownerReview: { version: "2026.12.7", reason: "Compatibility review is pending.", comparison: "unavailable" }
            },
            permissions: { canManageUpdates: true },
            confirmation: { connectionId: "fixture", effectiveChannel: "stable", availableVersion: "2026.12.7", currentVersion: "2026.12.4" }
          } });
        });
        await page.goto(`${baseURL}/updates`);
        await expect(page.getByRole("heading", { name: "Update blocked" })).toBeVisible();
        if (screenshotDir) {
          await mkdir(screenshotDir, { recursive: true });
          await page.screenshot({ path: path.join(screenshotDir, `${before ? "before" : "after"}-${browserName}-${theme}-${viewport.width}.png`), fullPage: true, animations: "disabled" });
        }
        if (before) return;
        await expect(page.getByText("The package audit found unresolved advisories in ws.")).toBeVisible();
        await expect(page.getByRole("link", { name: "Release notes" })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        allowed = true;
        await page.getByRole("button", { name: "Check for updates" }).click();
        const review = page.getByRole("button", { name: "Review & Update" });
        await expect(review).toBeEnabled();
        await review.click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toContainText("v2026.12.4 → v2026.12.7");
        await expect(dialog.getByRole("button", { name: "Update now" })).toBeVisible();
        if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, `review-${browserName}-${theme}-${viewport.width}.png`), animations: "disabled" });
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(review).toBeFocused();
        await review.click();
        await dialog.getByRole("button", { name: "Update now" }).click();
        await expect(page.getByText("The reviewed package identity changed.")).toBeVisible();
        expect(requested).toMatchObject({ action: "update.run", unverifiedAcknowledged: true });
        await page.getByText("Details and recovery", { exact: true }).click();
        await expect(page.getByRole("link", { name: "OpenClaw recovery guide" })).toBeVisible();
        await page.getByRole("button", { name: "Browse official versions" }).click();
        const releases = page.getByLabel("Release to review");
        await expect(releases.getByRole("option", { name: "v2026.12.9-beta.2" })).toHaveCount(0);
        await page.getByRole("checkbox", { name: "Include beta releases" }).check();
        await expect(releases.getByRole("option", { name: "v2026.12.9-beta.2" })).toHaveCount(1);
        await releases.selectOption("2026.12.6");
        await expect(page.getByText("Selected official release")).toBeVisible();
        await expect(page.locator("span").filter({ hasText: /^v2026\.12\.6$/ })).toBeVisible();
        await expect(page.getByText("Stable", { exact: true }).first()).toBeVisible();

        runState = "running";
        await page.reload();
        await expect(page.getByRole("list", { name: "Update stages" }).locator('[aria-current="step"]')).toHaveText("Install");
        runState = "succeeded";
        await page.reload();
        await expect(page.getByRole("heading", { name: "You’re up to date" })).toBeVisible();
        await expect(page.getByText("v2026.12.7", { exact: true })).toBeVisible();
        runState = "rolled-back";
        await page.reload();
        await expect(page.getByRole("heading", { name: "Previous version restored" })).toBeVisible();
        await expect(page.getByText("OpenClaw restored the previous runtime after verification failed.")).toBeVisible();
      } finally {
        await browser.close();
      }
    });
  }
}
