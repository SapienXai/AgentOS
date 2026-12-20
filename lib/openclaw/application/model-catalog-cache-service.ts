import "server-only";

import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import type { AddModelsCatalogModel } from "@/lib/agentos/contracts";

export type ModelCatalogCacheSource = "openclaw" | "openclaw-cache" | "snapshot";
export type GlobalCatalogModel = Omit<AddModelsCatalogModel, "alreadyAdded">;

export interface ModelCatalogCacheEntry {
  models: GlobalCatalogModel[];
  storedAt: number;
}

let lastSuccessfulCatalog: ModelCatalogCacheEntry | null = null;

let generation = 0;
let cachedConnection: ReturnType<typeof captureCatalogConnection> | null = null;

export function beginCatalogRead() {
  return { sequence: ++generation, connection: captureCatalogConnection() };
}

export function readModelCatalogCache() {
  if (lastSuccessfulCatalog && (!cachedConnection?.isCurrent() || Date.now() - lastSuccessfulCatalog.storedAt >= 300_000)) {
    cachedConnection = null;
    lastSuccessfulCatalog = null;
  }
  return lastSuccessfulCatalog;
}

export function writeModelCatalogCache(models: GlobalCatalogModel[], read = beginCatalogRead(), storedAt = Date.now()) {
  if (generation !== read.sequence || !read.connection.isCurrent()) return false;
  cachedConnection = captureCatalogConnection({ allowFirstHello: false });
  lastSuccessfulCatalog = {
    models,
    storedAt
  };
  return true;
}

export function clearModelCatalogCache() {
  generation++;
  cachedConnection = null;
  lastSuccessfulCatalog = null;
}

export function resolveModelCatalogCacheAgeMs() {
  const entry = readModelCatalogCache();
  return entry ? Date.now() - entry.storedAt : null;
}

// The official transport increments its generation on hello, including the first connection.
export function captureCatalogConnection({ allowFirstHello = true } = {}) {
  const adapter = getOpenClawAdapter();
  const client = adapter.getConnectionIdentity?.({ includeConnectionId: false }).client;
  const initial = adapter.getNativeConnectionGeneration?.();
  function isCurrent() {
    const current = getOpenClawAdapter();
    const generation = current.getNativeConnectionGeneration?.();
    return adapter === current && client === current.getConnectionIdentity?.({ includeConnectionId: false }).client &&
      (initial === generation || (allowFirstHello && initial === 0 && generation === 1));
  }
  return {
    isCurrent,
    assertCurrent() {
      if (!isCurrent()) throw new Error("OpenClaw connection changed. Refresh the model catalog.");
    }
  };
}
