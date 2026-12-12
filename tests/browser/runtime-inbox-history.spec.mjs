import { expect, test } from "@playwright/test";

import { ChannelAcceptanceFixture } from "./channel-fixture.mjs";

test("historical workspace notes are dismissible without hiding current Gateway blockers", async ({ page, baseURL }) => {
  class RuntimeFixture extends ChannelAcceptanceFixture {
    activeBlocker = false;

    snapshot() {
      const snapshot = super.snapshot();
      snapshot.generatedAt = new Date().toISOString();
      snapshot.diagnostics.health = "degraded";
      snapshot.diagnostics.issues = [
        "workspaceContext: 87 runtimes with missing workspace context (0 active records). No live runs are affected."
      ];
      if (this.activeBlocker) {
        snapshot.diagnostics.runtimeIssues = [{
          id: "fixture-scope-upgrade",
          type: "scope_upgrade_pending",
          source: "openclaw_gateway",
          severity: "action_required",
          title: "Gateway access needs approval",
          message: "Approve this device before continuing.",
          status: "open",
          createdAt: snapshot.generatedAt,
          updatedAt: snapshot.generatedAt
        }];
      }
      return snapshot;
    }
  }

  const fixture = new RuntimeFixture();
  await fixture.install(page);
  await page.goto(`${baseURL}/updates`);

  const status = page.getByRole("button", { name: "Team status", exact: true });
  const inbox = page.getByRole("dialog", { name: "Runtime Inbox" });
  await status.click();
  await expect(inbox.getByText("No runtime alerts. Check Tasks for pending decisions.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Needs attention" })).toHaveCount(0);

  const history = inbox.getByText("Historical workspace notes", { exact: true });
  await expect(history).toBeVisible();
  await expect(inbox.getByText(/87 runtimes/)).toBeHidden();
  await history.click();
  await expect(inbox.getByText(/87 runtimes/)).toBeVisible();

  await inbox.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(history).toHaveCount(0);
  await expect(inbox.getByRole("heading", { name: "Runtime Issues" })).toBeFocused();
  await expect(inbox.getByRole("link", { name: "View diagnostics" })).toHaveAttribute("href", "/settings#diagnostics");

  await page.reload();
  await status.click();
  await expect(history).toHaveCount(0);
  await expect(inbox.getByText("No runtime alerts. Check Tasks for pending decisions.")).toBeVisible();

  fixture.activeBlocker = true;
  await page.reload();
  await page.getByRole("button", { name: "Needs attention", exact: true }).click();
  await expect(inbox.getByText("Gateway access needs approval")).toBeVisible();
  await expect(inbox.getByRole("button", { name: "Review devices" })).toBeVisible();
  await expect(history).toHaveCount(0);
});
