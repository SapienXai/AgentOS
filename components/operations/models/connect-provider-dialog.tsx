"use client";

import { PikoLoader } from "@/components/ui/piko-loader";

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Copy, KeyRound, Link2, LoaderCircle, Plus, Settings2, X } from "lucide-react";

import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { ProviderLogo } from "@/components/mission-control/provider-logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/sonner";
import {
  answerForModelSetupWizardStep,
  initialModelSetupWizardValue,
  resolveModelSetupSignInUrl,
  toggleModelSetupWizardSelection,
  wizardStateFromResult,
  type ModelSetupWizardResult,
  type ModelSetupWizardState,
  type ModelSetupWizardStep
} from "@/lib/openclaw/domains/model-setup-wizard";
import { presentModelProviderSetupHint, type ModelManagementProvider } from "@/lib/openclaw/domains/model-management";
import { chatGptAccountAnswer, matchesChatGptCallback, validateOpenClawSiwcAuthorizationUrl } from "@/lib/openclaw/siwc-onboarding";
import { isTauriDesktopRuntime, openExternalAuthUrl } from "@/lib/desktop/open-external-auth-url";
import { cn } from "@/lib/utils";

const chatGptChoice = "openai-token-sharing";

function chatGptUrl(step?: ModelSetupWizardStep) {
  return step?.externalUrl ? validateOpenClawSiwcAuthorizationUrl(step.externalUrl) : null;
}

function needsCallbackHandoff() {
  return !isTauriDesktopRuntime() && (window.matchMedia("(max-width: 767px), (pointer: coarse)").matches ||
    !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname));
}

type ActiveWizard = {
  manualCallback?: boolean;
  sessionId: string;
  authChoice: string;
  flow: "auth" | "prepare" | "activation";
  state: ModelSetupWizardState;
};

type CustomRemovalImpact = {
  blockedReason?: string | null;
  modelCount: number;
  employeeCount: number;
  defaultModelAffected: boolean;
  replacementModel?: string | null;
};

type ActionResponse = { error?: string; sessionId?: string; wizard?: ModelSetupWizardResult; impact?: CustomRemovalImpact };

function providerActionTitle(action: unknown) {
  switch (action) {
    case "start-auth": return "Starting sign-in";
    case "start-prepare": return "Preparing model";
    case "start-activation": return "Activating connection";
    case "wizard-cancel": return "Cancelling setup";
    case "logout": return "Disconnecting account";
    case "inspect-custom-provider-removal": return "Checking affected models";
    case "remove-custom-provider": return "Removing provider";
    default: return "Updating provider connection";
  }
}

