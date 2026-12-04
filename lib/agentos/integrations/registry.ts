import type {
  AddModelsProviderId,
  MissionControlSurfaceKind,
  MissionControlSurfaceProvider
} from "@/lib/agentos/contracts";
import {
  OPENCLAW_SURFACE_CATALOG,
  getSurfaceCatalogEntry
} from "@/lib/openclaw/surface-catalog";

export type IntegrationId =
  | "telegram"
  | "whatsapp"
  | "discord"
  | "gmail"
  | "slack"
  | "google-chat"
  | "email"
  | "notion"
  | "google-drive"
  | "github"
  | "linear"
  | "chrome"
  | "webhooks"
  | "cron"
  | "x-twitter"
  | "openrouter"
  | "ollama";

export type IntegrationCategory =
  | "Communication"
  | "Productivity"
  | "Developer Tools"
  | "Browser / Automation"
  | "AI / Model Providers";

export type IntegrationManagedBy = "openclaw" | "agentos" | "external-config" | "unsupported";

export type IntegrationProviderType = "chat" | "inbox" | "trigger" | "model-provider" | "tool" | "external-app";

export type IntegrationActionCapability = {
  supported: boolean;
  reason: string;
};

export type IntegrationDescriptor = {
  id: IntegrationId;
  name: string;
  category: IntegrationCategory;
  description: string;
  managedBy: IntegrationManagedBy;
  providerType: IntegrationProviderType;
  surfaceProvider?: MissionControlSurfaceProvider;
  surfaceKind?: MissionControlSurfaceKind;
  modelProvider?: AddModelsProviderId;
  toolHints?: string[];
  permissions: string[];
  setupRequirements: string[];
  configure: IntegrationActionCapability;
  reconnect: IntegrationActionCapability;
  disable: IntegrationActionCapability;
  docsUrl?: string | null;
};

const modelProviderDocsUrl = "https://docs.openclaw.ai/cli/models";

function openClawSurfaceDescriptor(input: {
  id: IntegrationId;
  provider: MissionControlSurfaceProvider;
  name?: string;
  category: IntegrationCategory;
  description?: string;
  permissions: string[];
}) {
  const catalogEntry = getSurfaceCatalogEntry(input.provider);
  const requiredFields = catalogEntry.provisionFields
    .filter((field) => field.required)
    .map((field) => field.label);

  return {
    id: input.id,
    name: input.name ?? catalogEntry.label,
    category: input.category,
    description: input.description ?? catalogEntry.description,
    managedBy: "openclaw",
    providerType: catalogEntry.kind,
    surfaceProvider: input.provider,
    surfaceKind: catalogEntry.kind,
    permissions: input.permissions,
    setupRequirements: requiredFields.length > 0
      ? requiredFields
      : catalogEntry.provisionFields.map((field) => field.label).slice(0, 4),
    configure: {
      supported: catalogEntry.supportsProvisioning,
      reason: catalogEntry.supportsProvisioning
        ? "Managed by the existing AgentOS workspace integration setup flow."
        : "OpenClaw does not expose provisioning fields for this integration yet."
    },
    reconnect: {
      supported: true,
      reason: "Uses OpenClaw Gateway channels.status when available, with the existing adapter fallback."
    },
    disable: {
      supported: true,
      reason: "Can disconnect the workspace integration binding through the existing workspace channels API."
    },
    docsUrl: null
  } satisfies IntegrationDescriptor;
}

function externalConnector(
  id: IntegrationId,
  name: string,
  category: IntegrationCategory,
  description: string
): IntegrationDescriptor {
  return {
    id, name, category, description,
    managedBy: "external-config",
    providerType: "external-app",
    permissions: ["Explicit account and employee authorization"],
    setupRequirements: ["A supported OpenClaw connection method"],
    configure: { supported: true, reason: "Review connection methods in Connect apps." },
    reconnect: { supported: false, reason: "Verify access using the selected native connection method." },
    disable: { supported: false, reason: "Manage the account or server in Connect apps." }
  };
}

