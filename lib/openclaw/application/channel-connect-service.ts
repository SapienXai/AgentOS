import "server-only";

import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { getOpenClawLifecycleService } from "@/lib/openclaw/lifecycle/service";
import {
  isPluginApiVersionMismatch,
  resolveChannelPluginActivation
} from "@/lib/openclaw/application/channel-plugin-compat";
import { resolveOpenClawVersion, runOpenClaw, runOpenClawJson } from "@/lib/openclaw/cli";
import type { OpenClawChannelStatusPayload, OpenClawPluginListPayload, OpenClawWebLoginResult } from "@/lib/openclaw/client/types";
import { normalizeChannelConnectAccounts } from "@/lib/openclaw/domains/channel-connect-status";
import { OPENCLAW_TARGET_VERSION } from "@/lib/openclaw/versions";
import { redactErrorMessage } from "@/lib/security/redaction";
import { getOpenClawGatewayClient } from "@/lib/openclaw/client/gateway-client-factory";
import { readChannelAccounts } from "@/lib/openclaw/domains/channels";
import {
  isVerifiedNativeAuthorizationProof,
  resolveRequiredScopes
} from "@/lib/openclaw/identity/authorization";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";
import { resolveGatewayUrl } from "@/lib/openclaw/client/native-ws-gateway-policy";
import { getOpenClawStateRootPath } from "@/lib/openclaw/state/paths";
import { isLoopbackHost } from "@/lib/security/local-operator";
import type { ConnectorCatalogResponse, NativeChannelListing } from "@/lib/agentos/integrations/connector-catalog";

export const CHANNEL_CONNECT_PROVIDERS = [
  "whatsapp",
  "telegram",
  "discord",
  "slack",
  "googlechat",
  "imessage",
  "signal"
] as const;

/** Static catalog ids are setup/presentation hints; runtime providers may be discovered by OpenClaw. */
export type ChannelConnectProviderId = string;
export type ChannelConnectSetupMode = "qr" | "bot-token" | "app-tokens" | "cloud" | "local-mac" | "external-cli";

export type ChannelConnectProviderView = {
  id: ChannelConnectProviderId;
  label: string;
  description: string;
  setupMode: ChannelConnectSetupMode;
  setupLabel: string;
  pluginInstalled: boolean;
  pluginEnabled: boolean;
  pluginStateSource: "gateway" | "cli-fallback" | "inferred";
  pluginStateError: string | null;
  configured: boolean;
  connected: boolean;
  running: boolean;
  available: boolean;
  availabilityReason: string | null;
  address: string | null;
  accounts: Array<{
    accountId: string;
    name: string;
    configured: boolean;
    enabled: boolean;
    isDefault: boolean | null;
    linked: boolean;
    running: boolean;
    connected: boolean;
    liveStatusAvailable: boolean;
    authenticationRequired: boolean;
    healthState?: string | null;
    credentialState?: "present" | "missing" | "unknown";
    evidence?: "live-and-config" | "live-only" | "config-only" | "unknown";
    lastError: string | null;
  }>;
};

export type ChannelConnectOverview = {
  installedOpenClawVersion: string | null;
  recommendedOpenClawVersion: string;
  supportedBaselineVersion: string;
  gatewayAvailable: boolean;
  statusError: string | null;
  pluginDiscoveryError: string | null;
  providers: ChannelConnectProviderView[];
};

type ProviderDefinition = {
  id: ChannelConnectProviderId;
  label: string;
  description: string;
  setupMode: ChannelConnectSetupMode;
  setupLabel: string;
  installPackage?: string;
  bundledPluginId?: string;
  implemented: boolean;
  availabilityReason?: string;
};

