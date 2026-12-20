import "server-only";

import { redactSecretText } from "@/lib/security/redaction";

import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { captureCatalogConnection } from "@/lib/openclaw/application/model-catalog-cache-service";
import { listOpenClawModels } from "@/lib/openclaw/application/catalog-service";
import { addOpenClawModelsToConfig } from "@/lib/openclaw/application/model-provider-state-service";
import type {
  OpenClawModelAuthLogoutPayload,
  OpenClawModelAuthStatusPayload
} from "@/lib/openclaw/client/types";
import { formatModelProviderLabel, isAddModelsProviderId, isBuiltInAddModelsProviderId, modelProviderPresentationRegistry } from "@/lib/openclaw/model-provider-registry";
import { normalizeOpenAiModelId } from "@/lib/openclaw/domains/model-provider-connection";
import type {
  ModelManagementAuthProfile,
  ModelManagementModel,
  ModelManagementProvider,
  ModelManagementReadOptions,
  ModelManagementSnapshot
} from "@/lib/openclaw/domains/model-management";
import {
  buildModelSelectionProjection,
  collectConfiguredProviderModelIds,
  collectLocalProviderIds,
  providerEvidence,
  resolveModelAvailability
} from "@/lib/openclaw/domains/model-management";

type JsonRecord = Record<string, unknown>;

export type {
  ModelManagementAuthProfile,
  ModelManagementModel,
  ModelManagementProvider,
  ModelManagementReadOptions,
  ModelManagementSnapshot
} from "@/lib/openclaw/domains/model-management";

type SetupMetadata = {
  manualProviders: Array<{
    id: string;
    brandId?: string;
    groupLabel?: string;
    label: string;
    hint?: string;
    icon?: string;
    website?: string;
  }>;
  authOptions: Array<{
    id: string;
    brandId?: string;
    label: string;
    hint?: string;
    groupLabel?: string;
    icon?: string;
    website?: string;
    featured?: boolean;
    kind: "oauth" | "device-code";
  }>;
  prepareOptions: Array<{
    id: string;
    brandId?: string;
    label: string;
    hint?: string;
    actionLabel?: string;
    icon?: string;
    website?: string;
  }>;
};