export const integrationRegistry: readonly IntegrationDescriptor[] = [
  openClawSurfaceDescriptor({
    id: "telegram",
    provider: "telegram",
    category: "Communication",
    permissions: ["Chat routing", "Group routing", "Bot token required", "Route discovery"]
  }),
  openClawSurfaceDescriptor({
    id: "whatsapp",
    provider: "whatsapp",
    category: "Communication",
    permissions: ["Chat routing", "QR-linked session", "OpenClaw-owned authentication"]
  }),
  openClawSurfaceDescriptor({
    id: "discord",
    provider: "discord",
    category: "Communication",
    permissions: ["Server routing", "Channel routing", "Bot token required", "Route discovery"]
  }),
  openClawSurfaceDescriptor({
    id: "gmail",
    provider: "gmail",
    category: "Communication",
    permissions: ["Verified browser access or a configured mail connector", "Read and send depend on the connection method"]
  }),
  openClawSurfaceDescriptor({
    id: "slack",
    provider: "slack",
    category: "Productivity",
    permissions: ["Workspace chat", "Channel alerts", "Bot token required"]
  }),
  openClawSurfaceDescriptor({
    id: "google-chat",
    provider: "googlechat",
    name: "Google Chat",
    category: "Communication",
    permissions: ["Space alerts", "Webhook delivery", "Webhook URL required"]
  }),
  openClawSurfaceDescriptor({
    id: "email",
    provider: "email",
    name: "Email",
    category: "Communication",
    permissions: ["Inbox access", "Outbound mail when configured", "OAuth or IMAP/SMTP configuration"]
  }),
  externalConnector("notion", "Notion", "Productivity", "Review a native MCP connection for pages and databases."),
  externalConnector("google-drive", "Google Drive", "Productivity", "Review a Google Workspace skill, MCP or signed-in browser."),
  externalConnector("github", "GitHub", "Developer Tools", "Review the official GitHub MCP server and repository scopes."),
  externalConnector("linear", "Linear", "Developer Tools", "Review a scoped native MCP connection for issues and projects."),
  {
    id: "chrome",
    name: "Chrome",
    category: "Browser / Automation",
    description: "Give browser agents controlled web automation access.",
    managedBy: "openclaw",
    providerType: "tool",
    permissions: ["Operator-controlled tab sharing", "Verified employee browser access"],
    setupRequirements: ["OpenClaw Chrome extension or a supported isolated browser"],
    configure: {
      supported: true,
      reason: "Check Chrome through the OpenClaw connection inspector."
    },
    reconnect: {
      supported: false,
      reason: "Open Chrome setup to check the live extension and profile status."
    },
    disable: {
      supported: false,
      reason: "Disable browser tools from the agent capability editor instead of this integration card."
    },
    docsUrl: "https://docs.openclaw.ai/tools/chrome-extension"
  },
  openClawSurfaceDescriptor({
    id: "webhooks",
    provider: "webhook",
    name: "Webhooks",
    category: "Browser / Automation",
    permissions: ["Inbound triggers", "Shared hook token", "Path configuration"]
  }),
  openClawSurfaceDescriptor({
    id: "cron",
    provider: "cron",
    name: "Cron",
    category: "Browser / Automation",
    permissions: ["Scheduled triggers", "Run log metadata", "Webhook token required"]
  }),
  {
    id: "x-twitter",
    name: "X / Twitter",
    category: "Browser / Automation",
    description: "Monitor social trends and route campaign signals.",
    managedBy: "unsupported",
    providerType: "external-app",
    permissions: ["Unavailable until an X/Twitter connector is exposed."],
    setupRequirements: ["OpenClaw connector support"],
    configure: {
      supported: false,
      reason: "No X/Twitter setup route or OpenClaw connector is exposed in this codebase."
    },
    reconnect: {
      supported: false,
      reason: "No X/Twitter health check method is exposed in this codebase."
    },
    disable: {
      supported: false,
      reason: "No X/Twitter connection record exists to disable."
    },
    docsUrl: null
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    category: "AI / Model Providers",
    description: "Route agents across broad hosted model catalogs.",
    managedBy: "openclaw",
    providerType: "model-provider",
    modelProvider: "openrouter",
    permissions: ["Model catalog discovery", "Configured model routes", "API key stored by OpenClaw"],
    setupRequirements: ["OpenRouter API key", "At least one configured model route"],
    configure: {
      supported: true,
      reason: "Uses the existing Add Models provider setup flow."
    },
    reconnect: {
      supported: true,
      reason: "Uses the existing /api/models/providers status action."
    },
    disable: {
      supported: false,
      reason: "Model provider removal/disable is not exposed by AgentOS or OpenClaw here yet."
    },
    docsUrl: modelProviderDocsUrl
  },
  {
    id: "ollama",
    name: "Ollama",
    category: "AI / Model Providers",
    description: "Use local models for private and low-cost background tasks.",
    managedBy: "openclaw",
    providerType: "model-provider",
    modelProvider: "ollama",
    permissions: ["Local model discovery", "Configured model routes"],
    setupRequirements: ["Ollama installed locally", "At least one pulled local model"],
    configure: {
      supported: true,
      reason: "Uses the existing Add Models provider setup flow."
    },
    reconnect: {
      supported: true,
      reason: "Uses the existing /api/models/providers status action."
    },
    disable: {
      supported: false,
      reason: "Ollama is a local runtime dependency; disabling is not exposed by AgentOS here."
    },
    docsUrl: modelProviderDocsUrl
  }
];

const integrationById = new Map<IntegrationId, IntegrationDescriptor>(
  integrationRegistry.map((integration) => [integration.id, integration])
);

export function getIntegrationDescriptor(id: IntegrationId) {
  return integrationById.get(id) ?? null;
}

export function isIntegrationId(value: unknown): value is IntegrationId {
  return typeof value === "string" && integrationById.has(value as IntegrationId);
}

export function normalizeIntegrationLookupKey(value: string) {
  const normalized = value.trim().toLowerCase().replace(/_/g, "-");

  if (normalized === "webhook") {
    return "webhooks";
  }

  if (normalized === "googlechat") {
    return "google-chat";
  }

  if (normalized === "browser") {
    return "chrome";
  }

  if (normalized === "x" || normalized === "twitter") {
    return "x-twitter";
  }

  return normalized;
}

export function findIntegrationBySurfaceProvider(provider: MissionControlSurfaceProvider) {
  const key = normalizeIntegrationLookupKey(provider);
  return integrationRegistry.find((integration) => integration.id === key || integration.surfaceProvider === provider) ?? null;
}

export function isKnownOpenClawSurfaceProvider(provider: MissionControlSurfaceProvider) {
  return OPENCLAW_SURFACE_CATALOG.some((entry) => entry.provider === provider);
}
