"use client";

import { PikoLoader } from "@/components/ui/piko-loader";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, CircleAlert, CircleHelp, LoaderCircle, Plus, RefreshCw, Search, Trash2 } from "lucide-react";

import { ConnectProviderDialog } from "@/components/operations/models/connect-provider-dialog";
import { AgentModelPickerDialog } from "@/components/mission-control/agent-model-picker-dialog";
import { DefaultAgentControl } from "@/components/mission-control/default-agent-control";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { modelLogoProvider, ProviderLogo } from "@/components/mission-control/provider-logo";
import { ModelCatalogPanel } from "@/components/operations/models/model-catalog-panel";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";
import { invalidateModelCatalogCache } from "@/hooks/use-model-catalog";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import type { ModelManagementProvider, ModelManagementSnapshot } from "@/lib/openclaw/domains/model-management";
import { isSelectableModel } from "@/lib/openclaw/domains/model-management";
import { formatModelProviderLabel } from "@/lib/openclaw/model-provider-registry";
import { cn } from "@/lib/utils";
import { EmptyState, InspectorPanelFrame, KeyValue, MiniBadge, OperationsPageLayout, PageHeader, SectionCard, StatusBadge } from "@/components/operations/operations-ui";
import { readClientError } from "@/components/operations/operations-shared";