export async function readModelManagementState(
  options: ModelManagementReadOptions = {}
): Promise<ModelManagementSnapshot> {
  const checkedAt = new Date().toISOString();
  const view = options.view ?? "default";
  const adapter = getOpenClawAdapter();
  const connection = captureCatalogConnection();
  const [catalogResult, authResult, configResult, agentsResult, setupResult, sessionsResult] = await Promise.all([
    listOpenClawModels(
      {
        view,
        refresh: options.refresh,
        includeProviderCapabilities: true,
        ...(options.agentId ? { agentId: options.agentId } : {})
      },
      { timeoutMs: view === "all" ? 20_000 : 8_000 }
    ).then((value) => ({ ok: true as const, value })).catch((error) => ({ ok: false as const, error })),
    adapter.call<OpenClawModelAuthStatusPayload>(
      "models.authStatus",
      { refresh: options.refresh === true, ...(options.agentId ? { agentId: options.agentId } : {}) },
      { timeoutMs: 8_000 }
    ).then((value) => ({ ok: true as const, value })).catch((error) => ({ ok: false as const, error })),
    readDefaultsConfig(adapter),
    adapter.listAgents({ timeoutMs: 8_000 }).then((value) => ({ ok: true as const, value })).catch((error) => ({ ok: false as const, error })),
    options.includeSetup
      ? readSetupMetadata(adapter, options.agentId)
      : Promise.resolve({ ok: true as const, value: null }),
    options.sessionKey
      ? adapter.listSessions({
          limit: 20,
          ...(options.agentId ? { agentId: options.agentId } : {}),
          search: options.sessionKey
        }, { timeoutMs: 8_000 }).then((value) => ({ ok: true as const, value })).catch((error) => ({ ok: false as const, error }))
      : Promise.resolve({ ok: true as const, value: null })
  ]);

  if (!catalogResult.ok) {
    throw new Error("OpenClaw model catalog is temporarily unavailable.");
  }

  const defaults = configResult.value;
  const auth = authResult.ok ? authResult.value : null;
  const setup = setupResult.ok ? setupResult.value : null;
  const defaultModel = normalizeOptionalModelRef(defaults.model?.primary);
  const fallbackModels = normalizeModelRefs(defaults.model?.fallbacks);
  const fallbackById = new Map(fallbackModels.map((id, index) => [id.toLowerCase(), index + 1]));
  const configuredModelIds = new Set([
    ...Object.keys(defaults.models),
    ...(defaultModel ? [defaultModel] : []),
    ...fallbackModels,
    ...collectConfiguredProviderModelIds(defaults.providers)
  ].map((id) => normalizeOpenAiModelId(id).toLowerCase()));
  // Worker references require the same scoped lookup, but don't imply
  // that a model has been added to the shared workspace catalog.
  const workerModel = agentsResult.ok && options.agentId
    ? agentsResult.value.agents.find(agent => agent.id === options.agentId)?.model
    : undefined;
  const lookupIds = new Set(configuredModelIds);
  for (const id of normalizeModelRefs([workerModel?.primary, ...(workerModel?.fallbacks ?? [])])) {
    lookupIds.add(id.toLowerCase());
  }
  const localProviderIds = new Set(collectLocalProviderIds(defaults.providers));
  let supplementFailed = false;
  const outcomes = [...(catalogResult.value.providerOutcomes ?? [])];
  let catalogModels = catalogResult.value.models;

  // OpenClaw's default view is intentionally narrow and may omit a model that
  // is registered under an explicit provider. Supplement only those configured
  // identities from the native all-model view so Change Model stays curated.
  if (view === "default") {
    const catalogModelIds = new Set(catalogModels.map((model) => normalizeOpenAiModelId(model.key).toLowerCase()));
    const needsConfiguredSupplement = [...lookupIds].some((id) => !catalogModelIds.has(id));

    if (needsConfiguredSupplement) {
      const expandedCatalogResult = await listOpenClawModels(
        {
          view: "all",
          refresh: options.refresh,
          includeProviderCapabilities: true,
          ...(options.agentId ? { agentId: options.agentId } : {})
        },
        { timeoutMs: 20_000 }
      ).then((value) => ({ ok: true as const, value })).catch(() => ({ ok: false as const }));

      if (expandedCatalogResult.ok) {
        const configuredCatalogModels = new Map(
          catalogModels.map((model) => [normalizeOpenAiModelId(model.key).toLowerCase(), model] as const)
        );

        for (const model of expandedCatalogResult.value.models) {
          const id = normalizeOpenAiModelId(model.key).toLowerCase();
          if (lookupIds.has(id) && !configuredCatalogModels.has(id)) {
            configuredCatalogModels.set(id, model);
          }
        }

        catalogModels = [...configuredCatalogModels.values()];
        const existing = new Set([
          ...outcomes.map(o => o.provider),
          ...catalogResult.value.models.map(model => model.provider ?? model.key.split("/")[0])
        ]);
        outcomes.push(...(expandedCatalogResult.value.providerOutcomes ?? []).filter(o => !existing.has(o.provider)));
      } else {
        supplementFailed = true;
      }
    }
  }
  connection.assertCurrent();
  const linkedAgents = new Map<string, number>();

  if (agentsResult.ok) {
    for (const agent of agentsResult.value.agents ?? []) {
      const modelIds = [agent.model?.primary, ...(agent.model?.fallbacks ?? [])]
        .map(normalizeOptionalModelRef)
        .filter((id): id is string => Boolean(id));
      for (const modelId of modelIds) {
        const key = modelId.toLowerCase();
        linkedAgents.set(key, (linkedAgents.get(key) ?? 0) + 1);
      }
    }
  }

  const evidence = providerEvidence(outcomes);
  const models: ModelManagementModel[] = catalogModels.map((model) => {
    const id = normalizeOpenAiModelId(model.key);
    const key = id.toLowerCase();
    const fallbackPosition = fallbackById.get(key);
    const configured = configuredModelIds.has(key);
    const tags = Array.from(new Set([
      ...model.tags,
      ...(configured ? ["configured"] : [])
    ]));
    const isDefault = Boolean(defaultModel && defaultModel.toLowerCase() === key) || tags.includes("default");
    const provider = model.provider ?? id.split("/", 1)[0] ?? "unknown";
    const locallyConfigured = configured && localProviderIds.has(provider);
    const blocked = evidence(provider).blocked;
    const unavailableReason = model.unavailableReason ?? (blocked === "auth-rejected" ? "auth-failed" : undefined);
    const availability = resolveModelAvailability({
      ...model, available: blocked ? false : model.available, unavailableReason
    });
    const available = availability === "unknown" ? null : availability === "ready";
    const unavailable = availability === "unavailable";
    return {
      id,
      name: model.name || id,
      provider,
      providerName: formatModelProviderLabel(provider),
      input: model.input,
      contextWindow: model.contextWindow,
      ...(model.contextWindows ? { contextWindows: model.contextWindows } : {}),
      local: model.local === true || locallyConfigured,
      available,
      availability,
      ...(model.missing ? { missing: true } : {}),
      ...(unavailableReason && !(unavailable && unavailableReason === "cooldown") ? { unavailableReason } : {}),
      ...(availability === "cooldown" && isValidDeadline(model.unavailableUntil) ? { unavailableUntil: model.unavailableUntil } : {}),
      ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
      ...(model.supportsTools !== undefined ? { supportsTools: model.supportsTools } : {}),
      tags,
      ...(model.alias ? { alias: model.alias } : {}),
      role: unavailable ? "unavailable" : availability === "unknown" ? "unknown" : isDefault ? "default" : fallbackPosition ? "fallback" : "available",
      ...(fallbackPosition ? { fallbackPosition } : {}),
      linkedAgents: linkedAgents.get(key) ?? 0,
      advanced: {
        rawId: id,
        providerId: provider,
        ...(model.agentRuntime?.id ? { runtimeRoute: model.agentRuntime.id } : {}),
        deprecated: model.deprecated === true,
        disabled: model.disabled === true
      }
    } satisfies ModelManagementModel;
  });

  const returnedIds = new Set(models.map(model => model.id.toLowerCase()));
  for (const id of lookupIds) {
    if (returnedIds.has(id)) {
      continue;
    }
    const rawId = id;
    const fallbackPosition = fallbackById.get(id);
    const isDefault = Boolean(defaultModel && defaultModel.toLowerCase() === id);
    const provider = rawId.split("/", 1)[0] ?? "unknown";
    models.push({
      id: rawId,
      name: rawId.split("/").at(-1) ?? rawId,
      provider,
      providerName: formatModelProviderLabel(provider),
      input: "text",
      contextWindow: null,
      local: false,
      available: null,
      availability: supplementFailed ? "unknown" : "unavailable",
      missing: !supplementFailed,
      tags: [...(configuredModelIds.has(id) ? ["configured"] : []), ...(supplementFailed ? [] : ["missing"])],
      role: isDefault ? "default" : fallbackPosition ? "fallback" : supplementFailed ? "unknown" : "unavailable",
      ...(fallbackPosition ? { fallbackPosition } : {}),
      linkedAgents: linkedAgents.get(id) ?? 0,
      advanced: {
        rawId,
        providerId: provider,
        deprecated: false,
        disabled: false
      }
    });
  }

  const providers = buildProviders({
    models,
    auth,
    setup,
    outcomes,
    providerConfigs: defaults.providers
  });

  return {
    source: "openclaw",
    view,
    checkedAt,
    defaultModel,
    fallbackModels,
    modelPolicy: { allow: defaults.modelPolicy.allow },
    models,
    providers,
    ...(agentsResult.ok ? { defaultAgent: {
      id: agentsResult.value.selectionRequired ? null : agentsResult.value.defaultId ?? null,
      options: agentsResult.value.agents.filter((agent) => agent.kind !== "system").map((agent) => ({
        id: agent.id,
        name: agent.name || agent.id
      }))
    } } : {}),
    selection: buildModelSelectionProjection({
      agentId: options.agentId,
      sessionKey: options.sessionKey,
      defaults,
      agents: agentsResult.ok ? agentsResult.value.agents : [],
      sessions: sessionsResult.ok ? sessionsResult.value?.sessions ?? [] : [],
      defaultsReadOk: configResult.defaultsOk,
      sessionReadOk: sessionsResult.ok,
      models
    }),
    diagnostics: {
      authStatusAvailable: authResult.ok,
      setupMetadataAvailable: Boolean(setup),
      catalogWarning: supplementFailed ? "OpenClaw could not verify all configured models." : null,
      configWarning: !configResult.defaultsOk ? "OpenClaw defaults could not be read."
        : !configResult.providersOk ? "OpenClaw provider settings could not be read."
        : !agentsResult.ok ? "OpenClaw worker assignments could not be read." : null
    }
  };
}