const PROVIDERS: ProviderDefinition[] = [
  {
    id: "whatsapp",
    label: "WhatsApp",
    description: "Link a dedicated WhatsApp account with OpenClaw's secure QR flow.",
    setupMode: "qr",
    setupLabel: "QR code",
    installPackage: "@openclaw/whatsapp",
    implemented: true
  },
  {
    id: "telegram",
    label: "Telegram",
    description: "Connect a Telegram bot created with BotFather.",
    setupMode: "bot-token",
    setupLabel: "Bot token",
    bundledPluginId: "telegram",
    implemented: true
  },
  {
    id: "discord",
    label: "Discord",
    description: "Connect a Discord application bot for servers, channels, and DMs.",
    setupMode: "bot-token",
    setupLabel: "Bot token",
    installPackage: "@openclaw/discord",
    implemented: true
  },
  {
    id: "slack",
    label: "Slack",
    description: "Connect a Slack app using Socket Mode credentials.",
    setupMode: "app-tokens",
    setupLabel: "App tokens",
    installPackage: "@openclaw/slack",
    implemented: true
  },
  {
    id: "googlechat",
    label: "Google Chat",
    description: "Connect a Google Cloud Chat app backed by a service account and public HTTPS webhook.",
    setupMode: "cloud",
    setupLabel: "Cloud setup",
    implemented: false,
    availabilityReason: "Google Cloud service-account upload and public webhook verification are not available in AgentOS yet."
  },
  {
    id: "imessage",
    label: "iMessage",
    description: "Use the signed-in Messages account on a macOS OpenClaw host.",
    setupMode: "local-mac",
    setupLabel: "Local Mac",
    bundledPluginId: "imessage",
    implemented: false,
    availabilityReason: "iMessage requires imsg, Full Disk Access, and macOS Automation permissions on the Gateway host."
  },
  {
    id: "signal",
    label: "Signal",
    description: "Connect a dedicated Signal account through signal-cli.",
    setupMode: "external-cli",
    setupLabel: "External CLI",
    implemented: false,
    availabilityReason: "Signal requires a separately installed and registered signal-cli runtime."
  }
];

export type ChannelConnectRuntimeEvidence = {
  version: string | null;
  status: OpenClawChannelStatusPayload | null;
  statusError: string | null;
  plugins: OpenClawPluginListPayload["plugins"];
  pluginDiscoveryError: string | null;
  configAccounts: Awaited<ReturnType<typeof readChannelAccounts>>;
};

// The Gateway lists runtime accounts and plugins. The host's read-only
// channels list supplies the release's installable channel IDs and docs paths.
let cachedChannelCatalog: {
  key: string;
  expires: number;
  result: Promise<ConnectorCatalogResponse>;
} | undefined;

export async function getNativeConnectorChannelCatalog(): Promise<ConnectorCatalogResponse> {
  const gateway = resolveGatewayUrl();
  const local = URL.canParse(gateway) && isLoopbackHost(new URL(gateway).host);
  const version = local ? await resolveOpenClawVersion() : null;
  const key = JSON.stringify([gateway, local ? getOpenClawStateRootPath() : null, version]);
  if (cachedChannelCatalog?.key === key && cachedChannelCatalog.expires > Date.now()) {
    return cachedChannelCatalog.result;
  }
  const result = readNativeConnectorChannels(version);
  cachedChannelCatalog = { key, expires: Date.now() + 60_000, result };
  void result.then((catalog) => {
    if (!catalog.complete && cachedChannelCatalog?.result === result) cachedChannelCatalog = undefined;
  });
  return result;
}

async function readNativeConnectorChannels(version: string | null): Promise<ConnectorCatalogResponse> {
  const adapter = getOpenClawAdapter();
  const [catalog, plugins] = await Promise.all([
    version ? runOpenClawJson<{ chat?: Record<string, unknown> }>(
      ["channels", "list", "--all", "--json"], { timeoutMs: 8_000 }
    ).catch(() => null) : null,
    adapter.listPlugins({ timeoutMs: 8_000, allowCliFallback: false }).catch(() => null)
  ]);
  const channels = new Map<string, NativeChannelListing>();
  for (const [id, entry] of Object.entries(catalog?.chat ?? {})) {
    if (!isRecord(entry) || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(id) ||
      typeof entry.label !== "string" || !entry.label.trim()) continue;
    const path = typeof entry.docsPath === "string" && /^\/channels\/[a-z0-9/-]+$/.test(entry.docsPath) ? entry.docsPath : null;
    channels.set(id, {
      id, label: entry.label.slice(0, 80), docsUrl: path ? `https://docs.openclaw.ai${path}` : null,
      installed: entry.installed === true, origin: entry.origin === "installable" ? "installable" : "available"
    });
  }
  for (const plugin of plugins?.plugins ?? []) {
    if (plugin.installed === false) continue;
    for (const id of plugin.channelIds ?? []) {
      if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(id)) continue;
      const entry = channels.get(id);
      channels.set(id, {
        id, label: entry?.label ?? plugin.name.slice(0, 80), docsUrl: entry?.docsUrl ?? null,
        installed: true, origin: entry?.origin ?? "runtime",
        packageName: plugin.id, version: plugin.version
      });
    }
  }
  return {
    source: catalog?.chat ? "openclaw-cli+gateway" : "openclaw-gateway",
    catalogVersion: catalog?.chat ? version : null,
    channels: [...channels.values()],
    complete: Boolean(catalog?.chat && Object.keys(catalog.chat).length)
  };
}

