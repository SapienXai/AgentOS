export function resolveExactOpenClawPluginSpec(packageName: string, runtimeVersion: string | null) {
  const normalizedPackageName = packageName.trim();
  const normalizedVersion = runtimeVersion?.trim() ?? "";

  if (!normalizedPackageName || !/^\d{4}\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(normalizedVersion)) {
    return null;
  }

  return `${normalizedPackageName}@${normalizedVersion}`;
}

export function isPluginApiVersionMismatch(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /requires plugin API\s*>?=/i.test(message) || /runtime exposes\s+\d{4}\.\d+\.\d+/i.test(message);
}

export function resolveChannelPluginActivation(input: {
  pluginId: string | null;
  pluginEnabled: boolean;
  installPackage: string | null;
  runtimeVersion: string | null;
}) {
  if (input.pluginEnabled) {
    return { action: "already-enabled" as const, spec: null };
  }

  if (input.pluginId) {
    return { action: "enable" as const, spec: input.pluginId };
  }

  const installSpec = input.installPackage
    ? resolveExactOpenClawPluginSpec(input.installPackage, input.runtimeVersion)
    : null;

  return installSpec
    ? { action: "install" as const, spec: installSpec }
    : { action: "unavailable" as const, spec: null };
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
