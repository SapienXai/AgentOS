import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import { isBrowserToolDenied } from "@/lib/openclaw/browser-profile-types";
import { getSurfaceCatalogEntry } from "@/lib/openclaw/surface-catalog";
import { integrationRegistry } from "./registry";

export const connectorCategories = ["All", "Communication", "Productivity", "Development", "Browser", "More"] as const;
export type ConnectorCategory = typeof connectorCategories[number];

export type NativeChannelListing = {
  id: string;
  label: string;
  docsUrl: string | null;
  installed: boolean;
  origin: "available" | "installable" | "runtime";
  packageName?: string;
  version?: string;
};

export type ConnectorCatalogResponse = {
  source: "openclaw-cli+gateway" | "openclaw-gateway";
  catalogVersion: string | null;
  channels: NativeChannelListing[];
  complete: boolean;
};

type FriendlyConnector = {
  id: string;
  name: string;
  category: Exclude<ConnectorCategory, "All">;
  kind: "browser" | "website" | "google" | "mcp" | "reference" | "automation";
  docsUrl?: string;
  hostname?: string;
  endpoint?: string;
};

const presentations = {
  chrome: { id: "chrome", name: "Chrome", category: "Browser", kind: "browser" },
  website: { id: "website", name: "Connect website", category: "Browser", kind: "website" },
  gmail: { id: "gmail", name: "Gmail", category: "Productivity", kind: "google", hostname: "mail.google.com" },
  "google-drive": { id: "google-drive", name: "Google Drive", category: "Productivity", kind: "google", hostname: "drive.google.com" },
  "google-calendar": { id: "google-calendar", name: "Google Calendar", category: "Productivity", kind: "google", hostname: "calendar.google.com" },
  "google-contacts": { id: "google-contacts", name: "Google Contacts", category: "Productivity", kind: "google", hostname: "contacts.google.com" },
  github: { id: "github", name: "GitHub", category: "Development", kind: "reference", docsUrl: "https://github.com/github/github-mcp-server#remote-github-mcp-server" },
  notion: { id: "notion", name: "Notion", category: "Productivity", kind: "mcp", endpoint: "https://mcp.notion.com/mcp", docsUrl: "https://developers.notion.com/docs/mcp" },
  linear: { id: "linear", name: "Linear", category: "Development", kind: "mcp", endpoint: "https://mcp.linear.app/mcp/readonly", docsUrl: "https://linear.app/docs/mcp" },
  vercel: { id: "vercel", name: "Vercel", category: "Development", kind: "reference", docsUrl: "https://vercel.com/docs/agent-resources/vercel-mcp" },
  supabase: { id: "supabase", name: "Supabase", category: "Development", kind: "reference", docsUrl: "https://supabase.com/docs/guides/ai-tools/mcp" },
  neon: { id: "neon", name: "Neon", category: "Development", kind: "reference", docsUrl: "https://neon.com/docs/ai/neon-mcp-server" },
  stripe: { id: "stripe", name: "Stripe", category: "Development", kind: "reference", docsUrl: "https://docs.stripe.com/mcp" },
  "email-automation": { id: "email-automation", name: "Email automation", category: "More", kind: "automation" }
} satisfies Record<string, FriendlyConnector>;

const connectorPresentations: Record<string, FriendlyConnector> = presentations;
export const featuredConnectorIds = ["chrome", "telegram", "whatsapp", "gmail", "discord", "slack", "google-drive", "google-calendar", "github"];
export const inlineChannelIds = new Set(["telegram", "discord", "slack", "whatsapp"]);

export type ConnectorEntry = Omit<FriendlyConnector, "kind"> & {
  kind: FriendlyConnector["kind"] | "channel" | "built-in";
  status: "Route connected" | "Signed in" | "Access denied" | "Running" | "Disconnected" | "Check access" | "Setup needed" | "Install needed" | "Native setup" | "Built in" | "Review setup";
  featured: boolean;
  channel?: NativeChannelListing;
};

export function hasConnectorConnection(app: ConnectorEntry) {
  return app.status === "Route connected" || app.status === "Signed in";
}

export function getConnectorPresentation(id: string): FriendlyConnector | undefined {
  return Object.hasOwn(connectorPresentations, id) ? connectorPresentations[id] : undefined;
}

export function connectorViewForIntegration(id: string, surfaceProvider?: string | null) {
  return id === "email" ? "email-automation" : getConnectorPresentation(id)?.id ?? surfaceProvider ?? null;
}