export async function getChannelConnectRuntimeEvidence(): Promise<ChannelConnectRuntimeEvidence> {
  const adapter = getOpenClawAdapter();
  const [version, statusResult, pluginsResult, configAccounts] = await Promise.all([
    resolveOpenClawVersion(),
    adapter.getChannelStatus({ probe: false, timeoutMs: 8_000 }, { timeoutMs: 12_000 }).then(
      (value) => ({ value, error: null }),
      (error) => ({ value: null, error: redactErrorMessage(error, "OpenClaw channel status is unavailable.") })
    ),
    adapter.listPlugins({ timeoutMs: 15_000 }).then(
      (value) => ({ value, error: null }),
      (error) => ({ value: null, error: redactErrorMessage(error, "OpenClaw plugin discovery is unavailable.") })
    ),
    readChannelAccounts()
  ]);

  return {
    version,
    status: statusResult.value,
    statusError: statusResult.error,
    plugins: pluginsResult.value?.plugins ?? [],
    pluginDiscoveryError: pluginsResult.error,
    configAccounts
  };
}

// Account configuration survives plugin disablement and removal.
export function channelPluginState(plugin?: {
  installed?: boolean; enabled?: boolean; status?: string; runtimeState?: string;
  capabilityConsentRequired?: boolean;
} | null) {
  const status = plugin?.status?.trim().toLowerCase();
  const runtime = plugin?.runtimeState?.trim().toLowerCase();
  const pluginInstalled = Boolean(plugin && plugin.installed !== false &&
    !["missing", "uninstalled", "not-installed"].includes(status ?? ""));
  const pluginEnabled = pluginInstalled && plugin?.enabled !== false && !plugin?.capabilityConsentRequired &&
    !["disabled", "error", "failed", "blocked", "inactive", "unloaded"].includes(status ?? "") &&
    (runtime ? ["active", "loaded", "ready"].includes(runtime)
      : plugin?.enabled === true || status === "enabled" || status === "loaded");
  return { pluginInstalled, pluginEnabled };
}

export async function getChannelConnectOverview(runtimeEvidence?: ChannelConnectRuntimeEvidence): Promise<ChannelConnectOverview> {
  const runtime = runtimeEvidence ?? await getChannelConnectRuntimeEvidence();
  const { version, status, plugins, statusError, pluginDiscoveryError, configAccounts } = runtime;
  const bundledPluginInspections = new Map<ChannelConnectProviderId, BundledPluginInspection>();
  const bundledProvidersMissingFromGateway = PROVIDERS.filter(
    (definition) => definition.implemented
      && definition.bundledPluginId
      && !plugins.some(
        (candidate) => candidate.id === definition.id || candidate.channelIds?.includes(definition.id)
      )
  );

  await Promise.all(bundledProvidersMissingFromGateway.map(async (definition) => {
    bundledPluginInspections.set(definition.id, await inspectBundledPlugin(definition.bundledPluginId!));
  }));

  return {
    installedOpenClawVersion: version,
    recommendedOpenClawVersion: OPENCLAW_TARGET_VERSION,
    supportedBaselineVersion: OPENCLAW_TARGET_VERSION,
    gatewayAvailable: Boolean(status),
    statusError,
    pluginDiscoveryError,
    providers: PROVIDERS.map((definition) => {
      const plugin = plugins.find(
        (candidate) => candidate.id === definition.id || candidate.channelIds?.includes(definition.id)
      );
      const bundledInspection = bundledPluginInspections.get(definition.id);
      const inspectedPlugin = bundledInspection?.plugin ?? null;
      const accounts = normalizeChannelConnectAccounts(status, definition.id, configAccounts);
      const { pluginInstalled, pluginEnabled } = channelPluginState(plugin ?? inspectedPlugin);

      return {
        id: definition.id,
        label: definition.label,
        description: definition.description,
        setupMode: definition.setupMode,
        setupLabel: definition.setupLabel,
        pluginInstalled,
        pluginEnabled,
        pluginStateSource: plugin ? "gateway" : inspectedPlugin ? "cli-fallback" : "inferred",
        pluginStateError: bundledInspection?.error ?? null,
        configured: accounts.some((account) => account.configured),
        connected: accounts.some((account) => account.connected),
        running: accounts.some((account) => account.running),
        available: definition.implemented,
        availabilityReason: definition.implemented ? null : definition.availabilityReason ?? "This setup is not available yet.",
        address: resolveProviderAddress(status, definition.id),
        accounts
      };
    })
  };
}