export async function addModelManagementCatalogEntries(provider: string, modelIds: string[], agentId?: string) {
  if (!isAddModelsProviderId(provider)) throw new Error("OpenClaw does not support this provider.");
  const catalog = await listOpenClawModels({ view: "all", provider, ...(agentId ? { agentId } : {}) }, { timeoutMs: 20_000 });
  const evidence = providerEvidence(catalog.providerOutcomes);
  const selectable = new Set(catalog.models.filter((model) =>
    !evidence(provider).blocked && resolveModelAvailability(model) === "ready"
  ).map((model) => normalizeOpenAiModelId(model.key)));
  const ids = [...new Set(modelIds.map(normalizeOpenAiModelId))];
  if (ids.some((id) => !id.startsWith(`${provider}/`) || !selectable.has(id))) {
    throw new Error("OpenClaw could not verify one of the selected models. Refresh the catalog and try again.");
  }
  await addOpenClawModelsToConfig(provider, ids);
}

export async function setModelManagementDefault(modelId: string) {
  const primary = requiredModelRef(modelId);
  const adapter = getOpenClawAdapter();
  const current = await adapter.getConfig<JsonRecord>("agents.defaults", { timeoutMs: 8_000 });
  const defaults = normalizeDefaults(current);
  const fallbacks = defaults.model.fallbacks.filter((fallback) => fallback.toLowerCase() !== primary.toLowerCase());
  await updateDefaultsModel(
    current, { primary, fallbacks },
    ["agents.defaults.model.primary", "agents.defaults.model.fallbacks"]
  );
}

