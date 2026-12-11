import { chromium, expect, test, webkit } from "@playwright/test";
import { ChannelAcceptanceFixture } from "./channel-fixture.mjs";

const futureVersion = "2099.1.1";
const defaultVersion = "2026.12.8";
const confirmation = "45fa235e-577e-4115-8eb5-6bfd88f5a3e4";

for (const [browserName, engine, theme, viewport] of [
  ["chromium", chromium, "light", { width: 1440, height: 920 }],
  ["webkit", webkit, "dark", { width: 390, height: 844 }]
]) {
  test(`Owner install discovery and consent on ${browserName} ${theme}`, async ({ baseURL }) => {
    const browser = await engine.launch();
    const page = await browser.newPage({ viewport, colorScheme: theme, reducedMotion: "reduce" });
    try {
      await page.addInitScript((mode) => localStorage.setItem("mission-control-surface-theme", mode), theme);
      const fixture = new ChannelAcceptanceFixture();
      const snapshot = fixture.snapshot.bind(fixture);
      fixture.snapshot = () => {
        const current = snapshot();
        return {
          ...current, workspaces: [], agents: [], models: [],
          diagnostics: {
            ...current.diagnostics, installed: false, loaded: false, rpcOk: false,
            version: undefined, modelReadiness: { ...current.diagnostics.modelReadiness, ready: false }
          }
        };
      };
      fixture.streamBody = () => [
        "event: snapshot", `data: ${JSON.stringify(fixture.snapshot())}`, "",
        "event: system-status",
        `data: ${JSON.stringify({ cliInstalled: false, gatewayReachable: false, gatewayReady: false, gatewayRegistered: false, gatewayConfigured: false, runtimeWritable: false })}`, "",
        "event: ready", "data: {}", "", ""
      ].join("\n");
      await fixture.install(page);
      let ownerCreated = false;
      const ownerStatus = () => ({ protectionEnabled: ownerCreated, authenticated: ownerCreated, locked: false, credentialConfigured: ownerCreated });
      await page.route("**/api/auth/status", (route) => route.fulfill({ json: ownerStatus() }));
      await page.route("**/api/auth/protection", (route) => {
        expect(route.request().postDataJSON().action).toBe("enable");
        ownerCreated = true;
        return route.fulfill({ json: ownerStatus() });
      });
      let discoveryAvailable = false;
      const reviewedVersions = [];
      let approval;
      let finishInstall;
      const installResult = new Promise((resolve) => { finishInstall = resolve; });
      await page.route("**/api/onboarding*", async (route) => {
        if (route.request().method() === "GET") {
          const query = new URL(route.request().url()).searchParams;
          if (query.get("discover") === "1") return route.fulfill({ json: { version: "2099.1.2" } });
          if (query.get("discover") === "versions") {
            if (!discoveryAvailable) return route.fulfill({ status: 503, json: { error: "The official stable release is unavailable." } });
            return route.fulfill({ json: { version: futureVersion, defaultVersion, versions: [defaultVersion, futureVersion, "2026.12.7"] } });
          }
          const version = query.get("target");
          reviewedVersions.push(version);
          return route.fulfill({ json: {
            version, confirmation, expiresAt: Date.now() + 120_000,
            review: { version, reason: "The package is verified. Dependency advisory information is unavailable." }
          } });
        }
        const request = route.request().postDataJSON();
        if (request.intent === "install") {
          approval = request;
          await installResult;
          return route.fulfill({
            contentType: "application/x-ndjson",
            body: JSON.stringify({ type: "done", phase: "installing-cli", ok: true, installedVersion: futureVersion,
              message: `OpenClaw v${futureVersion} is installed.`, stdout: "", stderr: "" }) + "\n"
          });
        }
        return route.fulfill({
          contentType: "application/x-ndjson",
          body: JSON.stringify({ type: "done", phase: "installing-gateway", ok: false,
            message: "Retry Gateway preparation.", stdout: "", stderr: "" }) + "\n"
        });
      });
      await page.goto(baseURL);
      const setup = page.getByRole("dialog", { name: "Set up AgentOS", exact: true });
      await setup.getByRole("button", { name: "Create owner account", exact: true }).click();
      await setup.getByLabel("Username", { exact: true }).fill("fixture-owner");
      await setup.getByLabel("Password", { exact: true }).fill("fixture-password");
      await setup.getByLabel("Confirm password", { exact: true }).fill("fixture-password");
      await setup.getByRole("button", { name: "Create owner account", exact: true }).click();
      await expect(setup.getByRole("alert").filter({ hasText: "The official stable release is unavailable." })).toBeVisible();
      await expect(setup.getByText("2026.12.7", { exact: false })).toHaveCount(0);
      discoveryAvailable = true;
      await setup.getByRole("button", { name: "Try again", exact: true }).click();
      const install = setup.getByRole("button", { name: "Install", exact: true });
      const version = setup.getByRole("combobox", { name: "Version to install" });
      await expect(version).toHaveValue(defaultVersion);
      await expect(version.locator(`option[value="${futureVersion}"]`)).toHaveText(`v${futureVersion} · Latest stable`);
      await expect(version.locator('option[value="2026.12.7"]')).toHaveCount(1);
      await install.click();
      const defaultReview = page.getByRole("dialog", { name: `Install OpenClaw v${defaultVersion}?`, exact: true });
      await expect(defaultReview).toBeVisible();
      await defaultReview.getByRole("button", { name: "Cancel", exact: true }).click();
      await version.selectOption(futureVersion);
      expect(reviewedVersions).toEqual([defaultVersion]);
      await install.click();
      const review = page.getByRole("dialog", { name: `Install OpenClaw v${futureVersion}?`, exact: true });
      await expect(review).toBeVisible();
      await expect(review.getByText(/Dependency advisory information is unavailable/)).toBeVisible();
      await expect(review.getByRole("button", { name: "Cancel", exact: true })).toBeInViewport();
      expect(approval).toBeUndefined();
      await page.keyboard.press("Escape");
      await expect(review).toBeHidden();
      await expect(install).toBeFocused();
      await install.click();
      await review.getByRole("button", { name: "Install", exact: true }).click();
      await expect.poll(() => approval).toMatchObject({
        intent: "install", installVersion: futureVersion, installConfirmation: confirmation, installRiskAccepted: true
      });
      expect(reviewedVersions).toEqual([defaultVersion, futureVersion, futureVersion]);
      await expect(setup.getByText("Installing", { exact: true })).toBeVisible();
      await expect(setup.getByText(`v${futureVersion}`, { exact: true })).toBeVisible();
      finishInstall();
      await expect(setup.getByText("Installed version", { exact: true })).toBeVisible();
      await expect(setup.getByText(`v${futureVersion}`, { exact: true })).toBeVisible();
      await expect(setup.getByRole("alert").filter({ hasText: "Retry Gateway preparation." })).toBeVisible();
      await expect(setup.getByText("Latest stable", { exact: true })).toBeVisible();
      await expect(setup.getByText("v2099.1.2", { exact: true })).toBeVisible();
      await expect(setup.getByRole("link", { name: "Review update" })).toHaveAttribute("href", "/updates");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    } finally {
      await browser.close();
    }
  });
}