export async function installChannelPlugin(
  provider: ChannelConnectProviderId,
  options: OpenClawCommandOptions = {}
) {
  const definition = requireProvider(provider);
  const adapter = getOpenClawAdapter();
  const [runtimeVersion, pluginsPayload] = await Promise.all([
    resolveOpenClawVersion(),
    adapter.listPlugins({ timeoutMs: 15_000 })
  ]);
  const plugin = pluginsPayload.plugins.find(
    (candidate) => candidate.id === provider || candidate.channelIds?.includes(provider)
  );
  const pluginEnabled = Boolean(
    plugin?.enabled || plugin?.status === "loaded" || plugin?.status === "enabled"
  );

  const activation = resolveChannelPluginActivation({
    pluginId: plugin?.id ?? definition.bundledPluginId ?? null,
    pluginEnabled,
    installPackage: definition.installPackage ?? null,
    runtimeVersion
  });

  if (activation.action === "already-enabled") {
    return {
      provider,
      installed: true,
      transport: "cli-fallback" as const,
      action: "already-enabled" as const,
      runtimeVersion,
      command: null,
      restarted: false,
      restartError: null
    };
  }

  let action: "enable" | "install";
  let commandArgs: string[];
  let commandLabel: string;

  if (activation.action === "enable") {
    action = "enable";
    commandArgs = ["plugins", "enable", activation.spec];
    commandLabel = `openclaw plugins enable ${activation.spec}`;
  } else {
    if (activation.action !== "install") {
      throw new Error(
        runtimeVersion
          ? `No installable ${definition.label} plugin is defined for OpenClaw ${runtimeVersion}.`
          : `OpenClaw version could not be detected, so AgentOS will not install an unpinned ${definition.label} plugin.`
      );
    }

    action = "install";
    commandArgs = ["plugins", "install", activation.spec];
    commandLabel = `openclaw plugins install ${activation.spec}`;
  }

  try {
    await assertVerifiedCliMutationFallback("plugins.install", { provider }, options);
    await runOpenClaw(commandArgs, { ...options, timeoutMs: 4 * 60_000 });
  } catch (error) {
    if (isPluginApiVersionMismatch(error)) {
      throw new Error(
        `${definition.label} has no plugin build compatible with OpenClaw ${runtimeVersion ?? "this runtime"}. Update OpenClaw, then retry.`
      );
    }
    throw error;
  }

  let restarted = false;
  let restartError: string | null = null;

  try {
    await getOpenClawLifecycleService().restart();
    restarted = true;
  } catch (error) {
    restartError = redactErrorMessage(error, "The plugin was installed, but the Gateway could not be restarted.");
  }

  return {
    provider,
    installed: true,
    transport: "cli-fallback" as const,
    action,
    runtimeVersion,
    command: commandLabel,
    restarted,
    restartError
  };
}

export async function startChannelWebLogin(
  input: { provider: ChannelConnectProviderId; accountId?: string; force?: boolean },
  options: OpenClawCommandOptions = {}
) {
  if (input.provider !== "whatsapp") {
    throw new Error(`${requireProvider(input.provider).label} does not support the OpenClaw web QR login flow.`);
  }

  const adapter = getOpenClawAdapter();
  if (!adapter.callNativeGateway) {
    throw new Error("This OpenClaw adapter does not support native web login.");
  }
  const result = await adapter.callNativeGateway<OpenClawWebLoginResult>("web.login.start",
    { channel: input.provider, accountId: normalizeAccountId(input.accountId), force: input.force ?? false, timeoutMs: 35_000 },
    { ...options, timeoutMs: 45_000 }, "mutation");
  return projectWebLoginResult(result);
}