export async function setModelManagementFallbacks(modelIds: string[]) {
  const adapter = getOpenClawAdapter();
  const current = await adapter.getConfig<JsonRecord>("agents.defaults", { timeoutMs: 8_000 });
  const defaults = normalizeDefaults(current);
  const primary = defaults.model.primary?.toLowerCase();
  const fallbacks = normalizeModelRefs(modelIds).filter((modelId) => modelId.toLowerCase() !== primary);
  await updateDefaultsModel(current, { fallbacks }, ["agents.defaults.model.fallbacks"]);
}

export async function setModelManagementPolicy(allow: string[] | null) {
  const adapter = getOpenClawAdapter();
  const current = await adapter.getConfig<JsonRecord>("agents.defaults", { timeoutMs: 8_000 });
  const next = isRecord(current) ? structuredClone(current) : {};
  const currentPolicy = isRecord(next.modelPolicy) ? next.modelPolicy : {};
  if (allow?.length) {
    next.modelPolicy = { ...currentPolicy, allow: normalizeModelRefs(allow) };
  } else {
    delete currentPolicy.allow;
    if (Object.keys(currentPolicy).length > 0) {
      next.modelPolicy = currentPolicy;
    } else {
      delete next.modelPolicy;
    }
  }
  await adapter.setConfig("agents.defaults", next, { timeoutMs: 8_000, replacePaths: ["agents.defaults.modelPolicy.allow"] });
}

export async function logoutModelProvider(provider: string, profileIds?: string[], agentId?: string) {
  const payload = await getOpenClawAdapter().call<OpenClawModelAuthLogoutPayload>(
    "models.authLogout",
    {
      provider: requiredText(provider, "Provider is required."),
      ...(agentId?.trim() ? { agentId: agentId.trim() } : {}),
      ...(profileIds?.length ? { profileIds: profileIds.map((id) => requiredText(id, "Auth profile is required.")) } : {})
    },
    { timeoutMs: 15_000 }
  );
  return {
    provider: payload.provider ?? provider,
    removedProfiles: Array.isArray(payload.removedProfiles) ? payload.removedProfiles : [],
    abortedRunIds: Array.isArray(payload.abortedRunIds) ? payload.abortedRunIds : []
  };
}

async function updateDefaultsModel(
  current: JsonRecord | null,
  patch: { primary?: string; fallbacks: string[] },
  replacePaths: string[]
) {
  const adapter = getOpenClawAdapter();
  const next = isRecord(current) ? structuredClone(current) : {};
  const currentModel = readModelConfig(next.model);
  next.model = {
    ...currentModel,
    ...patch
  };
  await adapter.setConfig("agents.defaults", next, { timeoutMs: 8_000, ...(replacePaths.length ? { replacePaths } : {}) });
}

