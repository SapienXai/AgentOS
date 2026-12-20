import "server-only";

import type { AddModelsCatalogModel } from "@/lib/agentos/contracts";

export type ModelCatalogCacheSource = "openclaw" | "openclaw-cache" | "snapshot";
export type GlobalCatalogModel = Omit<AddModelsCatalogModel, "alreadyAdded">;

export interface ModelCatalogCacheEntry {
  models: GlobalCatalogModel[];
  storedAt: number;
}

let lastSuccessfulCatalog: ModelCatalogCacheEntry | null = null;

let generation = 0;

export function beginCatalogRead() {
  return ++generation;
}

export function readModelCatalogCache() {
  if (lastSuccessfulCatalog && Date.now() - lastSuccessfulCatalog.storedAt >= 300_000) {
    lastSuccessfulCatalog = null;
  }
  return lastSuccessfulCatalog;
}

export function writeModelCatalogCache(models: GlobalCatalogModel[], read = beginCatalogRead(), storedAt = Date.now()) {
  if (generation !== read) return false;
  lastSuccessfulCatalog = {
    models,
    storedAt
  };
  return true;
}

export function clearModelCatalogCache() {
  generation++;
  lastSuccessfulCatalog = null;
}

export function resolveModelCatalogCacheAgeMs() {
  return lastSuccessfulCatalog ? Date.now() - lastSuccessfulCatalog.storedAt : null;
}