export function buildConnectorCatalog(input: {
  snapshot: MissionControlSnapshot;
  agentId: string;
  channels?: NativeChannelListing[];
  browserAccounts?: readonly { primaryDomain: string; allowedAgentIds: string[]; workspaceId: string; connectionStatus: string; verificationSource: string }[];
  browserDispatchSupported?: boolean;
  chromeRelayConnected?: boolean;
  chromeManagedRunning?: boolean;
}): ConnectorEntry[] {
  const { snapshot, agentId } = input;
  const agent = snapshot.agents.find((entry) => entry.id === agentId);
  const workspaceId = agent?.workspaceId;
  const channelsById = new Map(input.channels?.map((channel) => [channel.id, channel]));
  const ids = new Set([
    ...integrationRegistry.flatMap((entry) => entry.surfaceProvider && entry.surfaceKind === "chat" ? [entry.surfaceProvider] : []),
    ...inlineChannelIds,
    ...channelsById.keys(),
    ...(snapshot.surfaceRuntime?.providerOrder ?? [])
  ]);
  const agentRoutes = snapshot.nativeChannelRouteBadges?.[agentId]?.providers ?? [];
  const channels: ConnectorEntry[] = [];
  for (const id of ids) {
    if (id === "webchat" || id === "qa-channel" || getSurfaceCatalogEntry(id).kind !== "chat") continue;
    const channel = channelsById.get(id);
    const route = agentRoutes.find((entry) => entry.provider === id);
    const accounts = snapshot.surfaceRuntime?.accountsByProvider?.[id] ?? {};
    const connected = agent && route?.accountIds?.some((accountId) => {
      const account = accounts[accountId];
      return account?.accountId === accountId && account.connected && account.configured !== false && !account.disabled && !account.failed &&
        (account.source === "gateway-probe" || account.source === "gateway-status");
    });
    channels.push({
      id, name: id === "openclaw-weixin" ? "WeChat" : channel?.label ?? getSurfaceCatalogEntry(id).label,
      category: id === "a2a" || id === "reef" ? "More" : "Communication",
      kind: "channel", channel, docsUrl: channel?.docsUrl ?? undefined, featured: featuredConnectorIds.includes(id),
      status: connected ? "Route connected" : route || Object.values(accounts).some(({ configured }) => configured) ? "Check access" :
        channel?.origin === "installable" ? "Install needed" : inlineChannelIds.has(id) ? "Setup needed" : "Native setup"
    });
  }

  const denied = isBrowserToolDenied(agent?.toolPolicy?.deny);
  function browserStatus(account: NonNullable<typeof input.browserAccounts>[number]): ConnectorEntry["status"] {
    if (denied) return "Access denied";
    return workspaceId && input.browserDispatchSupported && account.connectionStatus === "connected" &&
      account.verificationSource === "provider_verified" && account.allowedAgentIds.includes(agentId)
      ? "Signed in" : "Check access";
  }
  const apps = Object.values(connectorPresentations).map((app): ConnectorEntry => {
    if (app.id === "chrome") {
      const status = isBrowserToolDenied(agent?.toolPolicy?.deny) ? "Disconnected" :
        input.chromeManagedRunning && agent?.tools?.includes("browser") ? "Running" :
          input.chromeRelayConnected ? "Check access" : "Setup needed";
      return { ...app, featured: true, status };
    }
    const accounts = app.hostname ? input.browserAccounts?.filter((account) =>
      account.workspaceId === workspaceId && account.primaryDomain === app.hostname && account.connectionStatus !== "revoked") : [];
    const signedIn = accounts?.some(account => browserStatus(account) === "Signed in");
    return {
      ...app, featured: featuredConnectorIds.includes(app.id),
      status: signedIn ? "Signed in" : accounts?.length ? browserStatus(accounts[0]) :
        app.kind === "reference" ? "Review setup" : "Setup needed"
    };
  });
  const builtIn: ConnectorEntry = { id: "webchat", name: "WebChat", category: "Communication", kind: "built-in", status: "Built in", featured: false };
  const knownDomains = new Set(Object.values(connectorPresentations).map((app) => app.hostname));
  const websites = new Map<string, ConnectorEntry>();
  for (const account of input.browserAccounts ?? []) {
    if (account.workspaceId !== workspaceId || account.connectionStatus === "revoked" || knownDomains.has(account.primaryDomain)) continue;
    const id = `account:${account.primaryDomain}`;
    if (websites.get(id)?.status === "Signed in") continue;
    websites.set(id, { id, name: account.primaryDomain, category: "Browser", kind: "website",
      hostname: account.primaryDomain, featured: false, status: browserStatus(account) });
  }
  return [...channels, ...apps, ...websites.values(), builtIn].sort((left, right) =>
    Number(hasConnectorConnection(right)) - Number(hasConnectorConnection(left)) ||
    Number(right.featured) - Number(left.featured) ||
    (left.featured && right.featured ? featuredConnectorIds.indexOf(left.id) - featuredConnectorIds.indexOf(right.id) :
      left.name.localeCompare(right.name))
  );
}