export async function waitForChannelWebLogin(input: {
  provider: ChannelConnectProviderId;
  accountId?: string;
  sessionKey?: string;
  currentQrDataUrl?: string;
}, options: OpenClawCommandOptions = {}) {
  if (input.provider !== "whatsapp") {
    throw new Error(`${requireProvider(input.provider).label} does not support the OpenClaw web QR login flow.`);
  }

  const adapter = getOpenClawAdapter();
  if (!adapter.callNativeGateway) {
    throw new Error("This OpenClaw adapter does not support native web login wait.");
  }
  const result = await adapter.callNativeGateway<OpenClawWebLoginResult>("web.login.wait", {
      channel: input.provider,
      accountId: normalizeAccountId(input.accountId),
      sessionKey: input.sessionKey,
      currentQrDataUrl: input.currentQrDataUrl,
      timeoutMs: 30_000
    },
    { ...options, timeoutMs: 40_000 }, "mutation");
  return projectWebLoginResult(result);
}

function projectWebLoginResult(payload: OpenClawWebLoginResult) {
  return {
    connected: payload.connected === true,
    qrDataUrl: typeof payload.qrDataUrl === "string" && payload.qrDataUrl.length <= 16_384 &&
      /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(payload.qrDataUrl) ? payload.qrDataUrl : undefined,
    sessionKey: typeof payload.sessionKey === "string" && payload.sessionKey.length <= 256 ? payload.sessionKey : undefined,
    message: typeof payload.message === "string" ? payload.message : undefined
  };
}

export async function logoutConnectedChannel(
  input: { provider: ChannelConnectProviderId; accountId?: string },
  options: OpenClawCommandOptions = {}
) {
  requireProvider(input.provider);
  const adapter = getOpenClawAdapter();
  if (!adapter.logoutChannel) {
    throw new Error("This OpenClaw adapter does not support channel logout.");
  }
  return adapter.logoutChannel(
    { channel: input.provider, accountId: normalizeAccountId(input.accountId) },
    { ...options, timeoutMs: 30_000 }
  );
}

export async function startChannelAccount(
  input: { provider: ChannelConnectProviderId; accountId?: string },
  options: OpenClawCommandOptions = {}
) {
  requireProvider(input.provider);
  const adapter = getOpenClawAdapter();
  if (!adapter.startChannel) {
    throw new Error("This OpenClaw adapter does not support native channel start.");
  }
  return adapter.startChannel(
    { channel: input.provider, accountId: normalizeAccountId(input.accountId) },
    { ...options, timeoutMs: 30_000 }
  );
}

export async function stopChannelAccount(
  input: { provider: ChannelConnectProviderId; accountId?: string },
  options: OpenClawCommandOptions = {}
) {
  requireProvider(input.provider);
  const adapter = getOpenClawAdapter();
  if (!adapter.stopChannel) {
    throw new Error("This OpenClaw adapter does not support native channel stop.");
  }
  return adapter.stopChannel(
    { channel: input.provider, accountId: normalizeAccountId(input.accountId) },
    { ...options, timeoutMs: 30_000 }
  );
}

export async function restartChannelAccount(
  input: { provider: ChannelConnectProviderId; accountId?: string },
  options: OpenClawCommandOptions = {}
) {
  const stop = await stopChannelAccount(input, options);
  const start = await startChannelAccount(input, options);
  return { stop, start };
}

