import { expect, test } from "@playwright/test";

import { ChannelAcceptanceFixture } from "./channel-fixture.mjs";

const previewResponse = () => ({
  preview: { summary: { deleteFolderCount: 2 }, nativeOpenClaw: { status: "ready" } },
  confirmation: { planId: "00000000-0000-4000-8000-000000000001", expiresAt: new Date(Date.now() + 60_000).toISOString() }
});

async function openUninstallSettings(page) {
  await page.goto("/settings#danger-zone");
  const firstRun = page.getByRole("button", { name: "Skip for now" });
  if (await firstRun.isVisible()) await firstRun.click();
  await page.getByRole("button", { name: "Review uninstall" }).click();
  return page.getByRole("dialog", { name: "Full uninstall", exact: true });
}

test("unfinished uninstall keeps the last confirmed step and requires a fresh review after reload", async ({ page }) => {
  await new ChannelAcceptanceFixture({ scenario: "telegram-online" }).install(page);
  let previews = 0;
  let executions = 0;
  await page.route("**/api/reset", async (route) => {
    const request = route.request().postDataJSON();
    if (request.intent === "preview") {
      previews++;
      return route.fulfill({ json: previewResponse() });
    }

    expect(request.intent).toBe("execute");
    executions++;
    return route.fulfill({
      contentType: "application/x-ndjson",
      body: JSON.stringify({ type: "status", phase: "agentos-workspaces", message: "Cleaning workspace folders" }) + "\n"
    });
  });

  const confirm = await openUninstallSettings(page);
  await confirm.getByRole("button", { name: "Uninstall", exact: true }).click();

  const recovery = page.getByRole("dialog", { name: "Uninstall recovery" });
  await expect(recovery.getByText("Uninstall needs attention")).toBeVisible();
  await expect(recovery.getByText("Confirmed", { exact: true })).toBeVisible();
  await expect(recovery.getByText("AgentOS local data")).toBeVisible();
  await expect(recovery.getByRole("button", { name: "Continue to setup" })).toHaveCount(0);

  await page.goto("/");
  await expect(recovery).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(recovery.getByRole("button", { name: "Review cleanup" })).toBeInViewport();
  await page.reload();
  await expect(recovery).toBeVisible();
  await recovery.getByRole("button", { name: "Review cleanup" }).click();

  const review = page.getByRole("dialog", { name: "Full uninstall", exact: true });
  await expect(review.getByRole("button", { name: "Uninstall", exact: true })).toBeEnabled();
  expect(previews).toBe(2);
  expect(executions).toBe(1);
});

test("verified local cleanup offers setup from the partial completion dialog", async ({ page }) => {
  await new ChannelAcceptanceFixture({ scenario: "telegram-online" }).install(page);
  await page.route("**/api/reset", (route) => {
    if (route.request().postDataJSON().intent === "preview") return route.fulfill({ json: previewResponse() });
    return route.fulfill({
      contentType: "application/x-ndjson",
      body: JSON.stringify({
        type: "done", target: "full-uninstall", status: "partial",
        ok: false, onboardingReady: true, message: "Local data was removed."
      }) + "\n"
    });
  });

  const confirm = await openUninstallSettings(page);
  await confirm.getByRole("button", { name: "Uninstall", exact: true }).click();
  const recovery = page.getByRole("dialog", { name: "Uninstall recovery" });
  await expect(recovery.getByText("Cleared", { exact: true })).toBeVisible();
  await page.reload();
  await recovery.getByRole("button", { name: "Continue to setup" }).click();
  await expect(page.getByRole("dialog", { name: "Set up AgentOS" })).toBeVisible();
  await expect(recovery).toHaveCount(0);
});