export function ModelsPageContent({ snapshot, surfaceTheme, refresh }: { snapshot: MissionControlSnapshot; surfaceTheme: "dark" | "light"; refresh: () => Promise<void> }) {
  const [management, setManagement] = useState<ModelManagementSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const params = useSearchParams();
  const section = params.get("view") === "all" ? "catalog" : params.get("view") === "providers" ? "providers" : "models";
  const sourceMission = params.get("mission");
  const catalogProvider = params.get("provider") || "";
  const connectTarget = params.get("connect");
  const needsSetup = section !== "catalog" || Boolean(connectTarget);
  const requestedAgentId = params.get("agent");
  const scope = snapshot.agents.find((agent) => agent.id === requestedAgentId);
  const [scopedConnection, setScopedConnection] = useState<{ agentId: string; state: ModelManagementSnapshot } | null>(null);
  const scopedAgentId = scope?.id;
  const scopedState = scopedConnection?.agentId === scopedAgentId ? scopedConnection?.state : undefined;
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [agentModelPicker, setAgentModelPicker] = useState<{ initialModelId?: string } | null>(null);
  const [catalog, setCatalog] = useState<ModelManagementSnapshot["models"]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const catalogReadRef = useRef(0);
  const employeeReadRef = useRef(0);
  const [catalogEvidence, setCatalogEvidence] = useState<Pick<ModelManagementSnapshot, "checkedAt" | "diagnostics" | "selection" | "permissions" | "defaultModel" | "fallbackModels"> | null>(null);
  const modelsReadRef = useRef(0);
  const connectTriggerRef = useRef<HTMLElement | null>(null);
  const headerConnectRef = useRef<HTMLButtonElement>(null);

  const setLocation = (updates: { view?: string | null; provider?: string | null; connect?: string | null }) => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(updates)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    window.history.replaceState(null, "", url);
  };
  const openConnection = (providerId: string, trigger?: HTMLElement) => {
    setConnectionError(null);
    connectTriggerRef.current = trigger ?? null;
    setLocation({ connect: providerId });
  };
  const closeConnection = () => setLocation({ connect: null });
  const [search, setSearch] = useState("");
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [inspectedCatalogModel, setInspectedCatalogModel] = useState<ModelManagementSnapshot["models"][number] | null>(null);
  const [modelLimit, setModelLimit] = useState(20);
  const [draftDefault, setDraftDefault] = useState("");
  const [fallbackEditorOpen, setFallbackEditorOpen] = useState(false);
  const [fallbackDraft, setFallbackDraft] = useState<string[]>([]);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [policyDraft, setPolicyDraft] = useState<string[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [loadingAgentId, setLoadingAgentId] = useState<string | null>(null);
  const readEmployee = async (agentId: string, force: boolean, signal?: AbortSignal) => {
    const read = ++employeeReadRef.current;
    setLoadingAgentId(agentId);
    try {
      const state = await readManagement({ setup: true, force, agentId, signal });
      if (signal?.aborted || read !== employeeReadRef.current) return null;
      setConnectionError(null);
      setScopedConnection({ agentId, state });
      return state;
    } catch (cause) {
      if (!signal?.aborted && read === employeeReadRef.current) {
        setScopedConnection(null);
        setConnectionError(readClientError(cause));
      }
      return null;
    } finally {
      if (read === employeeReadRef.current) setLoadingAgentId(null);
    }
  };
  const loadManagement = async (force = false) => {
    const read = ++modelsReadRef.current;
    if (force) setRefreshing(true);
    setError(null);
    try {
      const payload = await readManagement({ setup: true, force });
      if (read !== modelsReadRef.current) return null;
      setManagement(payload);
      setDraftDefault(payload.defaultModel ?? "");
      setFallbackDraft(payload.fallbackModels ?? []);
      setPolicyDraft(payload.modelPolicy?.allow ?? []);
      return payload;
    } catch (cause) {
      if (read === modelsReadRef.current) {
        setManagement(null);
        setError(readClientError(cause));
      }
      return null;
    } finally {
      if (read === modelsReadRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  const openCatalog = (provider: string) => {
    setSelectedModelId(null);
    setInspectedCatalogModel(null);
    setAgentModelPicker(null);
    setLocation({ view: "all", provider, connect: null });
  };

  const loadCatalog = useCallback(async (force = false) => {
    const read = ++catalogReadRef.current;
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const payload = await readManagement({ view: "all", force, agentId: scopedAgentId });
      if (read === catalogReadRef.current) {
        setCatalog(payload.models);
        const { checkedAt, diagnostics, selection, permissions, defaultModel, fallbackModels } = payload;
        setCatalogEvidence({ checkedAt, diagnostics, selection, permissions, defaultModel, fallbackModels });
      }
    } catch (cause) {
      if (read === catalogReadRef.current) {
        setCatalog([]);
        setCatalogEvidence(null);
        setCatalogError(readClientError(cause));
      }
    } finally {
      if (read === catalogReadRef.current) setCatalogLoading(false);
    }
  }, [scopedAgentId]);

  // The native all-model response already includes scoped selection and permissions.
  // Load provider setup only when opening the dialog or leaving the catalog.
  useEffect(() => {
    if (needsSetup) void loadManagement();
  }, [needsSetup]);
  useEffect(() => {
    setCatalog([]);
    setCatalogEvidence(null);
    setInspectedCatalogModel(null);
    setCatalogLoading(false);
    setCatalogError(null);
    if (section === "catalog" && (!requestedAgentId || scopedAgentId)) void loadCatalog();
    return () => { catalogReadRef.current += 1; };
  }, [section, requestedAgentId, scopedAgentId, loadCatalog]);
  const connectionPermissionsLoaded = needsSetup && management?.permissions !== undefined;
  useEffect(() => {
    if (!scopedAgentId || !connectionPermissionsLoaded) return;
    const controller = new AbortController();
    void readEmployee(scopedAgentId, false, controller.signal);
    return () => { controller.abort(); employeeReadRef.current += 1; };
  }, [scopedAgentId, connectionPermissionsLoaded]);


  const models = management?.models ?? [];
  const evidence = section === "catalog" ? catalogEvidence : scope ? scopedState : management;
  const defaultModel = evidence?.defaultModel !== undefined ? evidence.defaultModel :
    snapshot.diagnostics.modelReadiness.resolvedDefaultModel ?? snapshot.diagnostics.modelReadiness.defaultModel ?? null;
  const displayModels = requestedAgentId ? scopedState?.models ?? [] : models;
  const shownModel = scope
    ? evidence?.selection?.inherited ? evidence.defaultModel : evidence?.selection?.configuredModelId ?? null
    : defaultModel;
  const displayFallbacks = scope ? evidence?.selection?.fallbackModels ?? [] : evidence?.fallbackModels ?? [];
  const fallbackModels = management?.fallbackModels ?? [];
  const availableModels = models.filter((model) => model.available === true && !model.advanced.disabled && !model.advanced.deprecated);
  const selectedModel = displayModels.find((model) => model.id === selectedModelId) ?? catalog.find(model => model.id === inspectedCatalogModel?.id);
  const query = search.trim().toLowerCase();
  const visibleModels = displayModels.filter((model) =>
    !query || `${model.name} ${model.providerName} ${model.id} ${model.tags.join(" ")}`.toLowerCase().includes(query));
  const providers = requestedAgentId ? scopedState?.providers ?? buildFallbackProviders(displayModels) : management?.providers ?? buildFallbackProviders(models);
  const permissions = needsSetup ? management?.permissions : catalogEvidence?.permissions;
  const canManageModels = permissions?.canManageModels === true;
  const canManageSecrets = permissions?.canManageSecrets === true;
  const canManageAgentModels = permissions?.canManageAgentModels === true;
  const defaultAgent = management?.permissions?.canSetDefaultAgent ? management.defaultAgent : undefined;
  const visibleFallbacks = fallbackDraft;
  const modalProviders = !scope || scopedState ? providers : null;
  const showConnection = Boolean(connectTarget && canManageSecrets && modalProviders && (!requestedAgentId || scope));
  const affectedModels = models.map((model) => ({
    name: model.name,
    provider: model.provider,
    linkedAgents: model.linkedAgents,
    isDefault: model.id === defaultModel,
    isFallback: fallbackModels.includes(model.id)
  }));

  const mutate = async (action: Record<string, unknown>, success: string) => {
    setSaving(String(action.action));
    try {
      const response = await fetch("/api/models/management", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) });
      const payload = await response.json().catch(() => null) as { error?: string; state?: ModelManagementSnapshot } | null;
      if (!response.ok || !payload?.state) throw new Error(payload?.error || "OpenClaw could not save this setting.");
      modelsReadRef.current += 1;
      setRefreshing(false);
      invalidateModelCatalogCache();
      setError(null);
      setManagement(payload.state);
      setDraftDefault(payload.state.defaultModel ?? "");
      setFallbackDraft(payload.state.fallbackModels ?? []);
      setPolicyDraft(payload.state.modelPolicy?.allow ?? []);
      toast.success(success);
      await refresh();
      return true;
    } catch (cause) {
      toast.error("Could not save model settings.", { description: readClientError(cause) });
      return false;
    } finally {
      setSaving(null);
    }
  };

  const refreshModels = async () => {
    invalidateModelCatalogCache();
    setConnectionError(null);
    await Promise.all([loadManagement(true), scopedAgentId && readEmployee(scopedAgentId, true)]);
  };
  const setDefault = () => draftDefault && draftDefault !== defaultModel ? void mutate({ action: "set-default", modelId: draftDefault }, "Default model updated.") : undefined;
  const onDefaultAgentChanged = (id: string) => {
    invalidateModelCatalogCache();
    setManagement((state) => state?.defaultAgent ? { ...state, defaultAgent: { ...state.defaultAgent, id } } : state);
    void refresh().catch(() => undefined);
  };
  const saveFallbacks = () => void mutate({ action: "set-fallbacks", modelIds: fallbackDraft }, "Fallback order updated.");
  const savePolicy = () => void mutate({ action: "set-policy", allow: policyDraft.length ? policyDraft : null }, policyDraft.length ? "Model access policy updated." : "All models are allowed.");
  const statusText = loading ? "Loading OpenClaw catalog..." : error ?? `${displayModels.length} models from OpenClaw`;

  const waitingForAgent = Boolean(connectionPermissionsLoaded && scopedAgentId && loadingAgentId === scopedAgentId);
  const loadingSetup = needsSetup && (loading || waitingForAgent);
  return <>
    <PikoLoader
      open={!showConnection && !agentModelPicker && (Boolean(saving) || loadingSetup || refreshing || catalogLoading)}
      title={saving ? "Saving model settings" : refreshing ? "Refreshing models" : "Loading models"}
      description={saving ? "Updating OpenClaw and checking availability." : "Checking providers and models in OpenClaw."}
    />
    <OperationsPageLayout
      main={<div className="space-y-3">
        {sourceMission && <Link className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline" href={"/missions/" + encodeURIComponent(sourceMission)}>← Return to task</Link>}
        <PageHeader surfaceTheme={surfaceTheme} title="Models" subtitle={scope ? `Models and connections for ${scope.name}` : "Manage models and connections in OpenClaw."}
          actions={canManageSecrets ? <Button ref={headerConnectRef} className="min-h-11 w-full sm:w-auto"
            onClick={(event) => openConnection("all", event.currentTarget)}>
            <Plus aria-hidden="true" className="mr-1.5 size-4" />Connect provider
          </Button> : (needsSetup ? loading && !management : catalogLoading) ? <div aria-hidden className="h-11 w-full rounded-lg bg-muted motion-safe:animate-pulse sm:w-44" /> : null} />
        {evidence?.checkedAt && <div role="status" className="text-xs text-muted-foreground">
          OpenClaw · {scope?.name ?? "Workspace"} · Checked <time dateTime={evidence.checkedAt}>{new Date(evidence.checkedAt).toLocaleTimeString()}</time>
          {evidence.diagnostics?.catalogWarning && <p>{evidence.diagnostics.catalogWarning}</p>}
          {evidence.diagnostics?.configWarning && <p>{evidence.diagnostics.configWarning}</p>}
        </div>}
        {requestedAgentId && !scope ? <p role="status" className="text-sm text-muted-foreground">OpenClaw did not report this employee. <Link href="/models" className="underline">Open global models</Link></p> : null}
        {scope ? <div className="flex flex-wrap gap-x-4">
          <Link href={`/agents/${encodeURIComponent(scope.id)}`} className="inline-flex min-h-10 items-center text-sm text-muted-foreground hover:text-foreground">Back to {scope.name}</Link>
          <Link href="/models" className="inline-flex min-h-10 items-center text-sm text-muted-foreground hover:text-foreground">Global models</Link>
        </div> : null}
        {error || connectionError ? <div role="alert" className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-sm">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" /><span className="flex-1">{connectionError || error}</span>
          <Button variant="secondary" size="sm" onClick={() => void refreshModels()} disabled={refreshing}>Retry</Button>
        </div> : null}
        {connectTarget && !loading && management && !canManageSecrets ? <p role="status" className="rounded-xl border border-border p-3 text-sm text-muted-foreground">A workspace owner can connect providers.</p> : null}
        {connectTarget && scopedAgentId && canManageSecrets && !modalProviders && !connectionError ? <p role="status" className="rounded-xl border border-border p-3 text-sm text-muted-foreground">Loading employee connection options…</p> : null}
        <Tabs value={section} onValueChange={(value) => {
          setSelectedModelId(null);
          setInspectedCatalogModel(null);
          setLocation({ provider: null, view: value === "catalog" ? "all" : value === "providers" ? "providers" : null });
        }}>
          <TabsList aria-label="Models sections" className="grid h-auto w-full grid-cols-3 rounded-xl p-1 sm:w-fit">
            <TabsTrigger value="models" className="min-h-10 sm:px-5">Models</TabsTrigger>
            <TabsTrigger value="providers" className="min-h-10 sm:px-5">Providers</TabsTrigger>
            <TabsTrigger value="catalog" className="min-h-10 sm:px-5">Catalog</TabsTrigger>
          </TabsList>

          <TabsContent value="models" className="space-y-3">
        {defaultAgent ? <DefaultAgentControl key={scope?.id ?? "global"} defaultAgent={defaultAgent} agentId={scope?.id} onChange={onDefaultAgentChanged} /> : loading && !management ? <div className="h-28 rounded-xl border bg-card p-4 text-sm text-muted-foreground" role="status">Checking model defaults…</div> : null}
        {scope ? <SectionCard title="Employee model">
          <div className="flex flex-wrap items-center gap-3 p-4">
            <ProviderLogo provider={modelLogoProvider(shownModel ?? "", shownModel?.split("/")[0] ?? "")} fallback className="size-11 rounded-xl" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{modelLabel(shownModel, displayModels)}</p>
              <p className="text-xs text-muted-foreground">{scopedState?.selection?.inherited ? "Inherited from the OpenClaw default" : providerLabel(shownModel, displayModels)}</p>
            </div>
            <StatusBadge label={scopedState?.selection?.configuredStatus === "not-configured" ? "Not configured" :
              modelAvailabilityLabel(scopedState?.selection?.configuredStatus ?? "unknown")}
              tone={modelStatusTone(scopedState?.selection?.configuredStatus === "not-configured" ? "unknown" : scopedState?.selection?.configuredStatus ?? "unknown")} />
            {canManageAgentModels ? <Button type="button" size="sm" variant="secondary" className="min-h-11 max-sm:w-full" onClick={() => setAgentModelPicker({})}>Change Model</Button> : null}
          </div>
        </SectionCard> : <>
        <SectionCard>
          <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
            <div className="flex min-w-0 items-center gap-3"><ProviderLogo provider={modelLogoProvider(defaultModel ?? "", defaultModel?.split("/")[0] ?? "")} fallback className="size-12 rounded-xl" /><div className="min-w-0"><p className="text-[0.62rem] font-semibold uppercase tracking-[0.16em] text-muted-foreground">Default model</p><p className="mt-1 truncate text-base font-semibold text-foreground">{modelLabel(defaultModel, models)}</p><p className="mt-0.5 text-xs text-muted-foreground">{providerLabel(defaultModel, models)} · {defaultModel ? "OpenClaw default" : "Choose a model for your workforce"}</p></div></div>
            <div className="flex w-full gap-2 sm:w-auto"><select aria-label="Choose default model" disabled={!canManageModels} value={draftDefault} onChange={(event) => setDraftDefault(event.target.value)} className="h-10 min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-xs text-foreground disabled:cursor-not-allowed disabled:opacity-60 sm:w-[240px] sm:flex-none"><option value="">No default configured</option>{defaultModel && !availableModels.some((model) => model.id === defaultModel) ? <option value={defaultModel}>{modelLabel(defaultModel, models)} · currently unavailable</option> : null}{availableModels.map((model) => <option key={model.id} value={model.id}>{model.name} · {model.providerName}</option>)}</select><Button size="sm" className="h-10 rounded-xl px-3 text-xs" disabled={!canManageModels || !draftDefault || draftDefault === defaultModel || Boolean(saving)} onClick={setDefault}>{saving === "set-default" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : "Change"}</Button></div>
          </div>
        </SectionCard>

        <SectionCard title="Fallbacks" action={canManageModels ? <Button variant="secondary" size="sm" className="h-8 rounded-lg px-3 text-xs" onClick={() => { setFallbackDraft(fallbackModels); setFallbackEditorOpen((current) => !current); }}>{fallbackEditorOpen ? "Done" : "Edit"}</Button> : null}>
          <div className="px-3 py-2.5">{visibleFallbacks.length === 0 && !fallbackEditorOpen ? <p className="py-2 text-xs text-muted-foreground">OpenClaw has no fallback models configured.</p> : <div className="space-y-1.5">{visibleFallbacks.map((id, index) => <div key={`${id}-${index}`} className="flex items-center gap-3 rounded-xl border border-border bg-background px-3 py-2.5"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-[0.68rem] font-semibold text-muted-foreground">{index + 1}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-foreground">{modelLabel(id, models)}</span><span className="block truncate text-[0.68rem] text-muted-foreground">{providerLabel(id, models)}</span></span>{fallbackEditorOpen ? <><Button type="button" variant="ghost" size="icon" className="h-9 w-9" disabled={index === 0} aria-label={`Move ${modelLabel(id, models)} up`} onClick={() => setFallbackDraft((current) => moveItem(current, index, index - 1))}><ArrowUp className="h-3.5 w-3.5" /></Button><Button type="button" variant="ghost" size="icon" className="h-9 w-9" disabled={index === fallbackDraft.length - 1} aria-label={`Move ${modelLabel(id, models)} down`} onClick={() => setFallbackDraft((current) => moveItem(current, index, index + 1))}><ArrowDown className="h-3.5 w-3.5" /></Button><Button type="button" variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground hover:text-destructive" aria-label={`Remove ${modelLabel(id, models)} from fallbacks`} onClick={() => setFallbackDraft((current) => current.filter((_, itemIndex) => itemIndex !== index))}><Trash2 className="h-3.5 w-3.5" /></Button></> : null}</div>)}{fallbackEditorOpen ? <div className="flex flex-col gap-2 pt-2 sm:flex-row"><select aria-label="Add fallback model" defaultValue="" className="h-10 min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-xs text-foreground" onChange={(event) => { const modelId = event.target.value; if (modelId) setFallbackDraft((current) => current.includes(modelId) ? current : [...current, modelId]); }}><option value="">Add a fallback model...</option>{availableModels.filter((model) => !fallbackDraft.includes(model.id) && model.id !== draftDefault).map((model) => <option key={model.id} value={model.id}>{model.name} · {model.providerName}</option>)}</select><Button type="button" size="sm" className="h-10 rounded-xl text-xs" disabled={Boolean(saving)} onClick={saveFallbacks}>{saving === "set-fallbacks" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : "Save order"}</Button></div> : null}</div>}</div>
        </SectionCard>

        </>}

        <SectionCard title="Available models" action={<Button variant="ghost" size="sm" className="h-8 rounded-lg px-2 text-xs" onClick={() => void refreshModels()} disabled={refreshing}>{refreshing ? <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}Refresh</Button>}>
          <div className="border-b border-border px-3 py-2.5"><div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" /><Input value={search} onChange={(event) => { setSearch(event.target.value); setModelLimit(20); }} aria-label="Search models" placeholder="Search models" className="h-9 rounded-xl pl-9 text-xs" /></div></div>
          {loading || (scope && !scopedState && !connectionError) ? <div className="flex min-h-40 items-center justify-center gap-2 text-xs text-muted-foreground"><LoaderCircle className="h-4 w-4 animate-spin" />{statusText}</div> : visibleModels.length === 0 ? <EmptyState title="No models found" description="Connect a provider or change your search. Available models come from OpenClaw's catalog." /> : <div className="divide-y divide-border">{visibleModels.slice(0, modelLimit).map((model) => <ModelRow key={model.id} model={model} selected={selectedModelId === model.id} onSelect={() => setSelectedModelId(model.id)} defaultModel={shownModel} fallbackPosition={displayFallbacks.indexOf(model.id) + 1} />)}</div>}
          {visibleModels.length > modelLimit ? <div className="border-t border-border p-3 text-center"><Button variant="ghost" onClick={() => setModelLimit((limit) => limit + 20)}>Show more models</Button></div> : null}
        </SectionCard>

        <SectionCard title="Advanced" action={<Button variant="ghost" size="sm" className="h-8 rounded-lg px-2 text-xs" onClick={() => setPolicyOpen((current) => !current)}>{policyOpen ? "Hide" : "Show"}<ChevronDown className={cn("ml-1 h-3.5 w-3.5 transition-transform", policyOpen && "rotate-180")} /></Button>}>
          {policyOpen ? <div className="space-y-4 p-3"><div><p className="text-sm font-semibold text-foreground">Model access policy</p><p className="mt-1 text-xs leading-5 text-muted-foreground">An empty policy means OpenClaw allows all models. This is separate from aliases and per-model settings.</p></div><div className="flex flex-col gap-2 sm:flex-row"><select aria-label="Add allowed model pattern" disabled={!canManageModels} defaultValue="" className="h-10 min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-xs text-foreground disabled:opacity-60" onChange={(event) => { if (event.target.value && !policyDraft.includes(event.target.value)) setPolicyDraft([...policyDraft, event.target.value]); event.target.value = ""; }}><option value="">Add a model or provider pattern...</option>{[...new Set(models.map((model) => model.provider).filter(Boolean))].map((provider) => <option key={`${provider}/*`} value={`${provider}/*`}>{provider}{"/"}{"*"}</option>)}{models.map((model) => <option key={model.id} value={model.id}>{model.id}</option>)}</select><Button size="sm" className="h-10 rounded-xl text-xs" disabled={!canManageModels || Boolean(saving)} onClick={savePolicy}>{saving === "set-policy" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : "Save policy"}</Button></div><div className="flex flex-wrap gap-1.5">{policyDraft.length ? policyDraft.map((entry) => <button key={entry} type="button" disabled={!canManageModels} className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-1 text-[0.68rem] text-foreground disabled:opacity-60" onClick={() => setPolicyDraft(policyDraft.filter((item) => item !== entry))}>{entry}<Trash2 className="h-3 w-3 text-muted-foreground" /></button>) : <MiniBadge>All models allowed</MiniBadge>}</div><div className="grid gap-2 rounded-xl border border-border bg-muted/25 p-3 sm:grid-cols-2"><KeyValue label="Catalog view" value={management?.view ?? "default"} /><KeyValue label="Catalog source" value="OpenClaw models.list" /><KeyValue label="Auth status" value={management?.diagnostics.authStatusAvailable ? "OpenClaw native" : "Unavailable"} /><KeyValue label="Setup metadata" value={management?.diagnostics.setupMetadataAvailable ? "OpenClaw native" : "Unavailable"} /><KeyValue label="Default ref" value={defaultModel ?? "Not configured"} /><KeyValue label="Models page state" value={statusText} /></div></div> : <p className="px-3 py-3 text-xs text-muted-foreground">Technical provider IDs, auth state, policy rules, and catalog diagnostics are available here when needed.</p>}
        </SectionCard>
          </TabsContent>
          <TabsContent value="providers">
            <SectionCard title="Providers" action={<Button variant="ghost" size="sm" className="min-h-10" onClick={() => void refreshModels()} disabled={refreshing}>
              <RefreshCw aria-hidden="true" className="mr-1.5 size-3.5" />Refresh
            </Button>}>
              {loading ? <p role="status" className="p-5 text-sm text-muted-foreground">Loading providers…</p> :
                providers.length === 0 ? <EmptyState title="No providers found" description="OpenClaw has not reported any providers." /> :
                <div className="grid gap-2 p-3 sm:grid-cols-2">
                  {providers.map((provider) => <ProviderCard key={provider.id} provider={provider} canManageSecrets={canManageSecrets}
                    onBrowse={() => openCatalog(provider.id)} onManage={(trigger) => openConnection(provider.id, trigger)} />)}
                </div>}
            </SectionCard>
          </TabsContent>
          <TabsContent value="catalog">
            <ModelCatalogPanel key={JSON.stringify([scopedAgentId, catalogProvider])}
              providerId={catalogProvider} onProviderChange={(id) => setLocation({ provider: id || null })}
              agentName={scope?.name} currentModel={shownModel}
              onUse={scope && canManageAgentModels ? (id) => setAgentModelPicker({ initialModelId: id }) : undefined}
              onConnect={canManageSecrets ? (id) => openConnection(id) : undefined}
              models={catalog} loading={catalogLoading} error={catalogError} saving={Boolean(saving)}
              canAdd={canManageModels} onRefresh={() => void loadCatalog(true)}
              onInspect={(model) => { setSelectedModelId(null); setInspectedCatalogModel(model); }}
              onAdd={async (provider, modelIds) => {
                const saved = await mutate({ action: "add-models", provider, modelIds, agentId: scopedAgentId }, modelIds.length === 1 ? "Model added." : "Models added.");
                if (saved) {
                  await loadCatalog(true);
                }
                return saved;
              }} />
          </TabsContent>
        </Tabs>
      </div>}
      inspector={selectedModel ? <ModelInspector model={selectedModel} defaultModel={shownModel} fallbackPosition={displayFallbacks.indexOf(selectedModel.id) + 1}
        onUse={scope && canManageAgentModels && selectedModel.id !== shownModel && isSelectableModel({
          ...selectedModel, disabled: selectedModel.advanced.disabled, deprecated: selectedModel.advanced.deprecated
        }) ? () => {
          setAgentModelPicker({ initialModelId: selectedModel.id });
          setSelectedModelId(null);
          setInspectedCatalogModel(null);
        } : undefined}
        onReconnect={canManageSecrets && ["needs-auth", "auth-failed"].includes(selectedModel.availability) ?
          () => openConnection(selectedModel.provider) : undefined}
        onClose={() => { setSelectedModelId(null); setInspectedCatalogModel(null); }} /> : null}
    />
    {scope && agentModelPicker ? <AgentModelPickerDialog
      open agentId={scope.id} snapshot={snapshot} initialModelId={agentModelPicker.initialModelId}
      surfaceTheme={surfaceTheme}
      onOpenChange={(open) => { if (!open) setAgentModelPicker(null); }}
      onRefresh={async () => {
        if (section === "catalog") await Promise.all([refresh(), loadCatalog(true)]);
        else await Promise.all([refresh(), readEmployee(scope.id, true), loadManagement()]);
      }}
      onOpenAddModels={(provider) => provider ? openConnection(provider) : setLocation({ view: "all" })}
    /> : null}
    {showConnection && modalProviders ? <ConnectProviderDialog key={connectTarget} open providers={modalProviders} onBrowse={openCatalog}
      initialProviderId={connectTarget === "all" ? undefined : connectTarget ?? undefined}
      agentId={scope?.id} agentName={scope?.name} affectedModels={affectedModels}
      onOpenChange={(open) => { if (!open) closeConnection(); }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        (connectTriggerRef.current ?? headerConnectRef.current)?.focus();
      }}
      onComplete={async (modelRef) => {
        const [global, employee] = await Promise.all([
          loadManagement(true),
          scopedAgentId ? readEmployee(scopedAgentId, true) : null
        ]);
        if (section === "catalog") await loadCatalog(true);
        await refresh();
        const projection = scopedAgentId ? employee : global;
        return modelRef && projection ? projection.models.some((model) =>
          model.id === modelRef.split("@")[0] && model.availability === "ready") : undefined;
      }} surfaceTheme={surfaceTheme} /> : null}
  </>;
}

async function readManagement({ view, setup, force, agentId, signal }: {
  view?: "all"; setup?: boolean; force?: boolean; agentId?: string; signal?: AbortSignal;
}) {
  const params = new URLSearchParams();
  if (view) params.set("view", view);
  if (agentId) params.set("agentId", agentId);
  if (setup) params.set("setup", "1");
  if (force) params.set("refresh", "1");
  let response = await fetch(`/api/models/management?${params}`, { cache: "no-store", signal });
  if (response.status === 403 && (setup || force)) {
    params.delete("setup");
    params.delete("refresh");
    response = await fetch(`/api/models/management?${params}`, { cache: "no-store", signal });
  }
  const payload = (await response.json().catch(() => null)) as (ModelManagementSnapshot & { error?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.error || "OpenClaw model management is temporarily unavailable.");
  return payload;
}

function ModelRow({ model, selected, onSelect, defaultModel, fallbackPosition }: { model: ModelManagementSnapshot["models"][number]; selected: boolean; onSelect: () => void; defaultModel: string | null; fallbackPosition: number }) {
  const role = defaultModel?.toLowerCase() === model.id.toLowerCase() ? "Default" : fallbackPosition > 0 ? `Fallback ${fallbackPosition}` : modelAvailabilityLabel(model.availability);
  return <button type="button" onClick={onSelect} aria-pressed={selected} className={cn("flex w-full items-center gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/45 sm:px-4", selected && "bg-primary/10")}><ProviderLogo provider={modelLogoProvider(model.id, model.provider)} fallback className="size-9 rounded-lg" /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-foreground">{model.name}</span><span className="mt-0.5 block truncate text-xs text-muted-foreground">{model.providerName}{role !== modelAvailabilityLabel(model.availability) && model.availability !== "ready" ? ` · ${modelAvailabilityLabel(model.availability)}` : ""}</span></span><span className="hidden text-xs text-muted-foreground md:block">{model.contextWindow ? `${Math.round(model.contextWindow / 1000)}k context` : "Context —"}</span><StatusBadge label={role} tone={role === "Default" ? "info" : role.startsWith("Fallback") ? "purple" : modelStatusTone(model.availability)} dot={false} /><ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" /></button>;
}

function ModelDeadline({ timestamp }: { timestamp: number }) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return null;
  return <time dateTime={date.toISOString()}>{date.toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
  })}</time>;
}

function ProviderCard({ provider, canManageSecrets, onManage, onBrowse }: {
  onBrowse: () => void;
  provider: ModelManagementProvider;
  canManageSecrets: boolean;
  onManage: (trigger: HTMLElement) => void;
}) {
  const cooling = provider.status === "unavailable" && provider.cooldownCount === provider.modelCount && provider.modelCount > 0;
  const tone = cooling ? "warning" : provider.status === "connected" ? "success" : provider.status === "needs-attention" ? "warning" : provider.status === "unavailable" ? "danger" : "muted";
  const status = cooling ? "Cooling down" : provider.status === "connected" ? "Connected" : provider.status === "needs-attention" ? "Needs attention" : provider.status === "not-connected" ? "Not connected" : provider.status === "unavailable" ? "Unavailable" : "Status unknown";
  const canConnect = provider.authMethods.length > 0 || provider.prepareOptions.length > 0;
  const accountNotice = provider.status !== "connected" && provider.profiles.some((profile) => profile.reasonCode === "setup_inactive")
    ? "Sign-in saved. Activation pending."
    : provider.status === "needs-attention" && provider.profiles.some((profile) => profile.reasonCode === "refresh_failed")
      ? "The saved session could not refresh." : null;
  const action = cooling || provider.customConnection ? "Manage" : provider.status === "connected" ? "Manage" : provider.status === "needs-attention" || provider.profiles.length ? "Reconnect" : "Connect";
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-background p-3.5">
      <div className="flex min-w-0 items-start gap-3">
        <ProviderLogo provider={provider.id} fallback className="size-11 rounded-xl" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold">{provider.name}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{provider.availableModelCount} ready {provider.availableModelCount === 1 ? "model" : "models"}</p>
        </div>
        <StatusBadge label={status} tone={tone} />
      </div>
      {provider.cooldownCount ? (
        <p className="text-xs leading-5 text-muted-foreground">
          {provider.cooldownCount} {provider.cooldownCount === 1 ? "model" : "models"} paused.
          {provider.nextCooldownAt ? <> Earliest retry <ModelDeadline timestamp={provider.nextCooldownAt} />.</> : null}
          {" "}Refresh to check availability.
        </p>
      ) : null}
      {provider.usageWindows?.length ? (
        <ul aria-label="Reported usage" className="space-y-2 border-t border-border pt-3 text-xs">
          {provider.usageWindows.map((window, index) => (
            <li key={index} className="min-w-0 break-words leading-5">
              <span className="font-medium">{window.label} · {window.usedPercent.toLocaleString()}% used</span>
              {window.resetAt ? <span className="block text-muted-foreground">Resets <ModelDeadline timestamp={window.resetAt} /></span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {accountNotice ? <p className="text-xs text-muted-foreground">{accountNotice}</p> : null}
      <div className="flex flex-wrap gap-2">
      {provider.availableModelCount > 0 && <Button size="sm" className="min-h-10" onClick={onBrowse}>View models</Button>}
      {canManageSecrets && (canConnect || provider.profiles.length || provider.customConnection) ? <Button variant="secondary" size="sm"
        aria-label={`${action} ${provider.name}`} className="min-h-10 self-start" onClick={(event) => onManage(event.currentTarget)}>
        {action}
      </Button> : null}
      </div>
    </article>
  );
}

const modelInspectorRailQuery = "(min-width: 80rem)";

function subscribeToModelInspectorViewport(onChange: () => void) {
  const media = window.matchMedia(modelInspectorRailQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function hasModelInspectorRail() {
  return window.matchMedia(modelInspectorRailQuery).matches;
}

function ModelInspector({ model, defaultModel, fallbackPosition, onClose, onReconnect, onUse }: { model: ModelManagementSnapshot["models"][number]; defaultModel: string | null; fallbackPosition: number; onClose: () => void; onReconnect?: () => void; onUse?: () => void }) {
  const showRail = useSyncExternalStore(subscribeToModelInspectorViewport, hasModelInspectorRail, () => true);
  const triggerRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef(false);
  const statusLabel = modelAvailabilityLabel(model.availability);
  const capabilities = [model.reasoning === true ? "Reasoning" : null, model.supportsTools === true ? "Tools" : null].filter(Boolean).join(" · ") || "OpenClaw did not report metadata";
  const details = (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <ProviderLogo provider={modelLogoProvider(model.id, model.provider)} fallback className="size-12 rounded-xl" />
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-foreground">{model.name}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{model.providerName}</p>
          <div className="mt-2"><StatusBadge label={statusLabel} tone={modelStatusTone(model.availability)} /></div>
        </div>
      </div>
      {onUse ? <Button className="min-h-11 w-full" onClick={onUse}>Use for this agent</Button> : null}
      {onReconnect ? <Button className="min-h-11 w-full" onClick={onReconnect}>Reconnect provider</Button> : null}
      <div className="rounded-xl border border-border bg-muted/25 px-3">
        <KeyValue label="Role" value={defaultModel?.toLowerCase() === model.id.toLowerCase() ? "Default" : fallbackPosition > 0 ? `Fallback ${fallbackPosition}` : statusLabel} />
        <KeyValue label="Context window" value={model.contextWindow ? `${model.contextWindow.toLocaleString()} tokens` : "—"} />
        <KeyValue label="Capabilities" value={capabilities} />
        <KeyValue label="Linked agents" value={String(model.linkedAgents)} />
      </div>
      {model.unavailableReason ? (
        <div className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs leading-5 text-amber-800 dark:text-amber-200">
          <CircleHelp className="mr-1 inline h-3.5 w-3.5" />{humanizeUnavailableReason(model.unavailableReason)}
          {model.availability === "cooldown" && model.unavailableUntil ? <> Retry after <ModelDeadline timestamp={model.unavailableUntil} />.</> : null}
        </div>
      ) : null}
      <details className="rounded-xl border border-border bg-muted/20 p-3">
        <summary className="cursor-pointer text-xs font-semibold text-foreground">Advanced details</summary>
        <div className="mt-3 space-y-2">
          <KeyValue label="Model ref" value={<span className="break-all font-mono text-[0.66rem]">{model.advanced.rawId}</span>} />
          <KeyValue label="Provider ID" value={<span className="font-mono text-[0.66rem]">{model.advanced.providerId}</span>} />
          <KeyValue label="Runtime route" value={model.advanced.runtimeRoute ?? "Not reported"} />
          <KeyValue label="Catalog tags" value={model.tags.length ? model.tags.join(", ") : "—"} />
        </div>
      </details>
    </div>
  );
  if (showRail) return <InspectorPanelFrame title="Model details" onClose={onClose}>{details}</InspectorPanelFrame>;

  return (
    <Dialog open onOpenChange={(open) => {
      if (!open) {
        restoreFocusRef.current = true;
        onClose();
      }
    }}>
      <DialogContent
        className="max-h-[85vh] w-[calc(100%_-_2rem)] supports-[height:100dvh]:max-h-[85dvh] overflow-y-auto overscroll-contain"
        aria-describedby={undefined}
        onOpenAutoFocus={() => {
          triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (restoreFocusRef.current) triggerRef.current?.focus();
        }}
      >
        <DialogTitle className="pr-10">Model details</DialogTitle>
        {details}
      </DialogContent>
    </Dialog>
  );
}

function buildFallbackProviders(models: Array<{ provider: string; providerName: string; available: boolean | null }>): ModelManagementProvider[] {
  return [...new Set(models.map((model) => model.provider).filter(Boolean))].map((id) => { const rows = models.filter((model) => model.provider === id); return { id, name: rows[0]?.providerName || id, status: rows.some((model) => model.available === true) ? "connected" : "unknown", authMethods: [], prepareOptions: [], profiles: [], modelCount: rows.length, availableModelCount: rows.filter((model) => model.available === true).length, local: id === "ollama", source: "openclaw", setupAvailable: false, canLogout: false, presentation: {} }; });
}

function modelStatusTone(availability: ModelManagementSnapshot["models"][number]["availability"]) {
  switch (availability) {
    case "ready": return "success";
    case "needs-auth":
    case "cooldown": return "warning";
    case "auth-failed":
    case "unavailable": return "danger";
    default: return "muted";
  }
}

function modelAvailabilityLabel(availability: ModelManagementSnapshot["models"][number]["availability"]) {
  switch (availability) {
    case "ready": return "Ready";
    case "needs-auth": return "Needs authentication";
    case "auth-failed": return "Authentication failed";
    case "cooldown": return "Cooling down";
    case "unavailable": return "Unavailable";
    default: return "Status unknown";
  }
}

function modelLabel(id: string | null, models: Array<{ id: string; name: string }>) { return id ? models.find((model) => model.id.toLowerCase() === id.toLowerCase())?.name || humanizeModelId(id) : "Not configured"; }
function providerLabel(id: string | null, models: Array<{ id: string; providerName: string }>) { return id ? models.find((model) => model.id.toLowerCase() === id.toLowerCase())?.providerName || formatModelProviderLabel(id.split("/", 1)[0] || "unknown") : "No provider"; }
function moveItem<T>(items: T[], from: number, to: number) { if (to < 0 || to >= items.length) return items; const next = [...items]; const [item] = next.splice(from, 1); if (item !== undefined) next.splice(to, 0, item); return next; }
function humanizeUnavailableReason(reason: string) { if (reason === "missing-auth") return "This provider needs a connection before the model can be used."; if (reason === "auth-failed") return "This provider connection needs attention."; if (reason === "cooldown") return "OpenClaw paused this model. Refresh to check availability."; return "OpenClaw reported that this model is unavailable."; }
function humanizeModelId(id: string) { return (id.split("/").at(-1) || id).replace(/[-_]+/g, " ").replace(/\b\w/g, (character) => character.toUpperCase()); }