async function readDefaultsConfig(adapter: ReturnType<typeof getOpenClawAdapter>) {
  const [defaults, providers] = await Promise.allSettled([
    adapter.getConfig<JsonRecord>("agents.defaults", { timeoutMs: 8_000 }),
    adapter.getConfig<JsonRecord>("models.providers", { timeoutMs: 8_000 })
  ]);
  return {
    defaultsOk: defaults.status === "fulfilled",
    providersOk: providers.status === "fulfilled",
    value: {
      ...normalizeDefaults(defaults.status === "fulfilled" ? defaults.value : null),
      providers: providers.status === "fulfilled" ? providers.value : null
    }
  };
}

async function readSetupMetadata(adapter: ReturnType<typeof getOpenClawAdapter>, agentId?: string) {
  try {
    const payload = await adapter.call<JsonRecord>("openclaw.setup.detect", agentId ? { agentId } : {}, { timeoutMs: 12_000 });
    return { ok: true as const, value: normalizeSetupMetadata(payload) };
  } catch (error) {
    return { ok: false as const, error, value: null };
  }
}

function buildProviders(input: {
  models: ModelManagementModel[];
  auth: OpenClawModelAuthStatusPayload | null;
  setup: SetupMetadata | null;
  outcomes: Array<{ provider: string; profileId?: string; status: string }>;
  providerConfigs: JsonRecord | null;
}): ModelManagementProvider[] {
  const providerIds = new Set<string>();
  for (const model of input.models) providerIds.add(model.provider);
  for (const outcome of input.auth?.providers ?? []) if (outcome.provider) providerIds.add(outcome.provider);
  for (const capability of input.auth?.providerCapabilities ?? []) if (capability.provider) providerIds.add(capability.provider);
  for (const provider of readConfiguredProviderIds(input.providerConfigs)) providerIds.add(provider);
  for (const outcome of input.outcomes) if (outcome.provider) providerIds.add(outcome.provider);
  for (const choice of input.setup?.manualProviders ?? []) if (choice.brandId || choice.id) providerIds.add(choice.brandId ?? choice.id.split("-", 1)[0] ?? choice.id);
  for (const option of input.setup?.authOptions ?? []) if (option.brandId) providerIds.add(option.brandId);
  for (const option of input.setup?.prepareOptions ?? []) providerIds.add(option.brandId ?? option.id);

  const authByProvider = new Map((input.auth?.providers ?? []).map((entry) => [entry.provider ?? "", entry]));
  const capabilityByProvider = new Map((input.auth?.providerCapabilities ?? []).map((entry) => [entry.provider ?? "", entry]));
  const evidence = providerEvidence(input.outcomes);

  const providers = [...providerIds].filter(Boolean).map((id) => {
    const models = input.models.filter((model) => model.provider === id);
    const auth = authByProvider.get(id);
    const { profiles: verdicts, worst } = evidence(id);
    const profiles = (auth?.profiles ?? []).flatMap((profile) => profile.profileId ? [{
      id: profile.profileId,
      type: profile.type ?? "other",
      status: verdicts?.get(profile.profileId) === "ready" ? profile.status ?? "ok"
        : verdicts?.get(profile.profileId) ?? profile.status ?? "unknown",
      ...(profile.reasonCode ? { reasonCode: profile.reasonCode } : {}),
      ...(profile.expiry?.at ? { expiryAt: profile.expiry.at } : {}),
      logoutSupported: profile.logoutSupported === true
    }] : []);
    const setupMethods = resolveSetupMethods(id, input.setup);
    const prepareOptions = resolvePrepareOptions(id, input.setup);
    const config = input.providerConfigs?.[id];
    const customConnection = !isBuiltInAddModelsProviderId(id) && isRecord(config) && !setupMethods.length && !prepareOptions.length
      ? { baseUrl: safeProviderEndpoint(config.baseUrl ?? config.baseURL), api: typeof config.api === "string" ? config.api : null }
      : undefined;
    const status = resolveProviderStatus(auth?.status, worst, models, profiles);
    const usageWindows = projectUsageWindows(auth?.usage?.windows);
    const cooling = models.filter(model => model.availability === "cooldown");
    const deadlines = cooling.map(model => model.unavailableUntil).filter(isValidDeadline);
    return {
      id,
      name: modelProviderPresentationRegistry[id]?.displayName || auth?.displayName || formatModelProviderLabel(id),
      status,
      authMethods: setupMethods,
      prepareOptions,
      profiles,
      ...(usageWindows.length ? { usageWindows } : {}),
      ...(cooling.length ? { cooldownCount: cooling.length } : {}),
      ...(deadlines.length ? { nextCooldownAt: Math.min(...deadlines) } : {}),
      modelCount: models.length,
      availableModelCount: models.filter((model) => model.available === true).length,
      local: models.length > 0 && models.every((model) => model.advanced.providerId === "ollama" || model.tags.includes("local")),
      source: "openclaw" as const,
      setupAvailable: setupMethods.length > 0 || prepareOptions.length > 0 || capabilityByProvider.has(id),
      canLogout: profiles.some((profile) => profile.logoutSupported),
      ...(customConnection ? { customConnection } : {}),
      ...(worst ? { nativeOutcome: worst } : {}),
      presentation: {
        ...(modelProviderPresentationRegistry[id]?.accent ? { accent: modelProviderPresentationRegistry[id].accent } : {})
      }
    };
  });

  return providers.sort((left, right) => left.name.localeCompare(right.name));
}

