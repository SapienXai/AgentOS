"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { AddModelsCatalogModel, MissionControlSnapshot } from "@/lib/agentos/contracts";
import type { ModelManagementSnapshot, ModelSelectionProjection } from "@/lib/openclaw/domains/model-management";
import {
  MODEL_SELECTION_CATALOG_VIEW,
  modelManagementModelToCatalogModel
} from "@/lib/openclaw/domains/model-management";
import { mergeCatalogWithConfiguredModels } from "@/lib/openclaw/domains/model-catalog-projection";

type ModelCatalogPayload = {
  models: AddModelsCatalogModel[];
  source: "openclaw" | "openclaw-cache" | "snapshot";
  age: number | null;
  checkedAt: string;
  warning?: string;
  selection?: ModelSelectionProjection;
  permissions?: ModelManagementSnapshot["permissions"];
  defaultAgent?: ModelManagementSnapshot["defaultAgent"];
};

export type ModelCatalogView = "default" | "all";

const MODEL_CATALOG_TIMEOUT_MS = 20_000;
const MODEL_CATALOG_RECONCILE_INTERVAL_MS = 60_000;
const cachedPayloads = new Map<string, ModelCatalogPayload>();
const catalogRequests = new Map<string, Promise<ModelCatalogPayload | null>>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function catalogKey(view: ModelCatalogView, agentId?: string | null, sessionKey?: string | null) {
  return JSON.stringify([view, agentId || null, sessionKey || null]);
}

function currentPayload(key: string) {
  const payload = cachedPayloads.get(key);
  return payload && Date.now() - Date.parse(payload.checkedAt) < MODEL_CATALOG_RECONCILE_INTERVAL_MS ? payload : null;
}

export function invalidateModelCatalogCache() {
  cachedPayloads.clear();
  catalogRequests.clear();
  listeners.forEach(listener => listener());
}

export async function loadModelCatalog(view: ModelCatalogView, force = false, agentId?: string, sessionKey?: string) {
  const cacheKey = catalogKey(view, agentId, sessionKey);
  const catalogRequest = catalogRequests.get(cacheKey);
  if (catalogRequest && !force) {
    return catalogRequest;
  }

  const cachedPayload = currentPayload(cacheKey);
  if (cachedPayload && !force) return cachedPayload;

  const globalCatalog = view === "all" && !agentId && !sessionKey;
  const endpoint = globalCatalog ? "/api/models/catalog" : "/api/models/management";
  const query = globalCatalog
    ? ""
    : `?view=${view === "all" ? view : MODEL_SELECTION_CATALOG_VIEW}${agentId ? `&agentId=${encodeURIComponent(agentId)}` : ""}${sessionKey ? `&sessionKey=${encodeURIComponent(sessionKey)}` : ""}`;
  const request: Promise<ModelCatalogPayload | null> = fetch(`${endpoint}${query}`, {
    signal: AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS)
  }).then(async (response) => {
    const payload = (await response.json().catch(() => null)) as
      | (ModelCatalogPayload & { error?: string })
      | ModelManagementSnapshot
      | null;

    if (!response.ok || !payload) {
      throw new Error((payload && "error" in payload ? payload.error : undefined) || "OpenClaw catalog could not be loaded.");
    }

    const managementPayload = !globalCatalog ? payload as ModelManagementSnapshot : null;
    const normalizedPayload: ModelCatalogPayload = managementPayload
      ? {
          models: Array.isArray(managementPayload.models) ? managementPayload.models.map(modelManagementModelToCatalogModel) : [],
          source: "openclaw",
          age: null,
          checkedAt: managementPayload.checkedAt,
          warning: managementPayload.diagnostics.catalogWarning || managementPayload.diagnostics.configWarning || undefined,
          selection: managementPayload.selection,
          permissions: managementPayload.permissions,
          defaultAgent: managementPayload.defaultAgent
        }
      : {
          models: Array.isArray((payload as ModelCatalogPayload).models) ? (payload as ModelCatalogPayload).models : [],
          source: (payload as ModelCatalogPayload).source,
          age: typeof (payload as ModelCatalogPayload).age === "number" ? (payload as ModelCatalogPayload).age : null,
          checkedAt: (payload as ModelCatalogPayload).checkedAt,
          warning: (payload as ModelCatalogPayload).warning
        };

    if (catalogRequests.get(cacheKey) !== request) return null;
    for (const key of cachedPayloads.keys()) if (!currentPayload(key)) cachedPayloads.delete(key);
    cachedPayloads.set(cacheKey, normalizedPayload);
    listeners.forEach(listener => listener());
    return normalizedPayload;
  }).catch(error => {
    if (catalogRequests.get(cacheKey) !== request) return null;
    cachedPayloads.delete(cacheKey);
    listeners.forEach(listener => listener());
    throw error;
  }).finally(() => {
    if (catalogRequests.get(cacheKey) === request) catalogRequests.delete(cacheKey);
  });
  catalogRequests.set(cacheKey, request);
  return request;
}

