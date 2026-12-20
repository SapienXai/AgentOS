"use client";

import { useState } from "react";
import { ChevronRight, LoaderCircle, Plus, RefreshCw } from "lucide-react";

import { modelLogoProvider, ProviderLogo } from "@/components/mission-control/provider-logo";
import { EmptyState, SearchToolbar, SectionCard, StatusBadge } from "@/components/operations/operations-ui";
import { Button } from "@/components/ui/button";
import type { ModelManagementModel } from "@/lib/openclaw/domains/model-management";

const pageSize = 20;

export function ModelCatalogPanel({
  models, loading, error, saving, canAdd, onRefresh, onInspect, onAdd,
  providerId, onProviderChange, agentName, currentModel, onUse, onConnect
}: {
  providerId: string;
  onProviderChange: (id: string) => void;
  agentName?: string;
  currentModel?: string | null;
  onUse?: (id: string) => void;
  onConnect?: (id: string) => void;
  models: ModelManagementModel[];
  loading: boolean;
  error: string | null;
  saving: boolean;
  canAdd: boolean;
  onRefresh: () => void;
  onInspect: (model: ModelManagementModel) => void;
  onAdd: (provider: string, ids: string[]) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [addError, setAddError] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [limit, setLimit] = useState(pageSize);
  const providers = [...new Map(models.map((model) => [model.provider, model.providerName]))]
    .sort((left, right) => left[1].localeCompare(right[1]));
  const search = query.trim().toLowerCase();
  const entries = models.filter((model) =>
    (!providerId || model.provider === providerId) &&
    (!search || `${model.name} ${model.id} ${model.providerName}`.toLowerCase().includes(search)));
  const addable = entries.filter(canAddModel);
  const providerName = providers.find(([id]) => id === providerId)?.[1] ?? providerId;
  const readyIds = selectedIds.filter((id) => entries.some((model) => model.id === id && canAddModel(model)));

  const add = async (provider: string, ids: string[]) => {
    setAddError(false);
    if (await onAdd(provider, ids)) setSelectedIds((current) => current.filter((id) => !ids.includes(id)));
    else setAddError(true);
  };

  return (
    <SectionCard title={providerId ? `${providerName} models` : "OpenClaw catalog"} action={
      <Button variant="ghost" size="sm" className="min-h-10" onClick={onRefresh} disabled={loading}>
        <RefreshCw aria-hidden="true" className="mr-1.5 size-3.5" />Refresh
      </Button>
    }>
      <div className="space-y-3 border-b border-border p-3 sm:p-4">
        <SearchToolbar search={query} onSearchChange={(value) => { setQuery(value); setLimit(pageSize); setSelectedIds([]); }} searchPlaceholder="Search the catalog">
          <select aria-label="Filter by provider" value={providerId} disabled={saving}
            onChange={(event) => { onProviderChange(event.target.value); setSelectedIds([]); setLimit(pageSize); }}
            className="min-h-11 w-full rounded-xl border border-border bg-background px-3 text-sm sm:w-auto">
            <option value="">All providers</option>
            {providerId && !providers.some(([id]) => id === providerId) && <option value={providerId}>{providerName}</option>}
            {providers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </SearchToolbar>
        {canAdd && <p className="text-xs text-muted-foreground">Added models are shared across the workspace. Your default stays the same.{agentName && ` Choose Use to assign one to ${agentName}.`}</p>}
        {providerId && !loading && !error && <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1 text-xs text-muted-foreground">
            <p role="status">{addable.length} ready to add · {entries.filter(model => model.tags.includes("configured")).length} added</p>
          </div>
          {canAdd && addable.length > 1 && <Button type="button" size="sm" variant="secondary" disabled={saving}
            onClick={() => setSelectedIds(addable.slice(0, 32).map(model => model.id))}>
            {addable.length > 32 ? "Select first 32" : "Select all ready"}
          </Button>}
        </div>}
      </div>
      {addError && <p role="alert" className="p-3 text-sm text-destructive">Could not add models. Refresh the catalog and check your connection.</p>}
      {error ? <p role="alert" className="border-b border-border px-4 py-3 text-sm text-destructive">{error}</p> : null}
      {loading && !models.length ? (
        <p role="status" className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
          <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />Loading OpenClaw catalog
        </p>
      ) : entries.length ? (
        <ul className="divide-y divide-border">
          {entries.slice(0, limit).map((model) => {
            const configured = model.tags.includes("configured");
            return (
              <li key={model.id} className="flex min-w-0 items-center gap-2 px-3 py-2.5 sm:gap-3 sm:px-4">
                {providerId && canAdd && canAddModel(model) ? (
                  <input type="checkbox" aria-label={`Select ${model.name}`} checked={selectedIds.includes(model.id)}
                    disabled={saving || (selectedIds.length >= 32 && !selectedIds.includes(model.id))}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setSelectedIds((current) => checked ? [...current, model.id] : current.filter((id) => id !== model.id));
                    }}
                    className="size-5 shrink-0 accent-primary" />
                ) : null}
                <button type="button" onClick={() => onInspect(model)}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg text-left hover:bg-muted/40 sm:gap-3">
                  <ProviderLogo provider={modelLogoProvider(model.id, model.provider)} fallback className="size-9 rounded-lg" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{model.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{model.providerName}</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
                {configured && model.id === currentModel && isReady(model) ? <StatusBadge label={agentName ? "Assigned" : "Default"} tone="info" /> :
                  configured && onUse && isReady(model) ? (
                    <Button type="button" size="sm" disabled={saving || loading} aria-label={`Use ${model.name} for ${agentName}`}
                      onClick={() => onUse(model.id)}>Use</Button>
                  ) : !isReady(model) ? (
                    onConnect && (model.availability === "needs-auth" || model.availability === "auth-failed")
                      ? <Button type="button" variant="secondary" size="sm" disabled={saving || loading} onClick={() => onConnect(model.provider)}>Connect</Button>
                      : <StatusBadge label={model.availability === "cooldown" ? "Cooling down" : model.availability === "unknown" ? "Unverified" : "Unavailable"} tone="muted" />
                  ) : configured ? <StatusBadge label="Added" tone="muted" /> : canAdd && canAddModel(model) ? (
                  <Button type="button" variant="secondary" size="sm" aria-label={`Add ${model.name}`} disabled={saving || loading}
                    className="min-h-10 shrink-0" onClick={() => void add(model.provider, [model.id])}>
                    <Plus aria-hidden="true" className="size-3.5 sm:mr-1" /><span>Add</span>
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : !error ? <EmptyState title="No matching models" description={search || providerId ? "Try another search or provider." : "OpenClaw has not reported any catalog entries."} /> : null}
      {entries.length > limit ? <div className="border-t border-border p-3 text-center">
        <Button variant="ghost" onClick={() => setLimit((value) => value + pageSize)}>Show more models</Button>
      </div> : null}
        {readyIds.length ? (
          <div className="sticky bottom-0 z-10 flex items-center justify-between gap-2 border-t border-border bg-card px-3 py-2">
            <span role="status" className="text-sm text-muted-foreground">{readyIds.length} selected</span>
            <div className="flex flex-wrap items-center gap-1">
              <Button type="button" size="sm" variant="ghost" onClick={() => setSelectedIds([])} disabled={saving}>Clear</Button>
              <Button type="button" size="sm" onClick={() => void add(providerId, readyIds)} disabled={saving || loading}>
                {saving ? "Adding…" : "Add selected"}
              </Button>
            </div>
          </div>
        ) : null}
    </SectionCard>
  );
}

function canAddModel(model: ModelManagementModel) {
  return !model.tags.includes("configured") && isReady(model);
}

function isReady(model: ModelManagementModel) {
  return model.availability === "ready" && !model.missing &&
    !model.advanced.disabled && !model.advanced.deprecated;
}