function isValidDeadline(value: unknown): value is number {
  return typeof value === "number" && value > 0 && Number.isFinite(new Date(value).getTime());
}

function projectUsageWindows(value: unknown): NonNullable<ModelManagementProvider["usageWindows"]> {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 16).flatMap((window) => {
    if (!isRecord(window)) return [];
    const { label, usedPercent, resetAt } = window;
    if (typeof label !== "string" || !label.trim() || typeof usedPercent !== "number" ||
        !Number.isFinite(usedPercent) || usedPercent < 0) return [];
    return [{
      label: redactSecretText(label.trim()).slice(0, 80),
      usedPercent,
      ...(isValidDeadline(resetAt) ? { resetAt } : {})
    }];
  });
}

function safeProviderEndpoint(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch {
    // OpenClaw can configure the endpoint through an environment reference.
  }
  return null;
}

function resolveSetupMethods(providerId: string, setup: SetupMetadata | null) {
  if (!setup) return [];
  const methods = new Map<string, { id: string; label: string; kind: "api-key" | "oauth" | "device-code" | "other"; hint?: string; brandId?: string; groupLabel?: string; icon?: string; website?: string; featured?: boolean }>();
  for (const choice of setup.manualProviders) {
    const choiceProvider = choice.brandId ?? choice.id.split("-", 1)[0] ?? choice.id;
    if (choiceProvider !== providerId && !choice.id.startsWith(`${providerId}-`)) continue;
    methods.set(choice.id, { id: choice.id, label: choice.label, ...(choice.brandId ? { brandId: choice.brandId } : {}), ...(choice.groupLabel ? { groupLabel: choice.groupLabel } : {}), ...(choice.hint ? { hint: choice.hint } : {}), ...(choice.icon ? { icon: choice.icon } : {}), ...(choice.website ? { website: choice.website } : {}), kind: "api-key" });
  }
  for (const option of setup.authOptions) {
    if (option.brandId !== providerId && !option.id.startsWith(`${providerId}-`)) continue;
    methods.set(option.id, { id: option.id, label: option.label, ...(option.brandId ? { brandId: option.brandId } : {}), ...(option.groupLabel ? { groupLabel: option.groupLabel } : {}), ...(option.hint ? { hint: option.hint } : {}), ...(option.icon ? { icon: option.icon } : {}), ...(option.website ? { website: option.website } : {}), ...(option.featured !== undefined ? { featured: option.featured } : {}), kind: option.kind });
  }
  return [...methods.values()];
}

function resolvePrepareOptions(providerId: string, setup: SetupMetadata | null) {
  if (!setup) return [];
  return setup.prepareOptions.filter((option) => {
    const optionProvider = option.brandId ?? option.id;
    return optionProvider === providerId || option.id.startsWith(`${providerId}-`);
  });
}

