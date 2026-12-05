import assert from "node:assert/strict";
import test from "node:test";

import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import { buildConnectorCatalog, connectorViewForIntegration } from "@/lib/agentos/integrations/connector-catalog";

test("native discovery adds an unfamiliar provider without inventing employee access", () => {
  const snapshot = {
    agents: [{ id: "manager", workspaceId: "company" }],
    surfaceRuntime: { providerOrder: [], accountsByProvider: {} }
  } as unknown as MissionControlSnapshot;
  const matrix = { id: "matrix", label: "Matrix", docsUrl: "https://docs.openclaw.ai/channels/matrix",
    installed: false, origin: "installable" } as const;
  const apps = buildConnectorCatalog({ snapshot, channels: [matrix], agentId: "manager" });
  const item = apps.find(({ id }) => id === "matrix");
  assert.equal(item?.docsUrl, matrix.docsUrl);
  assert.equal(item?.status, "Install needed");
  assert.equal(apps.find(({ id }) => id === "webchat")?.status, "Built in");
  assert.equal(apps.find(({ id }) => id === "github")?.status, "Review setup");
  assert.equal(connectorViewForIntegration("email", "email"), "email-automation");
  assert.equal(apps.find(({ id }) => id === "chrome")?.status, "Setup needed");
  const chrome = buildConnectorCatalog({ snapshot, agentId: "manager", chromeRelayConnected: true })
    .find(({ id }) => id === "chrome");
  assert.equal(chrome?.status, "Check access");
});

test("account and browser readiness are scoped to the exact employee and live connection", () => {
  const snapshot = {
    agents: [{ id: "manager", workspaceId: "company" }, { id: "worker", workspaceId: "company" }],
    surfaceRuntime: {
      providerOrder: ["telegram"],
      accountsByProvider: {
        telegram: {
          "another-bot": { accountId: "another-bot", configured: true, connected: true, source: "gateway-status" },
          "team-bot": { accountId: "team-bot", configured: true, connected: true, source: "config-only" }
        }
      }
    },
    nativeChannelRouteBadges: { manager: { providers: [{ provider: "telegram", routeCount: 1, accountIds: ["team-bot"] }] } }
  } as unknown as MissionControlSnapshot;
  const browserAccounts = [
    { primaryDomain: "mail.google.com", allowedAgentIds: ["manager"], workspaceId: "other",
      connectionStatus: "connected", verificationSource: "provider_verified" },
    { primaryDomain: "mail.google.com", allowedAgentIds: ["worker"], workspaceId: "company",
      connectionStatus: "connected", verificationSource: "provider_verified" }
  ];
  const status = (agentId: string, id: string, browserDispatchSupported = true) =>
    buildConnectorCatalog({ snapshot, agentId, browserAccounts, browserDispatchSupported }).find((app) => app.id === id)?.status;
  assert.equal(status("manager", "telegram"), "Check access");
  snapshot.surfaceRuntime.accountsByProvider.telegram!["team-bot"]!.source = "gateway-status";
  assert.equal(status("manager", "telegram"), "Ready");
  assert.equal(status("worker", "telegram"), "Check access");
  assert.equal(status("manager", "gmail"), "Check access");
  assert.equal(status("worker", "gmail", false), "Check access");
  assert.equal(status("worker", "gmail"), "Ready");
});
