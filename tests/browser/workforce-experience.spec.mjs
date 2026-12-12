import { expect, test } from "@playwright/test";
import { ChannelAcceptanceFixture } from "./channel-fixture.mjs";

class TeamFixture extends ChannelAcceptanceFixture {
  constructor(names) {
    super();
    this.names = names;
  }

  snapshot() {
    const snapshot = super.snapshot();
    snapshot.agents = this.names.map((name, index) => ({
      ...snapshot.agents[0], isDefault: index === 0, id: "employee-" + index, name, identityName: name
    }));
    snapshot.workspaces[0].agentIds = snapshot.agents.map(agent => agent.id);
    return snapshot;
  }
}

test("search a large team and recover from an empty result on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await new TeamFixture(Array.from({ length: 200 }, (_, i) => "Designer " + i)).install(page);
  await page.goto("/team");
  const cards = page.locator(".workforce-person");
  await expect(cards).toHaveCount(200);
  const search = page.getByPlaceholder("Search employees");
  await search.fill("Designer 199");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("Designer 199");
  await search.fill("No matching employee");
  await expect(page.getByText("No employees match")).toBeVisible();
  await search.clear();
  await expect(cards).toHaveCount(200);
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390);
});

for (const width of [320, 390, 768, 1440]) {
  test("employee cards stay separate at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: width === 390 ? "light" : "dark" });
    await new TeamFixture(["Lead", "Research", "Design", "Operations"]).install(page);
    await page.goto("/mission-control");
    const cards = page.locator(".react-flow__node-agent");
    await expect(cards).toHaveCount(4);
    await expect.poll(async () => cards.evaluateAll(elements => {
      const rects = elements.map(element => element.getBoundingClientRect());
      return rects.every((a, i) => a.width && rects.every((b, j) =>
        i === j || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
    })).toBe(true);
    if (width <= 390) {
      const picker = page.getByLabel("Focus employee");
      await picker.selectOption("employee-2");
      await expect(picker).toHaveValue("employee-2");
      await expect(page.getByRole("link", { name: "Profile", exact: true })).toHaveAttribute("href", "/agents/employee-2");
      await expect(page.getByRole("region", { name: "Employee controls" }).getByRole("button", { name: "Task" })).toBeInViewport();
    }
  });
}

test("More keeps focus and returns it on Escape", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await new ChannelAcceptanceFixture().install(page);
  await page.goto("/team");
  const opener = page.getByRole("button", { name: "More", exact: true });
  await expect(page.locator(".workforce-person").first()).toBeVisible();
  await opener.focus();
  await opener.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  await expect(drawer).toBeVisible();
  for (let n = 0; n < 22; n++) {
    await page.keyboard.press("Tab");
    await expect.poll(() => drawer.evaluate(el => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
});

test("routing simulator has named controls and loads through Channels", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  await page.goto("/channels");
  await page.getByRole("link", { name: "Test routing" }).click();
  await expect(page.getByRole("combobox", { name: "Provider" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Account", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Route Simulator" })).toBeVisible();
});

test("failed assignments retain text and the same request ID on retry", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  const ids = [];
  await page.route("**/api/mission", route => {
    ids.push(route.request().postDataJSON().requestId);
    return route.fulfill({ status: 503, json: { error: "Temporary failure" } });
  });
  await page.goto("/missions");
  const open = page.getByRole("button", { name: "Assign task", exact: true }).first();
  await expect(open).toBeEnabled();
  await open.click();
  const employee = page.locator("#mission-agent");
  await employee.selectOption({ index: 1 });
  const goal = page.locator("#mission-goal");
  await goal.fill("Prepare a launch brief");
  await page.getByRole("button", { name: "Start task" }).click();
  await expect(page.getByText("Temporary failure")).toBeVisible();
  await page.keyboard.press("Escape");
  await open.click();
  await expect(goal).toHaveValue("Prepare a launch brief");
  await page.getByRole("button", { name: "Start task" }).click();
  await expect(page.getByText("Temporary failure")).toBeVisible();
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBeTruthy();
  expect(ids[0]).toBe(ids[1]);
});

test("a lost dispatch response checks the original request before retrying", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  const requests = [];
  await page.route(/\/api\/mission(\?|$)/, route => {
    const request = route.request();
    if (request.method() === "POST") {
      requests.push(request.postDataJSON().requestId);
      return route.abort("failed");
    }
    requests.push(new URL(request.url()).searchParams.get("requestId"));
    return route.fulfill({ status: 404, json: { error: "Not found" } });
  });
  await page.goto("/missions");
  await page.getByRole("button", { name: "Assign task", exact: true }).first().click();
  await page.locator("#mission-agent").selectOption({ index: 1 });
  await page.locator("#mission-goal").fill("Check delivery");
  await page.getByRole("button", { name: "Start task" }).click();
  await expect(page.getByText(/Task status is unconfirmed/)).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toBeTruthy();
  expect(requests[1]).toBe(requests[0]);
  await expect(page.locator("#mission-goal")).toHaveValue("Check delivery");
});

