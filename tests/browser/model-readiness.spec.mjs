import { expect, test } from "@playwright/test";
import { CHANNEL_FIXTURE_IDS, ChannelAcceptanceFixture } from "./channel-fixture.mjs";

test("a worker's assigned model loses its positive badge and actions on cooldown", async ({ page }) => {
  const { agentId } = CHANNEL_FIXTURE_IDS;
  await new ChannelAcceptanceFixture().install(page);
  let cooldown = false;
  const reads = [];
  const setupReads = [];
  await page.route("**/api/models/management**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("view") === "all") reads.push(params.get("agentId"));
    if (params.has("setup")) setupReads.push(params.get("agentId"));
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
  expect(setupReads).toEqual([]);
  cooldown = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(use).toHaveCount(0);
  await expect(page.getByText("Assigned", { exact: true })).toHaveCount(0);
  await expect(page.getByText("In use", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Cooling down", { exact: true })).toHaveCount(2);
  expect(reads.length).toBeGreaterThanOrEqual(2);
  expect(reads.every((id) => id === agentId)).toBe(true);
  await page.getByRole("tab", { name: "Providers" }).click();
  await expect.poll(() => setupReads).toContain(agentId);
  expect(setupReads).toContain(null);
});

for (const theme of ["light", "dark"]) {
  for (const width of [390, 1280]) {
    test(`provider shows usage separately from cooldown and refreshes native status · ${theme} ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript(mode => localStorage.setItem("mission-control-surface-theme", mode), theme);
      await new ChannelAcceptanceFixture().install(page);
      const deadline = Date.now() + 3600000;
      let refreshed = false;
      const pendingRefresh = Promise.withResolvers();
      await page.route("**/api/models/management**", async route => {
        refreshed ||= new URL(route.request().url()).searchParams.get("refresh") === "1";
        if (refreshed) await pendingRefresh.promise;
        await route.fulfill({ json: {
          checkedAt: new Date().toISOString(), permissions: { canManageSecrets: true }, diagnostics: {},
          models: [], providers: [{
            id: "openai", name: "OpenAI", modelCount: 1, availableModelCount: refreshed ? 1 : 0,
            status: refreshed ? "connected" : "unavailable",
            authMethods: [], prepareOptions: [], profiles: [{ id: "fixture", status: "ok" }],
            usageWindows: [{ label: "Weekly", usedPercent: 100, resetAt: deadline }],
            ...(refreshed ? {} : { cooldownCount: 1, nextCooldownAt: deadline })
          }]
        } });
      });
      await page.goto("/models?view=providers");
      const card = page.getByRole("article").filter({ hasText: "OpenAI" });
      await expect(card.getByText("Cooling down", { exact: true })).toBeVisible();
      await expect(card.getByText(/Weekly.*100% used/)).toBeVisible();
      await expect(card.getByRole("button", { name: /Reconnect/ })).toHaveCount(0);
      await expect(card.locator("time").first()).toHaveAttribute("datetime", new Date(deadline).toISOString());
      expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      const loader = page.getByRole("status", { name: "Refreshing models" });
      try {
        await expect(loader).toBeVisible();
      } finally {
        pendingRefresh.resolve();
      }
      await expect(loader).toHaveCount(0);
      await expect(card.getByText("Connected", { exact: true })).toBeVisible();
      await expect(card.getByText(/Weekly.*100% used/)).toBeVisible();
      await expect(card.getByText("Cooling down")).toHaveCount(0);
    });
  }
}

for (const recovered of [false, true]) {
  test(recovered ? "recovery returns to saved accounts without silently activating the grant" :
    "Piko follows saved sign-in activation through model verification", async ({ page }) => {
    await new ChannelAcceptanceFixture().install(page);
    const activation = Promise.withResolvers();
    const verification = Promise.withResolvers();
    let checking = false;
    await page.route("**/api/models/management**", async route => {
      if (route.request().method() === "POST") {
        const { action } = route.request().postDataJSON();
        if (action === "resume-chatgpt-sign-in") {
          return route.fulfill({ json: { sessionId: "fixture", wizard: {
            done: false, step: { id: "confirm", type: "confirm", message: "Activate this saved sign-in?" }
          } } });
        }
        if (action === "wizard-next") {
          await activation.promise;
          checking = true;
          if (recovered) return route.fulfill({ json: { wizard: {
            done: true, status: "error", credentialRecovery: "verified",
            error: "Your sign-in is saved. OpenClaw verified your current OpenAI connection."
          } } });
          return route.fulfill({ json: { wizard: { done: true, status: "done", modelActivation: { modelRef: "openai/fixture" } } } });
        }
        return route.fulfill({ json: {} });
      }
      if (checking) await verification.promise;
      await route.fulfill({ json: {
        checkedAt: new Date().toISOString(), permissions: { canManageSecrets: true }, diagnostics: {},
        models: [], providers: [{
          id: "openai", name: "OpenAI", modelCount: 0, availableModelCount: 0, status: "unavailable",
          authMethods: [], prepareOptions: [],
          profiles: [{ id: "openai:setup-fixture", reasonCode: "setup_inactive", status: "unavailable" }]
        }]
      } });
    });
    await page.goto("/models?view=providers&connect=openai");
    await page.getByRole("button", { name: "Activate sign-in" }).click();
    const confirm = page.getByRole("button", { name: "Continue", exact: true });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    try {
      await expect(confirm).toBeDisabled();
      await expect(page.getByText("Updating provider connection", { exact: true })).toBeVisible();
      activation.resolve();
      await expect(page.getByText("Checking available models", { exact: true })).toBeVisible();
    } finally {
      activation.resolve();
      verification.resolve();
    }
    await expect(page.getByText("Checking available models", { exact: true })).toHaveCount(0);
    if (recovered) {
      await expect(page.getByRole("status").filter({ hasText: "verified your current OpenAI connection" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Activate sign-in" })).toBeEnabled();
    }
  });
}

for (const [theme, width] of [["dark", 390], ["light", 360], ["light", 1280]]) {
  test(`ChatGPT callback handoff · ${theme} ${width}`, async ({ page }) => {
    await page.addInitScript(mode => localStorage.setItem("mission-control-surface-theme", mode), theme);
    await page.setViewportSize({ width, height: 780 });
    await new ChannelAcceptanceFixture().install(page);
    const redirect = "http://localhost:41005/auth/callback";
    const externalUrl = "https://auth.openai.com/api/accounts/authorize?" + new URLSearchParams({
      redirect_uri: redirect, client_id: "fixture", state: "fixture-state", nonce: "nonce",
      code_challenge: "challenge", code_challenge_method: "S256", response_type: "code"
    });
    const answers = [];
    let popups = 0;
    page.on("popup", popup => { popups++; void popup.close(); });
    await page.context().route("https://auth.openai.com/**", route => route.abort());
    await page.route("**/api/models/management**", async route => {
      if (route.request().method() !== "POST") return route.fulfill({ json: {
        checkedAt: new Date().toISOString(), permissions: { canManageSecrets: true }, diagnostics: {}, models: [],
        providers: [{ id: "openai", name: "OpenAI", modelCount: 0, availableModelCount: 0, status: "unavailable",
          authMethods: [{ id: "openai-token-sharing", kind: "oauth", label: "ChatGPT" }], prepareOptions: [], profiles: [] }]
      } });
      const { action, answer } = route.request().postDataJSON();
      if (answer) answers.push(answer);
      const type = action === "start-auth" ? "note" : answer?.value ? "confirm" : "text";
      return route.fulfill({ json: { sessionId: "phone", wizard: { done: false,
        step: { id: type, type, externalUrl, message: type === "confirm" ? "Activate this saved sign-in?" : "Sign in" }
      } } });
    });
    await page.goto("/models?view=providers&connect=openai");
    await page.getByRole("button", { name: "Sign in with ChatGPT" }).click();
    const callback = page.getByLabel("Callback address");
    if (width > 767) {
      await expect(page.getByText("Sign-in didn’t return?")).toBeVisible();
      await expect(callback).toBeHidden();
      await page.getByText("Sign-in didn’t return?").click();
      expect(popups).toBe(1);
    }
    await expect(callback).toBeVisible();
    if (width <= 767) expect(popups).toBe(0);
    await expect(page.getByText(/localhost.*refused/i)).toBeVisible();
    await expect(page.getByRole("link", { name: /Open ChatGPT sign-in/ })).toHaveAttribute("href", externalUrl);
    await callback.fill(redirect + "?code=fake&state=other");
    const submit = page.getByRole("button", { name: "Complete sign-in" });
    await expect(submit).toBeDisabled();
    const value = redirect + "?code=fake&state=fixture-state&client_id=fixture";
    await callback.fill(value);
    await submit.click();
    await expect(page.getByText("Activate this saved sign-in?")).toBeVisible();
    expect(answers).toEqual([{ stepId: "note" }, { stepId: "text", value }]);
    await expect(callback).toHaveCount(0);
  });
}