export async function runChannelAccountAction(
  input: { action: "start" | "stop" | "restart" | "logout"; provider: string; accountId?: string },
  options: OpenClawCommandOptions = {}
) {
  const provider = input.provider.trim();
  if (!provider) throw new Error("An OpenClaw channel provider is required.");
  const adapter = getOpenClawAdapter();
  const accountId = normalizeAccountId(input.accountId);

  if (input.action === "logout") {
    if (!adapter.logoutChannel) throw new Error("OpenClaw does not expose native channel logout for this runtime.");
    return adapter.logoutChannel({ channel: provider, accountId }, { ...options, timeoutMs: 30_000 });
  }

  if (input.action === "start") {
    if (!adapter.startChannel) throw new Error("OpenClaw does not expose native channel start for this runtime.");
    return adapter.startChannel({ channel: provider, accountId }, { ...options, timeoutMs: 30_000 });
  }

  if (input.action === "stop") {
    if (!adapter.stopChannel) throw new Error("OpenClaw does not expose native channel stop for this runtime.");
    return adapter.stopChannel({ channel: provider, accountId }, { ...options, timeoutMs: 30_000 });
  }

  if (!adapter.stopChannel || !adapter.startChannel) {
    throw new Error("OpenClaw does not expose native channel restart for this runtime.");
  }
  const stop = await adapter.stopChannel({ channel: provider, accountId }, { ...options, timeoutMs: 30_000 });
  const start = await adapter.startChannel({ channel: provider, accountId }, { ...options, timeoutMs: 30_000 });
  return { stop, start };
}

export async function approveChannelPairing(input: {
  provider: ChannelConnectProviderId;
  code: string;
  accountId?: string;
}, options: OpenClawCommandOptions = {}) {
  const definition = requireProvider(input.provider);
  const code = input.code.trim();

  if (input.provider !== "whatsapp") {
    throw new Error(`${definition.label} pairing approval is not available in this flow.`);
  }
  if (!/^[A-Za-z0-9-]{4,32}$/.test(code)) {
    throw new Error("Enter the pairing code sent by OpenClaw in WhatsApp.");
  }

  const args = ["pairing", "approve", "whatsapp", code];
  const accountId = normalizeAccountId(input.accountId);
  if (accountId) {
    args.push("--account", accountId);
  }
  args.push("--notify");

  await assertVerifiedCliMutationFallback("channels.pairing.approve", {
    provider: input.provider,
    accountId,
    code
  }, options);
  await runOpenClaw(args, { ...options, timeoutMs: 30_000 });

  return {
    provider: input.provider,
    accountId: accountId ?? "default",
    approved: true,
    transport: "cli-fallback" as const
  };
}

function requireProvider(provider: ChannelConnectProviderId) {
  const definition = PROVIDERS.find((candidate) => candidate.id === provider);
  if (!definition) {
    throw new Error("Unsupported OpenClaw channel provider.");
  }
  return definition;
}

async function assertVerifiedCliMutationFallback(
  method: string,
  params: Record<string, unknown>,
  options: OpenClawCommandOptions
) {
  const identity = await getOpenClawGatewayClient().getOperatorIdentity?.();
  if (identity && isVerifiedNativeAuthorizationProof(options.authorizationProof, identity, method, params)) {
    return;
  }

  const requiredScopes = resolveRequiredScopes(method, params);
  throw new Error(
    `CLI fallback for OpenClaw mutation ${method} requires a current native Gateway authorization proof for ${requiredScopes.join(", ")}.`
  );
}

function normalizeAccountId(value?: string) {
  const normalized = value?.trim();
  return normalized || undefined;
}

function resolveProviderAddress(status: OpenClawChannelStatusPayload | null, provider: ChannelConnectProviderId) {
  if (provider !== "whatsapp") return null;

  const channel = status?.channels?.[provider];
  if (!isRecord(channel) || !isRecord(channel.self)) return null;

  const e164 = channel.self.e164;
  return typeof e164 === "string" && e164.trim() ? e164.trim() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type BundledPluginInspection = {
  plugin: {
    enabled?: boolean;
    status?: string;
  } | null;
  error: string | null;
};

async function inspectBundledPlugin(pluginId: string): Promise<BundledPluginInspection> {
  try {
    const payload = await runOpenClawJson<{
      plugin?: {
        enabled?: boolean;
        status?: string;
      };
    }>(["plugins", "inspect", pluginId, "--json"], { timeoutMs: 15_000 });

    return {
      plugin: payload.plugin ?? null,
      error: null
    };
  } catch (error) {
    return {
      plugin: null,
      error: redactErrorMessage(error, `OpenClaw could not inspect the bundled ${pluginId} plugin.`)
    };
  }
}