test("assignment suggests a teammate, respects manual choices and keeps team mode on retry", async ({ page }) => {
  await new TeamFixture(["Alex", "Design", "Review"]).install(page);
  const submissions = [];
  await page.route("**/api/mission", route => {
    submissions.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { error: "Check the workspace" } });
  });
  await page.goto("/missions");
  const open = page.getByRole("button", { name: "Assign task", exact: true }).first();
  await open.focus();
  await open.press("Enter");
  await expect(page.locator("#mission-goal")).toBeFocused();
  await page.locator("#mission-goal").fill("Design a poster");
  const agent = page.locator("#mission-agent");
  await expect(agent).toHaveValue("employee-1");
  await agent.selectOption("employee-0");
  await page.getByRole("checkbox", { name: /Work as a team/ }).check();
  await page.locator("#mission-goal").fill("Review the poster");
  await expect(agent).toHaveValue("employee-0");
  await page.getByRole("button", { name: "Start task" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Check the workspace" })).toBeVisible();
  expect(submissions[0]).toMatchObject({ agentId: "employee-0", coordinateTeam: true });
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
});

test("task search stays local and the weekly report includes earlier completions", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const fixture = new ChannelAcceptanceFixture();
  await fixture.install(page);
  const workspaceId = fixture.snapshot().agents[0].workspaceId;
  let searches = 0;
  await page.route(/\/api\/missions(\?|$)/, route => {
    if (new URL(route.request().url()).searchParams.has("search")) searches++;
    return route.fulfill({ json: { generatedAt: new Date().toISOString(), summary: { needsYou: 0 },
      missions: [{ id: "draft", title: "Launch brief", goal: "Draft", state: "completed", stateLabel: "Done",
        workspaceId, primaryAgentName: "Alex", activeWorkers: [], humanControlItems: [],
        completedAt: new Date(Date.now() - 172800000).toISOString() }] } });
  });
  await page.goto("/missions");
  await expect(page.getByText("Launch brief")).toBeVisible();
  await page.getByLabel("Search tasks").fill("missing");
  await expect(page.getByText("No tasks match")).toBeVisible();
  await page.getByLabel("Clear search").click();
  await expect(page.getByText("Launch brief")).toBeVisible();
  const report = page.getByRole("button", { name: "Report", exact: true });
  await report.focus();
  await report.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Launch brief")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Last 7 days" }).click();
  await expect(dialog.getByText("Launch brief")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(report).toBeFocused();
  expect(searches).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("weekly report template only schedules after confirmation and honors save paused", async ({ page }) => {
  await new ChannelAcceptanceFixture().install(page);
  const writes = [];
  await page.route(/\/api\/operations(\?|$)/, route => {
    if (route.request().method() === "POST") {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, jobId: "weekly" } });
    }
    return route.fulfill({ json: { jobs: [], notices: [], scheduler: { state: "available", enabled: false, mutable: true } } });
  });
  await page.goto("/missions?view=scheduled");
  await page.getByRole("button", { name: "New automation" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Weekly review" }).click();
  await expect(dialog.getByLabel("Frequency")).toHaveValue("weekly");
  await expect(dialog.getByLabel("Save paused")).toBeChecked();
  expect(writes).toHaveLength(0);
  await dialog.locator('button[type="submit"]').click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ action: "create", enabled: false, trigger: { kind: "cron", expression: "0 9 * * 1" } });
});
