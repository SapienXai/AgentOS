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

test("an empty Canvas offers setup even when OpenClaw still reports a run", async ({ page }) => {
  const fixture = new ChannelAcceptanceFixture();
  const populatedSnapshot = fixture.snapshot.bind(fixture);
  fixture.snapshot = () => {
    const snapshot = populatedSnapshot();
    return {
      ...snapshot,
      workspaces: [],
      agents: [],
      models: [],
      diagnostics: {
        ...snapshot.diagnostics,
        modelReadiness: {
          ...snapshot.diagnostics.modelReadiness,
          ready: false,
          defaultModel: null,
          resolvedDefaultModel: null,
          defaultModelReady: false,
          recommendedModelId: null,
          availableModelCount: 0,
          totalModelCount: 0,
          remoteModelCount: 0
        }
      },
      runtimes: [{
        id: "prior-run", key: "prior-run", source: "turn", status: "running",
        title: "Earlier run", subtitle: "", agentId: "removed-agent",
        updatedAt: null, ageMs: null, metadata: {}
      }]
    };
  };
  await fixture.install(page);
  let aiState = null;
  await page.route("**/api/onboarding/siwc*", (route) => route.fulfill({ json: { state: aiState } }));
  let ownerRequests = 0;
  await page.route("**/api/auth/protection", (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON().action).toBe("enable");
    ownerRequests++;
    if (ownerRequests === 1) {
      return route.fulfill({ status: 503, json: { error: "Try creating the account again." } });
    }
    return route.fulfill({ json: { protectionEnabled: true, authenticated: true, locked: false, credentialConfigured: true } });
  });

  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const start = page.getByRole("region", { name: "Your workspace starts here" });
  const continueSetup = start.getByRole("button", { name: "Continue setup" });
  const setup = page.getByRole("dialog", { name: "Set up AgentOS" });
  const activeStep = setup.getByRole("list", { name: "Onboarding progress" }).locator('[aria-current="step"]');
  await expect(continueSetup).toBeInViewport();
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await continueSetup.click();
  await expect(activeStep).toHaveText("Security");
  const artwork = setup.locator('img[src="/assets/owner-setup-lock.webp"]');
  await expect(artwork).toHaveJSProperty("naturalWidth", 640);
  await expect(setup.getByRole("button", { name: "Create owner account" })).toBeInViewport();
  const card = setup.locator(".workforce-setup-card");
  const securityLayout = await card.boundingBox();
  await setup.getByRole("button", { name: "OpenClaw setup" }).click();
  await expect(setup.getByRole("heading", { name: "OpenClaw is ready" })).toBeVisible();
  await expect(activeStep).toHaveText("OpenClaw");
  await expect(setup.getByText("Installed version")).toBeVisible();
  await expect(setup.getByText("Setup details", { exact: true })).toBeVisible();
  await expect.poll(async () => {
    const box = await card.boundingBox();
    return box && [Math.round(box.width), Math.round(box.height)];
  }).toEqual([Math.round(securityLayout.width), Math.round(securityLayout.height)]);
  await setup.getByRole("button", { name: "Continue to security" }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(setup.getByRole("heading", { name: "Secure your AgentOS" })).toBeVisible();
  await expect(artwork).toBeHidden();
  await expect(activeStep).toHaveText("Security");
  await expect(setup.getByRole("button", { name: "Return to Canvas" })).toBeInViewport();
  const submit = setup.getByRole("button", { name: "Create owner account" });
  await expect(submit).toBeInViewport();
  await submit.click();
  await expect(setup.getByLabel("Username")).toBeFocused();
  expect(ownerRequests).toBe(0);
  await page.keyboard.press("Escape");
  await expect(setup).toBeHidden();
  await expect(continueSetup).toBeFocused();

  await continueSetup.click();
  await setup.getByLabel("Username").fill("preview-owner");
  const password = setup.getByLabel("Password", { exact: true });
  await password.fill("fixture-passphrase");
  await setup.getByLabel("Confirm password", { exact: true }).fill("fixture-passphrase");
  await setup.getByRole("button", { name: "Show passwords" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await setup.getByRole("button", { name: "Hide passwords" }).click();
  await expect(password).toHaveAttribute("type", "password");
  await submit.click();
  await expect(setup.getByRole("alert")).toHaveText("Try creating the account again.");
  await submit.click();
  await expect(setup.getByRole("region", { name: "Connect AI" })).toBeVisible();
  await expect(activeStep).toHaveText("AI connection");
  await expect(setup.getByRole("button", { name: "Continue with ChatGPT" })).toBeInViewport();
  expect(ownerRequests).toBe(2);

  aiState = { phase: "ready", model: "fixture-model", reused: true };
  await setup.getByRole("button", { name: "Setup details" }).click();
  await setup.getByRole("button", { name: "Connect your AI", exact: true }).click();
  await setup.getByRole("button", { name: "Create your first workspace" }).click();
  const workspace = page.getByRole("dialog", { name: "Welcome to AgentOS", exact: true });
  await expect(workspace.getByRole("textbox", { name: "What are you working on?" })).toBeVisible();
});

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