async function requestProviderAction(body: Record<string, unknown>) {
  const response = await fetch("/api/models/management", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const payload = (await response.json().catch(() => null)) as ActionResponse | null;
  if (!response.ok || !payload) throw new Error(payload?.error || "OpenClaw could not complete provider setup.");
  return payload;
}

export function ConnectProviderDialog({
  open,
  providers,
  onOpenChange,
  onComplete,
  surfaceTheme = "dark",
  canManageSecrets = true,
  initialProviderId,
  agentId,
  agentName,
  onBrowse,
  onCloseAutoFocus,
  affectedModels = []
}: {
  open: boolean;
  providers: ModelManagementProvider[];
  onOpenChange: (open: boolean) => void;
  onComplete: (modelRef?: string) => Promise<boolean | undefined>;
  surfaceTheme?: "dark" | "light";
  canManageSecrets?: boolean;
  initialProviderId?: string;
  agentId?: string;
  agentName?: string;
  onBrowse?: (provider: string) => void;
  onCloseAutoFocus?: (event: Event) => void;
  affectedModels?: Array<{ name: string; provider: string; linkedAgents: number; isDefault: boolean; isFallback: boolean }>;
}) {
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(initialProviderId && initialProviderId !== "custom" ? initialProviderId : null);
  const [authChoice, setAuthChoice] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [pendingTitle, setPendingTitle] = useState<string | null>(null);
  const busy = pendingTitle !== null;
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wizard, setWizard] = useState<ActiveWizard | null>(null);
  const pendingTab = useRef<Window | null>(null);
  const closePendingTab = () => {
    pendingTab.current?.close();
    pendingTab.current = null;
  };
  const wizardSessionRef = useRef<string | null>(null);
  const wizardGenerationRef = useRef(0);
  const [wizardValue, setWizardValue] = useState<unknown>("");
  const [advanced, setAdvanced] = useState(initialProviderId === "custom");
  const [disconnectTarget, setDisconnectTarget] = useState<{ profileId?: string } | null>(null);
  const [providerSearch, setProviderSearch] = useState("");
  const [removalImpact, setRemovalImpact] = useState<CustomRemovalImpact | null>(null);
  const [customProviderId, setCustomProviderId] = useState("");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customApiKey, setCustomApiKey] = useState("");
  const [customModelId, setCustomModelId] = useState("");

  const selectedProvider = providers.find((provider) => provider.id === selectedProviderId) ?? null;
  const { selectableProviders, unavailable } = useMemo(() => {
    const matching = providers.filter(provider =>
      (provider.name + " " + provider.id).toLowerCase().includes(providerSearch.trim().toLowerCase()));
    const selectableProviders = matching.filter(provider => provider.customConnection || provider.profiles.length ||
      provider.prepareOptions.length || provider.authMethods.some(method => method.kind !== "other"));
    const unavailable = matching.filter(provider => !selectableProviders.includes(provider));
    return { selectableProviders, unavailable };
  }, [providers, providerSearch]);

  useEffect(() => {
    if (!open) {
      closePendingTab();
      setSelectedProviderId(null);
      setAuthChoice(null);
      setApiKey("");
      setPendingTitle(null);
      setRecoveryNotice(null);
      setError(null);
      setWizard(null);
      setWizardValue("");
      wizardSessionRef.current = null;
      wizardGenerationRef.current += 1;
      setAdvanced(false);
      setDisconnectTarget(null);
      setRemovalImpact(null);
      setProviderSearch("");
    }
  }, [open]);

  useEffect(() => () => {
    closePendingTab();
    const sessionId = wizardSessionRef.current;
    wizardGenerationRef.current += 1;
    wizardSessionRef.current = null;
    if (sessionId) {
      void requestProviderAction({ action: "wizard-cancel", sessionId }).catch(() => undefined);
    }
  }, []);

  const runAction = async (body: Record<string, unknown>) => {
    const generation = wizardGenerationRef.current;
    setPendingTitle(providerActionTitle(body.action));
    setRecoveryNotice(null);
    setError(null);
    try {
      return await requestProviderAction(body);
    } catch (cause) {
      if (wizardGenerationRef.current === generation) {
        setError(cause instanceof Error ? cause.message : "OpenClaw could not complete provider setup.");
      }
      throw cause;
    } finally {
      if (wizardGenerationRef.current === generation) setPendingTitle(null);
    }
  };

  const checkModels = async (modelRef?: string) => {
    const generation = wizardGenerationRef.current;
    setPendingTitle("Checking available models");
    try {
      return await onComplete(modelRef);
    } finally {
      if (wizardGenerationRef.current === generation) setPendingTitle(null);
    }
  };

  const finishSuccessfulWizard = async (active: ActiveWizard, state: Extract<ModelSetupWizardState, { phase: "done" }>) => {
    if (wizardSessionRef.current !== active.sessionId) return;
    if (!state.ready && active.flow === "auth") {
      await checkModels();
      if (wizardSessionRef.current !== active.sessionId) return;
      wizardSessionRef.current = null;
      setWizard(null);
      setError("OpenClaw finished sign-in without confirming a model. Check the saved account and available models below.");
      return;
    }
    if (!state.ready) {
      setWizard({ ...active, state: { phase: "error", message: active.flow === "prepare" ? "OpenClaw prepared this model, but live activation has not completed." : "OpenClaw did not verify this provider connection yet." } });
      return;
    }
    const modelReady = await checkModels(state.modelActivation?.modelRef);
    if (wizardSessionRef.current !== active.sessionId) return;
    if (state.gatewayRestartRequired) {
      wizardSessionRef.current = null;
      toast.info("Connection saved.", { description: "OpenClaw needs to restart before this model is ready." });
      return;
    }
    wizardSessionRef.current = null;
    if (modelReady === true) {
      toast.success("Provider connected.", { description: "OpenClaw reports this model is ready." });
    } else {
      toast.info("Sign-in saved.", { description: modelReady === false ?
        "OpenClaw still reports this model as unavailable." : "Model availability could not be verified." });
    }
    if (selectedProvider && onBrowse) onBrowse(selectedProvider.id);
    else onOpenChange(false);
  };

  const applyWizardResult = async (active: ActiveWizard, result: ModelSetupWizardResult) => {
    if (wizardSessionRef.current !== active.sessionId) return;
    if (result.credentialRecovery) {
      const refreshed = await checkModels().then(() => true, () => false);
      if (wizardSessionRef.current !== active.sessionId) return;
      wizardSessionRef.current = null;
      setWizard(null);
      setWizardValue("");
      setRecoveryNotice(refreshed ? result.error ?? null : "Your sign-in is saved. Refresh Models to check the connection.");
      return;
    }
    const nextState = wizardStateFromResult(active.authChoice, result);
    const nextActive = { ...active, state: nextState };
    setWizard(nextActive);
    setWizardValue(nextState.phase === "step" && nextState.step ? initialModelSetupWizardValue(nextState.step) : "");

    if (nextState.phase !== "done") return;
    if (active.flow === "prepare") {
      if (!nextState.preparedModelRef) {
        setWizard({ ...nextActive, state: { phase: "error", message: "OpenClaw finished preparation without returning a model reference." } });
        return;
      }
      if (nextState.ready) {
        await finishSuccessfulWizard(nextActive, nextState);
        return;
      }
      const payload = await runAction({
        action: "start-activation",
        kind: `provider-auto:${encodeURIComponent(active.authChoice)}`,
        modelRef: nextState.preparedModelRef,
        ...(agentId ? { agentId } : {})
      });
      if (wizardSessionRef.current !== active.sessionId) {
        if (payload.sessionId) {
          await requestProviderAction({ action: "wizard-cancel", sessionId: payload.sessionId }).catch(() => undefined);
        }
        return;
      }
      if (!payload.sessionId || !payload.wizard) {
        setWizard({ ...nextActive, state: { phase: "error", message: "OpenClaw prepared the model, but activation could not be started." } });
        return;
      }
      wizardSessionRef.current = payload.sessionId;
      await applyWizardResult(
        { sessionId: payload.sessionId, authChoice: active.authChoice, flow: "activation", state: { phase: "starting", authChoice: active.authChoice } },
        payload.wizard
      );
      return;
    }
    await finishSuccessfulWizard(nextActive, nextState);
  };

  const startWizard = async (flow: ActiveWizard["flow"], body: Record<string, unknown>, choice: string, chatGpt?: { profileId?: string }) => {
    const generation = ++wizardGenerationRef.current;
    const manualCallback = Boolean(chatGpt && needsCallbackHandoff());
    try {
      if (chatGpt && !manualCallback && !isTauriDesktopRuntime()) {
        const tab = window.open("/onboarding/chatgpt", "_blank");
        if (tab) tab.opener = null;
        pendingTab.current = tab;
      }
      const payload = await runAction({ ...body, ...(agentId ? { agentId } : {}) });
      if (wizardGenerationRef.current !== generation) {
        if (payload.sessionId) {
          await requestProviderAction({ action: "wizard-cancel", sessionId: payload.sessionId }).catch(() => undefined);
        }
        return;
      }
      if (!payload.sessionId || !payload.wizard) {
        setError("OpenClaw did not return a provider setup session.");
        return;
      }
      wizardSessionRef.current = payload.sessionId;
      const sessionId = payload.sessionId;
      let result = payload.wizard;
      const step = result.step;
      const answer = chatGpt && step && !result.done && !result.error
        ? chatGptAccountAnswer(step, chatGpt.profileId) : undefined;
      if (answer) {
        const next = await runAction({ action: "wizard-next", sessionId, answer });
        if (wizardSessionRef.current !== sessionId) return;
        if (!next.wizard) throw new Error("Missing wizard step");
        result = next.wizard;
      }
      const url = chatGpt && !result.done && !result.error && result.step?.type === "note"
        ? chatGptUrl(result.step) : null;
      if (url) {
        try {
          if (isTauriDesktopRuntime()) await openExternalAuthUrl(url);
          else if (pendingTab.current && !pendingTab.current.closed) {
            pendingTab.current.location.replace(url);
            pendingTab.current = null;
          }
        } catch {
          // The validated link remains available in the dialog.
        }
      }
      await applyWizardResult(
        { sessionId, manualCallback, authChoice: choice, flow, state: { phase: "starting", authChoice: choice } },
        result
      );
    } catch {
      if (chatGpt && wizardGenerationRef.current === generation && wizardSessionRef.current) {
        const sessionId = wizardSessionRef.current;
        wizardSessionRef.current = null;
        void requestProviderAction({ action: "wizard-cancel", sessionId }).catch(() => undefined);
        setError(previous => previous || "Could not start sign-in. Try again.");
      }
    } finally {
      if (wizardGenerationRef.current === generation) closePendingTab();
    }
  };

  const startChatGpt = (profileId?: string) => {
    setApiKey("");
    setAuthChoice(null);
    void startWizard("auth", { action: "start-auth", authChoice: chatGptChoice }, chatGptChoice, { profileId });
  };

  const connectWithApiKey = async () => {
    if (!selectedProvider || !authChoice || !apiKey.trim()) return;
    await startWizard("activation", { action: "start-activation", kind: "api-key", authChoice, apiKey }, authChoice);
    setApiKey("");
  };

  const startInteractiveAuth = async () => {
    if (!selectedProvider || !authChoice) return;
    await startWizard("auth", { action: "start-auth", authChoice }, authChoice);
  };

  const startPrepare = async (option: ModelManagementProvider["prepareOptions"][number]) => {
    await startWizard("prepare", { action: "start-prepare", authChoice: option.id }, option.id);
  };

  const advanceWizard = async (answer?: { stepId: string; value?: unknown }) => {
    if (!wizard || wizard.state.phase !== "step" || !wizard.state.step) return;
    const active = wizard;
    if (wizardSessionRef.current !== active.sessionId) return;
    try {
      const payload = await runAction({ action: "wizard-next", sessionId: active.sessionId, ...(answer ? { answer } : {}) });
      if (wizardSessionRef.current !== active.sessionId) return;
      if (!payload.wizard) {
        setError("OpenClaw did not return the next provider setup state.");
        return;
      }
      await applyWizardResult(active, payload.wizard);
    } catch {
      // The actionable error remains visible inside the dialog.
    }
  };

  const cancelWizard = async () => {
    const sessionId = wizardSessionRef.current;
    wizardGenerationRef.current += 1;
    wizardSessionRef.current = null;
    setWizard(null);
    setWizardValue("");
    if (sessionId) {
      await runAction({ action: "wizard-cancel", sessionId }).catch(() => undefined);
    } else {
      setPendingTitle(null);
      setRecoveryNotice(null);
      setError(null);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      closePendingTab();
      if (wizard && wizard.state.phase !== "done") {
        void cancelWizard();
      } else {
        wizardGenerationRef.current += 1;
        wizardSessionRef.current = null;
        setWizard(null);
      }
    }
    onOpenChange(nextOpen);
  };

  const disconnect = async () => {
    if (!selectedProvider || !disconnectTarget) return;
    try {
      await runAction({
        action: "logout",
        provider: selectedProvider.id,
        ...(agentId ? { agentId } : {}),
        ...(disconnectTarget.profileId ? { profileIds: [disconnectTarget.profileId] } : {})
      });
      toast.success(disconnectTarget.profileId ? "Account disconnected." : `${selectedProvider.name} disconnected.`);
      setDisconnectTarget(null);
      await checkModels();
    } catch {
      // Keep the failure next to the confirmation action.
    }
  };

  const saveCustomConnection = async (action: Record<string, unknown>, success: string) => {
    if (!selectedProvider?.customConnection) return false;
    try {
      await runAction({ ...action, provider: selectedProvider.id });
      toast.success(success);
      await checkModels();
      return true;
    } catch {
      return false;
    }
  };

  const reviewCustomRemoval = async () => {
    if (!selectedProvider?.customConnection) return;
    try {
      const { impact } = await runAction({ action: "inspect-custom-provider-removal", provider: selectedProvider.id });
      if (impact) setRemovalImpact(impact);
      else setError("OpenClaw did not return a removal preview.");
    } catch {
      // The error is visible alongside the provider controls.
    }
  };

  const saveCustomProvider = async () => {
    if (!customProviderId.trim() || !customBaseUrl.trim() || !customApiKey.trim()) return;
    try {
      await runAction({
        action: "create-custom-provider",
        providerId: customProviderId,
        baseUrl: customBaseUrl,
        apiKey: customApiKey,
        models: customModelId.trim() ? [{ id: customModelId.trim() }] : undefined
      });
      setCustomApiKey("");
      toast.success("Custom provider saved.", { description: "OpenClaw will include it in the model catalog." });
      await checkModels();
      onOpenChange(false);
    } catch {
      // The actionable error remains visible inside the dialog.
    }
  };

  const isLight = surfaceTheme === "light";
  const providerImpact = affectedModels.filter((model) => model.provider === selectedProvider?.id);
  const defaultImpact = providerImpact.find((model) => model.isDefault);
  const fallbackImpact = providerImpact.filter((model) => model.isFallback).length;
  const activeStep = wizard?.state.phase === "step" && wizard.state.step ? wizard.state.step : undefined;

  const signInUrl = wizard?.authChoice === chatGptChoice && wizard.flow === "auth" &&
    activeStep?.executor !== "gateway" && (activeStep?.type === "note" || activeStep?.type === "text") ? chatGptUrl(activeStep) : null;

  const state = wizard?.state;
  const preparing = state?.phase === "starting" || state?.phase === "progressing" ||
    (state?.phase === "step" && (state.busy || state.step?.type === "progress"));

  return (
    <MissionControlDialogShell open={open} onOpenChange={handleOpenChange}
      onCloseAutoFocus={onCloseAutoFocus} variant="quiet" surfaceTheme={surfaceTheme}
      contentClassName="sm:w-[min(90vw,660px)]" bodyClassName="p-4 sm:p-5"
      title={removalImpact ? "Remove custom provider" : disconnectTarget ? "Disconnect credential" : "Connect a provider"}
      description={agentName ? `Connection for ${agentName}` : "Connections are managed by OpenClaw."}
      footer={wizard ? (
        <>
          <span className="text-xs text-muted-foreground">Credentials stay in OpenClaw.</span>
          <Button type="button" variant="secondary" size="sm" className="min-h-10" onClick={() => void cancelWizard()}>
            <X aria-hidden="true" className="mr-1.5 size-3.5" />Cancel
          </Button>
        </>
      ) : null}>
          <PikoLoader
            open={open && !signInUrl && (busy || (preparing && !error))}
            title={pendingTitle ?? (activeStep?.deviceCode ? "Waiting for sign-in" : "Preparing provider setup")}
            description={activeStep?.deviceCode ? "Finish sign-in with the displayed code." : "Waiting for OpenClaw."}
          />
          {recoveryNotice && selectedProvider?.id === "openai" ? (
            <p role="status" className="mb-3 rounded-xl border border-border bg-muted p-3 text-sm">{recoveryNotice}</p>
          ) : null}
          {removalImpact && selectedProvider ? (
            <div className="space-y-4">
              <div>
                <h3 className="text-lg font-semibold">Remove {selectedProvider.name}?</h3>
                <p className="mt-1 text-sm text-muted-foreground">OpenClaw will remove this provider and {removalImpact.modelCount} configured models.</p>
              </div>
              {removalImpact.defaultModelAffected || removalImpact.employeeCount ? (
                <p className="rounded-xl border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
                  {removalImpact.defaultModelAffected ? "The default model is affected. " : ""}
                  {removalImpact.employeeCount ? `${removalImpact.employeeCount} employees are affected. ` : ""}
                  {removalImpact.replacementModel ? `Replacement model: ${removalImpact.replacementModel}` : ""}
                </p>
              ) : null}
              {error || removalImpact.blockedReason ? <ErrorNotice message={error || removalImpact.blockedReason || ""} /> : null}
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" onClick={() => { setError(null); setRemovalImpact(null); }} disabled={busy}>Back</Button>
                <Button type="button" variant="destructive" disabled={busy || Boolean(removalImpact.blockedReason)} onClick={async () => {
                  if (await saveCustomConnection({ action: "remove-custom-provider", confirmed: true }, "Provider removed.")) {
                    setRemovalImpact(null);
                    setSelectedProviderId(null);
                  }
                }}>{busy ? "Removing…" : "Remove provider"}</Button>
              </div>
            </div>
          ) : disconnectTarget && selectedProvider ? (
            <div className="space-y-4">
              <div>
                <h3 className="text-lg font-semibold">Disconnect {disconnectTarget.profileId ? "this account" : selectedProvider.name}?</h3>
                <p className="mt-1 text-sm text-muted-foreground">OpenClaw will remove the selected credential.</p>
              </div>
              {defaultImpact || fallbackImpact || providerImpact.some((model) => model.linkedAgents > 0) ? (
                <div className="space-y-1 rounded-xl border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
                  {defaultImpact ? <p>{defaultImpact.name} is the default model.</p> : null}
                  {fallbackImpact ? <p>{fallbackImpact} fallback models use this provider.</p> : null}
                  {providerImpact.some((model) => model.linkedAgents > 0) ? <p>Employees use models from this provider.</p> : null}
                </div>
              ) : null}
              {error ? <ErrorNotice message={error} /> : null}
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" onClick={() => { setError(null); setDisconnectTarget(null); }} disabled={busy}>Back</Button>
                <Button type="button" variant="destructive" onClick={() => void disconnect()} disabled={busy}>{busy ? "Disconnecting…" : "Disconnect"}</Button>
              </div>
            </div>
          ) : signInUrl && activeStep && wizard?.state.phase === "step" ? (
            <ChatGptHandoff key={wizard.sessionId} manualCallback={wizard.manualCallback} url={signInUrl} step={activeStep} busy={busy}
              error={error || wizard.state.validationError} advance={advanceWizard} />
          ) : wizard ? <WizardStepView busy={busy} error={error} providerId={selectedProvider?.id} hasDeviceCodeLogin={selectedProvider?.authMethods.some((method) => method.kind === "device-code") ?? false} state={wizard.state} value={wizardValue} onValueChange={setWizardValue} onBack={() => void cancelWizard()} onAnswer={(value, includeValue = true) => { if (!activeStep) return; if (activeStep.executor === "gateway") { void advanceWizard(); return; } const normalized = answerForModelSetupWizardStep(activeStep, value); void advanceWizard({ stepId: activeStep.id, ...(includeValue ? { value: normalized } : {}) }); }} /> : advanced ? <CustomProviderForm busy={busy} providerId={customProviderId} baseUrl={customBaseUrl} apiKey={customApiKey} modelId={customModelId} onChange={{ setProviderId: setCustomProviderId, setBaseUrl: setCustomBaseUrl, setApiKey: setCustomApiKey, setModelId: setCustomModelId }} onSave={() => void saveCustomProvider()} onBack={() => setAdvanced(false)} /> : selectedProvider ? <ProviderAuthChooser provider={selectedProvider} busy={busy} authChoice={authChoice} apiKey={apiKey} error={error} onBack={() => { setSelectedProviderId(null); setAuthChoice(null); setError(null); setRecoveryNotice(null); }} onAuthChoice={setAuthChoice} onApiKey={setApiKey} onConnectApiKey={() => void connectWithApiKey()} onStartChatGpt={startChatGpt} onStartInteractive={() => void startInteractiveAuth()} onStartPrepare={(option) => void startPrepare(option)} onDisconnect={(profileId) => { setError(null); setDisconnectTarget({ profileId }); }}
            onSaveCustom={saveCustomConnection} onReviewRemoval={() => void reviewCustomRemoval()}
            onBrowse={onBrowse} onResumeSignIn={(profileId) => void startWizard("activation", { action: "resume-chatgpt-sign-in", profileId }, "openai-token-sharing")} /> : <div className="space-y-4">
            {error ? <ErrorNotice message={error} /> : null}
            {!canManageSecrets ? <p className="rounded-xl border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">You can view provider availability, but an owner must manage provider credentials.</p> : null}
            {initialProviderId && initialProviderId !== "custom" && !selectedProvider && !providers.some((provider) => provider.id === initialProviderId)
              ? <p className="text-sm text-muted-foreground">OpenClaw did not report setup for this provider.</p>
              : null}
            <Input type="search" aria-label="Search providers" placeholder="Search providers" value={providerSearch} onChange={(event) => setProviderSearch(event.target.value)} className="min-h-11 text-base sm:text-sm" />
            <div className="grid gap-2 sm:grid-cols-2">{selectableProviders.map((provider) => <button key={provider.id} type="button" disabled={!canManageSecrets} onClick={() => setSelectedProviderId(provider.id)} className={cn("flex min-h-20 items-center gap-3 rounded-2xl border px-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60", isLight ? "border-border bg-background hover:border-primary/50 hover:bg-primary/5" : "border-white/10 bg-white/[0.03] hover:border-violet-300/40 hover:bg-violet-400/10")}><ProviderLogo provider={provider.id} fallback className="size-10 rounded-xl" /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{provider.name}</span><span className="mt-1 block text-xs text-muted-foreground">{provider.status === "connected" ? "Connected · manage account" : provider.authMethods.length || provider.prepareOptions.length ? "Choose a setup method" : "Setup unavailable"}</span></span><ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" /></button>)}</div>
            {unavailable.length > 0 && (
              <details className="rounded-xl border p-3 text-sm">
                <summary className="cursor-pointer py-2 font-medium">No connection method available ({unavailable.length})</summary>
                <p className="py-2 text-muted-foreground">OpenClaw has not reported a supported sign-in method.</p>
                <ul className="grid grid-cols-2 gap-2">{unavailable.map(provider => <li key={provider.id}>{provider.name}</li>)}</ul>
              </details>
            )}
            {selectableProviders.length === 0 ? <p className="rounded-2xl border border-dashed border-border p-5 text-sm text-muted-foreground">{providerSearch ? "No matching providers." : "OpenClaw has not reported any connection methods."}</p> : null}
            <button type="button" disabled={!canManageSecrets} onClick={() => setAdvanced(true)} className="flex min-h-11 w-full items-center gap-3 rounded-xl border border-dashed border-border px-3 text-left text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"><Settings2 className="h-4 w-4" /><span className="flex-1"><span className="block font-medium text-foreground">Advanced: custom provider</span><span className="text-xs">Connect an OpenAI-compatible endpoint configured in OpenClaw.</span></span><ChevronRight className="h-4 w-4" /></button>
          </div>}
    </MissionControlDialogShell>
  );
}

function ProviderAuthChooser({ provider, busy, authChoice, apiKey, error, onBack, onAuthChoice, onApiKey, onConnectApiKey, onStartChatGpt, onStartInteractive, onStartPrepare, onDisconnect, onSaveCustom, onReviewRemoval, onBrowse, onResumeSignIn }: { provider: ModelManagementProvider; busy: boolean; authChoice: string | null; apiKey: string; error: string | null; onBack: () => void; onAuthChoice: (value: string) => void; onApiKey: (value: string) => void; onConnectApiKey: () => void; onStartChatGpt: (profileId?: string) => void; onStartInteractive: () => void; onStartPrepare: (option: ModelManagementProvider["prepareOptions"][number]) => void; onDisconnect: (profileId?: string) => void;
  onSaveCustom: (action: Record<string, unknown>, message: string) => Promise<boolean>;
  onReviewRemoval: () => void;
  onBrowse?: (provider: string) => void;
  onResumeSignIn: (profileId: string) => void;
}) {
  const chatGpt = provider.id === "openai" && provider.authMethods.some(method =>
    method.id === chatGptChoice && method.kind !== "other");
  const methods = provider.authMethods.filter(method => !chatGpt || method.id !== chatGptChoice);
  const hasRegistration = provider.profiles.some(profile => profile.id.startsWith("openai:token-sharing:"));
  const failedRegistration = provider.profiles.some(profile =>
    profile.id.startsWith("openai:token-sharing:") && profile.reasonCode === "refresh_failed");
  const showModels = provider.availableModelCount > 0 || provider.status === "connected" ||
    provider.profiles.some(profile => profile.status === "ok" && !profile.reasonCode);
  const selectedMethod = provider.authMethods.find((method) => method.id === authChoice);
  return <div className="space-y-5"><button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" />All providers</button><div className="flex items-center gap-3">
    <ProviderLogo provider={provider.id} fallback className="size-11 rounded-xl" />
    <h3 className="text-xl font-semibold">{provider.name}</h3>
  </div>
  {showModels && onBrowse && <Button type="button" className="w-full" disabled={busy} onClick={() => onBrowse(provider.id)}>
    View {provider.name} models <ChevronRight className="ml-2 size-4" aria-hidden="true" />
  </Button>}
  {chatGpt && <div className="space-y-2">
    <Button type="button" variant={showModels ? "secondary" : "default"} className="w-full" disabled={busy} onClick={() => onStartChatGpt()}>
      {busy ? <LoaderCircle className="mr-2 size-4 animate-spin" /> : <Link2 className="mr-2 size-4" />}
      {failedRegistration ? "Start a new ChatGPT sign-in" : hasRegistration || showModels ? "Use another ChatGPT account" : "Sign in with ChatGPT"}
      <span className="sr-only"> (opens in a new tab)</span>
    </Button>
    <p className="text-xs text-muted-foreground">{failedRegistration ? "A saved connection failed to refresh. A new sign-in works with the same or a different account and keeps your saved connections." : "Use your ChatGPT plan for eligible Responses API requests. Sign in on the computer running OpenClaw."}</p>
  </div>}
  {provider.id === "openai" && (chatGpt || provider.profiles.some(profile => profile.reasonCode === "setup_inactive")) && (
    <p className="text-xs text-muted-foreground">If saved credentials are inaccessible, AgentOS may restart an idle local Gateway and check the current connection.</p>
  )}
  {provider.profiles.length ? <div className="space-y-2 rounded-xl border border-border p-3">
    <p className="text-sm font-semibold">Saved accounts</p>
    {provider.profiles.map((profile) => <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs" key={profile.id}>
      <div className="min-w-0"><span className="block truncate font-medium">{profile.id.startsWith("openai:token-sharing:") ? `ChatGPT · …${profile.id.slice(-6)}` : profile.id.startsWith("openai:setup-") ? `OpenAI · …${profile.id.slice(-6)}` : profile.id}</span><span className="text-muted-foreground">{profile.reasonCode === "setup_inactive" ? "Sign-in saved · activation pending" : profile.reasonCode === "refresh_failed" ? "Session refresh failed" : profile.status === "ok" ? "Signed in" : profile.status}</span></div>
      {chatGpt && profile.reasonCode !== "refresh_failed" && profile.id.startsWith("openai:token-sharing:") &&
        <Button type="button" size="sm" disabled={busy} onClick={() => onStartChatGpt(profile.id)}>
          Reconnect ChatGPT<span className="sr-only"> (opens in a new tab)</span>
        </Button>}
      {provider.id === "openai" && profile.reasonCode === "setup_inactive" && profile.id.startsWith("openai:setup-") ?
        <Button type="button" size="sm" onClick={() => onResumeSignIn(profile.id)} disabled={busy}>Activate sign-in</Button> : null}
      {profile.logoutSupported ? <Button type="button" variant="ghost" size="sm" onClick={() => onDisconnect(profile.id)} disabled={busy}>Disconnect</Button> : null}
    </div>)}
    {provider.canLogout && provider.profiles.length > 1 ? <Button type="button" variant="ghost" size="sm" onClick={() => onDisconnect()} disabled={busy}>Disconnect all accounts</Button> : null}
  </div> : null}
  {error ? <ErrorNotice message={error} /> : null}
  {provider.customConnection ? <CustomConnectionSettings key={provider.id} connection={provider.customConnection} busy={busy} onSave={onSaveCustom} onReviewRemoval={onReviewRemoval} /> : null}
  {!provider.customConnection && !provider.authMethods.length && !provider.prepareOptions.length ? <p className="text-sm text-muted-foreground">OpenClaw has not reported a connection method for this provider.</p> : null}{provider.prepareOptions.length ? <div className="space-y-2"><p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Provider setup</p>{provider.prepareOptions.map((option) => <button key={option.id} type="button" disabled={busy} onClick={() => onStartPrepare(option)} className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-border bg-background px-3 text-left hover:bg-accent disabled:opacity-60"><Settings2 className="h-4 w-4 shrink-0 text-primary" /><span className="min-w-0 flex-1"><span className="block text-sm font-medium">{option.actionLabel || option.label}</span>{presentModelProviderSetupHint(option.hint) ? <span className="mt-0.5 block text-xs text-muted-foreground">{presentModelProviderSetupHint(option.hint)}</span> : null}</span><ChevronRight className="h-4 w-4 text-muted-foreground" /></button>)}</div> : null}{methods.length ? <div className="space-y-2"><p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Authentication</p>{methods.map((method) => <button key={method.id} type="button" disabled={method.kind === "other" || busy} onClick={() => onAuthChoice(method.id)} className={cn("flex min-h-14 w-full items-center gap-3 rounded-xl border px-3 text-left disabled:cursor-not-allowed disabled:opacity-60", authChoice === method.id ? "border-primary bg-primary/10" : "border-border bg-background hover:bg-accent")}>{method.kind === "api-key" ? <KeyRound className="h-4 w-4 text-primary" /> : <Link2 className="h-4 w-4 text-primary" />}<span className="min-w-0 flex-1"><span className="block text-sm font-medium">{method.label}</span><span className="text-xs text-muted-foreground">{presentModelProviderSetupHint(method.hint) || (method.kind === "api-key" ? "Stored and validated by OpenClaw" : method.kind === "device-code" ? "Continue with OpenClaw device sign-in" : method.kind === "other" ? "Managed by OpenClaw" : "Continue with OpenClaw")}</span></span>{authChoice === method.id ? <Check className="h-4 w-4 text-primary" /> : null}</button>)}</div> : null}{selectedMethod?.kind === "api-key" ? <div className="space-y-3 rounded-2xl border border-border bg-muted/30 p-4"><Label htmlFor="provider-api-key">API key or token</Label><Input id="provider-api-key" type="password" autoComplete="new-password" value={apiKey} onChange={(event) => onApiKey(event.target.value)} placeholder="Paste your credential" onKeyDown={(event) => { if (event.key === "Enter") onConnectApiKey(); }} /><Button type="button" className="w-full" disabled={busy || !apiKey.trim()} onClick={onConnectApiKey}>{busy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <Check className="mr-2 h-4 w-4" />}{busy ? "Connecting..." : "Connect provider"}</Button></div> : selectedMethod && selectedMethod.kind !== "other" ? <Button type="button" className="w-full" disabled={busy} onClick={onStartInteractive}>{busy ? <LoaderCircle className="mr-2 h-4 w-4" /> : <Link2 className="mr-2 h-4 w-4" />}{busy ? "Starting OpenClaw sign-in..." : selectedMethod.kind === "device-code" ? "Get sign-in code" : "Continue"}</Button> : null}</div>;
}

function CustomConnectionSettings({ connection, busy, onSave, onReviewRemoval }: {
  connection: NonNullable<ModelManagementProvider["customConnection"]>;
  busy: boolean;
  onSave: (action: Record<string, unknown>, message: string) => Promise<boolean>;
  onReviewRemoval: () => void;
}) {
  const [endpoint, setEndpoint] = useState(connection.baseUrl ?? "");
  const [api, setApi] = useState(connection.api ?? "");
  const [key, setKey] = useState("");
  const apis = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
  return (
    <div className="space-y-4">
      <p className="text-sm font-semibold">Shared connection</p>
      <form className="space-y-2" onSubmit={(event) => {
        event.preventDefault();
        void onSave({
          action: "update-custom-provider",
          endpoint: endpoint.trim(),
          ...(apis.includes(api) ? { api } : {})
        }, "Connection settings saved.");
      }}>
        <Label htmlFor="custom-connection-endpoint">Endpoint</Label>
        <Input id="custom-connection-endpoint" required type="url" value={endpoint} onChange={(event) => setEndpoint(event.target.value)} />
        <Label htmlFor="custom-connection-api">API</Label>
        <select id="custom-connection-api" value={api} onChange={(event) => setApi(event.target.value)}
          className="block min-h-10 w-full rounded-lg border border-border bg-background px-3 text-sm">
          {!apis.includes(connection.api ?? "") ? <option value={connection.api ?? ""}>Current OpenClaw setting</option> : null}
          {apis.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
        </select>
        <Button type="submit" variant="secondary" disabled={busy || !endpoint.trim()}>Save settings</Button>
      </form>
      <form className="space-y-2" onSubmit={async (event) => {
        event.preventDefault();
        if (await onSave({ action: "replace-custom-credential", apiKey: key.trim() }, "Credential saved.")) setKey("");
      }}>
        <Label htmlFor="custom-connection-key">New API key</Label>
        <Input id="custom-connection-key" required type="password" autoComplete="new-password" value={key} onChange={(event) => setKey(event.target.value)} />
        <Button type="submit" variant="secondary" disabled={busy || !key.trim()}>Replace credential</Button>
      </form>
      <Button type="button" variant="ghost" className="text-destructive" disabled={busy} onClick={onReviewRemoval}>Remove custom provider</Button>
    </div>
  );
}

function ChatGptHandoff({ url, step, busy, error, advance, manualCallback }: {
  manualCallback?: boolean;
  url: string;
  step: ModelSetupWizardStep;
  busy: boolean;
  error: string | null;
  advance: (answer?: { stepId: string; value?: unknown }) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const manual = step.type === "text" && (manualCallback || expanded);
  const [address, setAddress] = useState("");
  const valid = matchesChatGptCallback(url, address.trim());
  const check = useEffectEvent(() => {
    // Acknowledge the informational note. Never submit an empty callback.
    if (!manual && !busy && !error) void advance(step.type === "note" ? { stepId: step.id } : undefined);
  });
  useEffect(() => {
    if (manual || busy || error) return;
    const timer = window.setTimeout(check, step.type === "note" ? 0 : 1000);
    return () => window.clearTimeout(timer);
  }, [step, manual, busy, error]);

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold">Sign in with ChatGPT</h3>
      <PikoLoader inline open={!error && (!manual || busy)}
        title={manual ? "Checking sign-in" : manualCallback ? "Preparing sign-in" : "Waiting for ChatGPT sign-in"}
        description={manual || manualCallback ? "Waiting for OpenClaw." :
          "Finish signing in on the computer running OpenClaw. This dialog updates automatically."} />
      {error && <ErrorNotice message={error} />}
      {manual && <p id="callback-help" className="text-sm text-muted-foreground">
        Open the link below and sign in. If you see “localhost refused to connect”, copy the full address from the address bar.
        Return here and paste it below. Keep this address private.
      </p>}
      {(!manualCallback || manual) && <Button asChild className="w-full">
        <a href={url} target="_blank" rel="noopener noreferrer">Open ChatGPT sign-in<span className="sr-only"> (opens in a new tab)</span></a>
      </Button>}
      {step.type === "text" && !manualCallback &&
        <Button type="button" variant="ghost" aria-expanded={expanded} onClick={() => {
          setExpanded(!expanded);
          setAddress("");
        }}>{expanded ? "Wait for automatic sign-in" : "Sign-in didn’t return?"}</Button>}
      {manual && <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (busy || !valid) return;
        void advance({ stepId: step.id, value: address.trim() });
        setAddress("");
      }}>
        <Label htmlFor="chatgpt-callback">Callback address</Label>
        <Input id="chatgpt-callback" type="password" autoComplete="off" spellCheck={false}
          autoCapitalize="none" value={address} disabled={busy} aria-describedby="callback-help callback-error"
          aria-invalid={Boolean(address && !valid)} onChange={event => setAddress(event.target.value)} />
        <p id="callback-error" role="status" className="text-sm text-destructive empty:hidden">
          {address && !valid ? "Paste the full localhost address from this sign-in, including the part after ?." : null}
        </p>
        <Button className="w-full" disabled={busy || !valid} type="submit">Complete sign-in</Button>
      </form>}
    </div>
  );
}

function WizardStepView({ busy, error, providerId, hasDeviceCodeLogin, state, value, onValueChange, onBack, onAnswer }: { busy: boolean; error: string | null; providerId?: string; hasDeviceCodeLogin: boolean; state: ModelSetupWizardState; value: unknown; onValueChange: (value: unknown) => void; onBack: () => void; onAnswer: (value: unknown, includeValue?: boolean) => void }) {
  if (state.phase === "starting" || (state.phase === "progressing" && !state.step)) return <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-muted-foreground" role="status"><LoaderCircle className="h-4 w-4 animate-spin" />OpenClaw is preparing provider setup.</div>;
  if (state.phase === "error") return <div className="space-y-4"><ErrorNotice message={state.message} /><Button type="button" variant="secondary" onClick={onBack}><ArrowLeft className="mr-2 h-4 w-4" />Back</Button></div>;
  if (state.phase === "cancelled") return <div className="space-y-4"><p className="rounded-xl border border-border bg-muted/30 px-3 py-2.5 text-sm text-muted-foreground">Provider setup was cancelled.</p><Button type="button" variant="secondary" onClick={onBack}>Back</Button></div>;
  if (state.phase === "done") return <div className="space-y-4 rounded-2xl border border-emerald-400/30 bg-emerald-400/10 p-5"><Check className="h-6 w-6 text-emerald-500" /><p className="font-semibold">{state.gatewayRestartRequired ? "Connection saved" : state.ready ? "Provider connected" : "Activation pending"}</p><p className="text-sm text-muted-foreground">{state.gatewayRestartRequired ? "OpenClaw needs to restart before this model is ready." : state.ready ? "OpenClaw verified the provider and model." : "OpenClaw has not reported a live activation yet."}</p><Button type="button" variant="secondary" onClick={onBack}>{state.gatewayRestartRequired ? "Close" : "Back"}</Button></div>;
  if (state.phase !== "step" && state.phase !== "progressing") return null;
  const step = state.step;
  if (!step) return null;
  return <WizardStepControls busy={busy || state.busy} error={error || state.validationError} signInUrl={resolveModelSetupSignInUrl(step, providerId)} hasDeviceCodeLogin={hasDeviceCodeLogin} step={step} value={value} onValueChange={onValueChange} onBack={onBack} onAnswer={onAnswer} />;
}

function WizardStepControls({ busy, error, signInUrl, hasDeviceCodeLogin, step, value, onValueChange, onBack, onAnswer }: { busy: boolean; error: string | null; signInUrl?: string; hasDeviceCodeLogin: boolean; step: ModelSetupWizardStep; value: unknown; onValueChange: (value: unknown) => void; onBack: () => void; onAnswer: (value: unknown, includeValue?: boolean) => void }) {
  const loopbackSignIn = Boolean(signInUrl && validateOpenClawSiwcAuthorizationUrl(signInUrl));
  const waitsForSignIn = Boolean(step.deviceCode || (signInUrl && (loopbackSignIn || step.type === "action")));
  const canAdvance = step.type === "note" || step.type === "action" ||
    (step.type === "progress" && (step.executor !== "gateway" || Boolean(step.deviceCode)));
  const advanceLabel = waitsForSignIn ? "Continue after sign-in" : "Continue";
  const isSelected = (optionValue: unknown) => step.type === "multiselect" ? Array.isArray(value) && value.some((selected) => Object.is(selected, optionValue)) : Object.is(value, optionValue);
  const submit = () => onAnswer(value);
  return <div className="space-y-5"><button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" />Back</button><div><p className="text-lg font-semibold">{step.title || "OpenClaw provider setup"}</p>{step.message ? <p className="mt-1 text-sm leading-6 text-muted-foreground">{step.message}</p> : null}</div>
    {loopbackSignIn ? <p className="rounded-xl border border-border bg-muted/30 px-3 py-2.5 text-sm text-foreground">
      Sign in on the computer running OpenClaw.{hasDeviceCodeLogin ? " On your phone, go back and choose Codex login." : ""}
    </p> : null}
    {error ? <ErrorNotice message={error} /> : null}
    {step.deviceCode ? <DeviceCodeCard code={step.deviceCode.code} expiresInMinutes={step.deviceCode.expiresInMinutes} message={step.deviceCode.message} /> : null}
    {signInUrl ? <Button asChild variant="secondary" className="w-full">
      <a href={signInUrl} target="_blank" rel="noopener noreferrer">
        <Link2 aria-hidden="true" className="mr-2 h-4 w-4" />
        Open provider sign-in<span className="sr-only"> (opens in a new tab)</span>
      </a>
    </Button> : null}
    {step.type === "select" || step.type === "multiselect" ? <div className="space-y-2" role={step.type === "select" ? "radiogroup" : undefined}>{(step.options ?? []).map((option, index) => <button key={`${step.id}-${index}`} type="button" disabled={busy} aria-pressed={isSelected(option.value)} onClick={() => onValueChange(step.type === "multiselect" ? toggleModelSetupWizardSelection(value, option.value) : option.value)} className={cn("flex w-full items-start gap-3 rounded-xl border px-3 py-3 text-left text-sm disabled:opacity-60", isSelected(option.value) ? "border-primary bg-primary/10" : "border-border hover:bg-accent")}><span className={cn("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[0.65rem]", isSelected(option.value) ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40")}>{isSelected(option.value) ? "✓" : ""}</span><span className="min-w-0 flex-1"><span className="block font-medium">{option.label}</span>{option.hint ? <span className="mt-0.5 block text-xs text-muted-foreground">{option.hint}</span> : null}</span></button>)}</div> : null}{step.type === "text" ? <Input autoFocus type={step.sensitive ? "password" : "text"} autoComplete={step.sensitive ? "off" : "on"} value={typeof value === "string" ? value : ""} placeholder={step.placeholder} onChange={(event) => onValueChange(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") submit(); }} /> : null}{step.type === "confirm" ? <div className="flex flex-col gap-2 sm:flex-row"><Button type="button" variant={value === false ? "default" : "secondary"} disabled={busy} aria-pressed={value === false} onClick={() => onAnswer(false)}>Not now</Button><Button type="button" variant={value === true ? "default" : "secondary"} disabled={busy} aria-pressed={value === true} onClick={() => onAnswer(true)}>Continue</Button></div> : null}{canAdvance ? <Button type="button" disabled={busy} onClick={() => onAnswer(undefined, false)}>
      {busy ? <LoaderCircle aria-hidden="true" className="mr-2 h-4 w-4 motion-safe:animate-spin" /> : null}
      {busy ? (waitsForSignIn ? "Waiting for sign-in…" : "Working...") : advanceLabel}
    </Button> : null}
    {waitsForSignIn ? <span className="sr-only" role="status">{busy ? "Waiting for sign-in." : ""}</span> : null}
    {step.type === "progress" && step.executor === "gateway" && !step.deviceCode ? <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status"><LoaderCircle className="h-3.5 w-3.5 animate-spin" />OpenClaw is working…</p> : null}{(step.type === "select" || step.type === "multiselect" || step.type === "text") ? <Button type="button" disabled={busy || (step.type === "select" && (value === "" || value === undefined))} onClick={submit}>{busy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : null}{busy ? "Working..." : "Continue"}</Button> : null}</div>;
}

function DeviceCodeCard({ code, expiresInMinutes, message }: { code: string; expiresInMinutes?: number; message?: string }) { const copy = async () => { const write = navigator.clipboard?.writeText(code); if (write) await write.catch(() => undefined); }; return <div className="rounded-2xl border border-primary/30 bg-primary/10 p-5 text-center"><p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Device code</p><p className="mt-2 select-all break-all font-mono text-2xl font-semibold tracking-[0.2em]">{code}</p>{message ? <p className="mt-2 text-xs text-muted-foreground">{message}</p> : null}<div className="mt-3 flex flex-wrap items-center justify-center gap-2"><Button type="button" variant="secondary" size="sm" onClick={() => void copy()}><Copy className="mr-1.5 h-3.5 w-3.5" />Copy code</Button>{expiresInMinutes ? <span className="text-xs text-muted-foreground">Expires in {expiresInMinutes} minutes</span> : null}</div></div>; }

function CustomProviderForm({ busy, providerId, baseUrl, apiKey, modelId, onChange, onSave, onBack }: { busy: boolean; providerId: string; baseUrl: string; apiKey: string; modelId: string; onChange: { setProviderId: (value: string) => void; setBaseUrl: (value: string) => void; setApiKey: (value: string) => void; setModelId: (value: string) => void }; onSave: () => void; onBack: () => void }) { return <div className="space-y-4"><button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="h-3.5 w-3.5" />Connection methods</button><div><p className="text-lg font-semibold">Custom provider</p><p className="mt-1 text-sm text-muted-foreground">Saved as a distinct OpenClaw provider under models.providers.*.</p></div><div className="grid gap-3 sm:grid-cols-2"><Field label="Provider ID"><Input value={providerId} onChange={(event) => onChange.setProviderId(event.target.value)} placeholder="my-provider" /></Field><Field label="Base URL"><Input type="url" value={baseUrl} onChange={(event) => onChange.setBaseUrl(event.target.value)} placeholder="https://api.example.com/v1" /></Field><Field label="Optional model ID"><Input value={modelId} onChange={(event) => onChange.setModelId(event.target.value)} placeholder="model-name" /></Field></div><Field label="Credential"><Input type="password" autoComplete="new-password" value={apiKey} onChange={(event) => onChange.setApiKey(event.target.value)} placeholder="Paste the provider credential" /></Field><Button type="button" className="w-full" disabled={busy || !providerId.trim() || !baseUrl.trim() || !apiKey.trim()} onClick={onSave}>{busy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}{busy ? "Saving..." : "Save custom provider"}</Button></div>; }
function Field({ label, children }: { label: string; children: React.ReactNode }) { return <div className="space-y-1.5"><Label>{label}</Label>{children}</div>; }
function ErrorNotice({ message }: { message: string }) { return <div role="alert" className="rounded-xl border border-rose-400/30 bg-rose-400/10 px-3 py-2.5 text-sm text-rose-700 dark:text-rose-200">{message}</div>; }