export function useModelCatalog({
  enabled,
  snapshot,
  view = "default",
  agentId,
  sessionKey
}: {
  enabled: boolean;
  snapshot: MissionControlSnapshot;
  view?: ModelCatalogView;
  agentId?: string | null;
  sessionKey?: string | null;
}) {
  const cacheKey = catalogKey(view, agentId, sessionKey);
  const payload = useSyncExternalStore(subscribe, () => enabled ? currentPayload(cacheKey) : null, () => null);
  const sequence = useRef(0);
  const [isLoading, setIsLoading] = useState(enabled && !cachedPayloads.has(cacheKey));
  const [error, setError] = useState<string | null>(null);
  const recommendedModelIds = useMemo(
    () => [
      snapshot.diagnostics.modelReadiness.recommendedModelId,
      snapshot.diagnostics.modelReadiness.resolvedDefaultModel,
      snapshot.diagnostics.modelReadiness.defaultModel
    ].filter((modelId): modelId is string => Boolean(modelId)),
    [
      snapshot.diagnostics.modelReadiness.defaultModel,
      snapshot.diagnostics.modelReadiness.recommendedModelId,
      snapshot.diagnostics.modelReadiness.resolvedDefaultModel
    ]
  );

  async function refresh(force = false) {
    const read = ++sequence.current;
    setIsLoading(true);
    setError(null);

    try {
      const nextPayload = await loadModelCatalog(view, force, agentId ?? undefined, sessionKey ?? undefined);
      return read === sequence.current ? nextPayload : null;
    } catch (error) {
      if (read !== sequence.current) return null;
      setError(error instanceof Error ? error.message : "OpenClaw catalog could not be loaded.");
      return null;
    } finally {
      if (read === sequence.current) setIsLoading(false);
    }
  }
  const reconcileCatalog = useEffectEvent(() => {
    void refresh();
  });

  useEffect(() => {
    if (!enabled) return;
    let interval: number | undefined;
    const syncVisibility = () => {
      window.clearInterval(interval);
      if (document.hidden) return;
      reconcileCatalog();
      interval = window.setInterval(() => reconcileCatalog(), MODEL_CATALOG_RECONCILE_INTERVAL_MS);
    };
    document.addEventListener("visibilitychange", syncVisibility);
    syncVisibility();
    return () => {
      sequence.current += 1;
      document.removeEventListener("visibilitychange", syncVisibility);
      window.clearInterval(interval);
    };
  }, [agentId, enabled, sessionKey, view]);

  const models = useMemo(
    () => {
      if (agentId || sessionKey) return payload?.models ?? [];
      const merged = mergeCatalogWithConfiguredModels(payload?.models ?? [], snapshot.models, recommendedModelIds);
      if (payload?.source === "openclaw" || (!error && !payload)) return merged;
      return merged.map(model => ({ ...model, available: model.available === false ? false : null }));
    },
    [agentId, sessionKey, payload, error, recommendedModelIds, snapshot.models]
  );

  return {
    models,
    nativeModels: payload?.models,
    permissions: payload?.permissions,
    defaultAgent: payload?.defaultAgent,
    isLoading,
    error,
    source: payload?.source ?? null,
    warning: payload?.warning ?? null,
    age: payload?.age ?? null,
    checkedAt: payload?.checkedAt ?? null,
    selection: payload?.selection ?? null,
    stale: typeof payload?.age === "number" && payload.age > MODEL_CATALOG_RECONCILE_INTERVAL_MS * 5,
    refresh
  };
}