function resolveProviderStatus(
  authStatus: string | undefined,
  outcome: string | undefined,
  models: ModelManagementModel[],
  profiles: ModelManagementAuthProfile[]
): ModelManagementProvider["status"] {
  const auth = authStatus?.toLowerCase();
  if (outcome === "auth-rejected" || profiles.some(p => ["expired", "auth-rejected", "unavailable"].includes(p.status) || p.reasonCode === "refresh_failed")
    || auth === "expired" || auth === "missing" || auth === "expiring") return "needs-attention";
  if (outcome === "unavailable") return "unavailable";
  if (models.some(model => model.availability === "ready")) return "connected";
  if (models.some(model => ["needs-auth", "auth-failed"].includes(model.availability))) return "needs-attention";
  if (models.length && models.every(model => model.availability !== "unknown")) return "unavailable";
  return models.length || profiles.length || auth === "ok" || auth === "static" ? "unknown" : "not-connected";
}

function normalizeSetupMetadata(payload: JsonRecord): SetupMetadata {
  return {
    manualProviders: readArray(payload.manualProviders).flatMap((entry) => {
      if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.label !== "string") return [];
      return [{ id: entry.id, ...(typeof entry.brandId === "string" ? { brandId: entry.brandId } : {}), ...(typeof entry.groupLabel === "string" ? { groupLabel: entry.groupLabel } : {}), label: entry.label, ...(typeof entry.hint === "string" ? { hint: entry.hint } : {}), ...(typeof entry.icon === "string" ? { icon: entry.icon } : {}), ...(typeof entry.website === "string" ? { website: entry.website } : {}) }];
    }),
    authOptions: readArray(payload.authOptions).flatMap((entry) => {
      if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.label !== "string" || (entry.kind !== "oauth" && entry.kind !== "device-code")) return [];
      return [{ id: entry.id, ...(typeof entry.brandId === "string" ? { brandId: entry.brandId } : {}), label: entry.label, ...(typeof entry.hint === "string" ? { hint: entry.hint } : {}), ...(typeof entry.groupLabel === "string" ? { groupLabel: entry.groupLabel } : {}), ...(typeof entry.icon === "string" ? { icon: entry.icon } : {}), ...(typeof entry.website === "string" ? { website: entry.website } : {}), ...(typeof entry.featured === "boolean" ? { featured: entry.featured } : {}), kind: entry.kind }];
    }),
    prepareOptions: readArray(payload.prepareOptions).flatMap((entry) => {
      if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.label !== "string") return [];
      return [{
        id: entry.id,
        ...(typeof entry.brandId === "string" ? { brandId: entry.brandId } : {}),
        label: entry.label,
        ...(typeof entry.hint === "string" ? { hint: entry.hint } : {}),
        ...(typeof entry.actionLabel === "string" ? { actionLabel: entry.actionLabel } : {}),
        ...(typeof entry.icon === "string" ? { icon: entry.icon } : {}),
        ...(typeof entry.website === "string" ? { website: entry.website } : {})
      }];
    })
  };
}

function readModelConfig(value: unknown): JsonRecord {
  return typeof value === "string" ? { primary: value } : isRecord(value) ? value : {};
}

function normalizeDefaults(value: JsonRecord | null) {
  const defaults = isRecord(value) ? value : {};
  const model = readModelConfig(defaults.model);
  return {
    model: {
      primary: normalizeOptionalModelRef(model.primary),
      fallbacks: normalizeModelRefs(model.fallbacks)
    },
    models: isRecord(defaults.models) ? defaults.models : {},
    modelPolicy: isRecord(defaults.modelPolicy)
      ? { allow: Array.isArray(defaults.modelPolicy.allow) ? normalizeModelRefs(defaults.modelPolicy.allow) : null }
      : { allow: null }
  };
}

function readConfiguredProviderIds(value: JsonRecord | null) {
  return isRecord(value) ? Object.keys(value) : [];
}

function normalizeModelRefs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const modelId = normalizeOpenAiModelId(entry);
    const key = modelId.toLowerCase();
    if (!modelId || seen.has(key)) continue;
    seen.add(key);
    normalized.push(modelId);
  }
  return normalized;
}

function normalizeOptionalModelRef(value: unknown) {
  return typeof value === "string" && value.trim() ? normalizeOpenAiModelId(value) : null;
}

function requiredModelRef(value: string) {
  return requiredText(value, "Model is required.");
}

function requiredText(value: string, message: string) {
  const normalized = value.trim();
  if (!normalized) throw new Error(message);
  return normalized;
}

function readArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
