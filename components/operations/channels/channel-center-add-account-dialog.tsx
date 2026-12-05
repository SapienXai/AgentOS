"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2, Plus } from "lucide-react";

import { NativeChannelSetup } from "@/components/operations/agents/native-channel-setup";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/sonner";
import type { ConnectorCatalogResponse } from "@/lib/agentos/integrations/connector-catalog";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import type { ChannelCenterSnapshot } from "@/lib/openclaw/application/channel-center-service";
import { presentChannelAccountState } from "@/lib/openclaw/domains/channel-account-presentation";
import {
  classifyChannelAccountPollState,
  pollChannelAccount
} from "@/lib/openclaw/domains/channel-account-polling";

type AddAccountDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: MissionControlSnapshot;
  activeWorkspaceId: string | null;
  onRefresh: () => Promise<void>;
};

type ChannelCenterResponse = ChannelCenterSnapshot & { error?: string };

/**
 * Thin account-entry surface for Agent connections and Channel Center.
 * OpenClaw owns discovery and runtime lifecycle; this component only creates or
 * attaches an account to the selected AgentOS workspace.
 */
export function ChannelCenterAddAccountDialog({
  open,
  onOpenChange,
  snapshot,
  activeWorkspaceId,
  onRefresh
}: AddAccountDialogProps) {
  const [center, setCenter] = useState<ChannelCenterSnapshot | null>(null);
  const [catalog, setCatalog] = useState<ConnectorCatalogResponse | null>(null);
  const [providerId, setProviderId] = useState<string | null>(null);
  const [workspaceId, setWorkspaceId] = useState(activeWorkspaceId ?? snapshot.workspaces[0]?.id ?? "");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setupControllerRef = useRef<AbortController | null>(null);

  const workspace = snapshot.workspaces.find((entry) => entry.id === workspaceId) ?? null;
  const providerChoices = useMemo(() => {
    const choices = new Map((center?.providers ?? []).map(({ id, label }) => [id, { id, label }]));
    for (const { id, label } of catalog?.channels ?? []) {
      if (id !== "webchat" && !choices.has(id)) choices.set(id, { id, label });
    }
    return [...choices.values()];
  }, [catalog, center]);
  const selectedChoice = providerChoices.find((provider) => provider.id === providerId) ?? providerChoices[0] ?? null;
  const selectedProvider = center?.providers.find((provider) => provider.id === selectedChoice?.id) ?? null;
  const accounts = selectedProvider?.accounts ?? [];
  const attachedAccountIds = useMemo(
    () => new Set((workspace?.channels ?? []).filter((channel) => channel.type === selectedProvider?.id).map((channel) => channel.id)),
    [selectedProvider?.id, workspace?.channels]
  );
  const loadCenter = useCallback(async (signal?: AbortSignal): Promise<ChannelCenterSnapshot | null> => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/openclaw/channels/center", { cache: "no-store", signal });
      const payload = await response.json() as ChannelCenterResponse;
      if (!response.ok) throw new Error(payload.error ?? "OpenClaw channel inventory is unavailable.");
      setCenter(payload);
      return payload;
    } catch (loadError) {
      if (loadError instanceof Error && loadError.name === "AbortError") return null;
      setCenter(null);
      setError(loadError instanceof Error ? loadError.message : "OpenClaw channel inventory is unavailable.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const defaultWorkspaceId = activeWorkspaceId ?? snapshot.workspaces[0]?.id ?? "";
  useEffect(() => {
    if (!open) return;

    setWorkspaceId(defaultWorkspaceId);
    setProviderId(null);
    setError(null);
    const controller = new AbortController();
    void loadCenter(controller.signal);
    void fetch("/api/openclaw/channels/center?view=catalog", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (response.ok) setCatalog(await response.json() as ConnectorCatalogResponse);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [defaultWorkspaceId, loadCenter, open]);

  useEffect(() => {
    return () => setupControllerRef.current?.abort();
  }, []);

  async function saveAccount(body: Record<string, unknown>, successMessage: string) {
    if (!workspace || !selectedProvider) {
      toast.error("Choose a workspace before adding an account.");
      return;
    }

    setSaving(true);
    setError(null);
    setupControllerRef.current?.abort();
    const controller = new AbortController();
    setupControllerRef.current = controller;
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspace.id)}/channels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      const payload = await response.json() as {
        error?: string;
        account?: { id?: string; accountId?: string; name?: string; type?: string };
      };
      if (!response.ok) throw new Error(payload.error ?? "The account could not be added.");

      const accountId = payload.account?.accountId?.trim()
        || payload.account?.id?.trim()
        || (typeof body.channelId === "string" ? body.channelId.trim() : null)
        || null;
      const accountName = payload.account?.name ?? body.name;
      const verifiedPoll = await pollChannelAccount({
        signal: controller.signal,
        read: async () => {
          const refreshedCenter = await loadCenter(controller.signal);
          const refreshedProvider = refreshedCenter?.providers.find((provider) => provider.id === selectedProvider.id) ?? null;
          const refreshedAccount = refreshedProvider?.accounts.find((candidate) =>
            (accountId && candidate.accountId === accountId) || candidate.name === accountName
          ) ?? null;
          return {
            center: refreshedCenter,
            provider: refreshedProvider,
            account: refreshedAccount,
            presentation: refreshedAccount ? presentChannelAccountState({
              accountId: refreshedAccount.accountId,
              configured: refreshedAccount.configured,
              enabled: refreshedAccount.enabled,
              linked: refreshedAccount.linked,
              running: refreshedAccount.running,
              connected: refreshedAccount.connected,
              liveStatusAvailable: refreshedAccount.liveStatusAvailable,
              authenticationRequired: refreshedAccount.authenticationRequired,
              lastError: refreshedAccount.lastError,
              healthState: refreshedAccount.healthState,
              credentialState: refreshedAccount.credentialState
            }, { statusError: refreshedCenter?.statusError }) : null
          };
        },
        classify: (value) => value.account
          ? classifyChannelAccountPollState({ operation: "post-create", state: value.presentation?.state })
          : "RETRY"
      });
      const verified = verifiedPoll.value;
      const verifiedCenter = verified.center;
      const verifiedProvider = verified.provider;
      const verifiedAccount = verified.account;

      if (!verifiedProvider || !verifiedAccount) {
        throw new Error(verifiedPoll.timedOut
          ? `${selectedProvider.label} was saved, but OpenClaw did not return a verifiable account state within the expected time.`
          : `${selectedProvider.label} was saved, but OpenClaw did not return a verifiable account state.`);
      }

      let presentation = verified.presentation ?? presentChannelAccountState({
        accountId: verifiedAccount.accountId,
        configured: verifiedAccount.configured,
        enabled: verifiedAccount.enabled,
        linked: verifiedAccount.linked,
        running: verifiedAccount.running,
        connected: verifiedAccount.connected,
        liveStatusAvailable: verifiedAccount.liveStatusAvailable,
        authenticationRequired: verifiedAccount.authenticationRequired,
        lastError: verifiedAccount.lastError,
        healthState: verifiedAccount.healthState,
        credentialState: verifiedAccount.credentialState
      }, { statusError: verifiedCenter?.statusError });

      if ((presentation.state === "READY" || presentation.state === "STOPPED") && verifiedProvider.capabilities.supportsStart) {
        const startResponse = await fetch("/api/openclaw/channels/connect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "start", provider: selectedProvider.id, accountId: verifiedAccount.accountId }),
          signal: controller.signal
        });
        const startPayload = await startResponse.json().catch(() => null) as { error?: string } | null;
        if (!startResponse.ok) {
          throw new Error(startPayload?.error ?? `${selectedProvider.label} was saved, but OpenClaw could not start the account.`);
        }

        const polledResult = await pollChannelAccount({
          signal: controller.signal,
          read: async () => {
            const refreshedCenter = await loadCenter(controller.signal);
            const refreshedProvider = refreshedCenter?.providers.find((provider) => provider.id === selectedProvider.id) ?? null;
            const refreshedAccount = refreshedProvider?.accounts.find((account) => account.accountId === verifiedAccount.accountId) ?? null;
            if (!refreshedAccount) return { center: refreshedCenter, account: null, presentation: null };
            return {
              center: refreshedCenter,
              account: refreshedAccount,
              presentation: presentChannelAccountState({
                accountId: refreshedAccount.accountId,
                configured: refreshedAccount.configured,
                enabled: refreshedAccount.enabled,
                linked: refreshedAccount.linked,
                running: refreshedAccount.running,
                connected: refreshedAccount.connected,
                liveStatusAvailable: refreshedAccount.liveStatusAvailable,
                authenticationRequired: refreshedAccount.authenticationRequired,
                lastError: refreshedAccount.lastError,
                healthState: refreshedAccount.healthState,
                credentialState: refreshedAccount.credentialState
              }, { statusError: refreshedCenter?.statusError })
            };
          },
          classify: (value) => classifyChannelAccountPollState({
            operation: "start",
            state: value.presentation?.state
          })
        });
        const polled = polledResult.value;
        if (polled.presentation) {
          presentation = polled.presentation;
        }
        if (polledResult.timedOut && presentation.state !== "ONLINE") {
          throw new Error(`${selectedProvider.label} did not come online within the expected time. Current state: ${presentation.label}.`);
        }
      }

      if (presentation.state !== "ONLINE") {
        throw new Error(`${successMessage} OpenClaw reported “${presentation.label}”: ${presentation.detail}`);
      }

      toast.success(`${selectedProvider.label} account is online.`, {
        description: successMessage
      });
            await onRefresh();
      onOpenChange(false);
    } catch (saveError) {
      if (saveError instanceof Error && saveError.name === "AbortError") return;
      const message = saveError instanceof Error ? saveError.message : "The account could not be added.";
      setError(message);
      toast.error("Account setup failed.", { description: message });
    } finally {
      if (setupControllerRef.current === controller) setupControllerRef.current = null;
      setSaving(false);
    }
  }

  const openControlUi = async () => {
    try {
      const response = await fetch("/api/openclaw/dashboard", { method: "POST", cache: "no-store" });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Unable to open the OpenClaw Control UI.");
      toast.success("OpenClaw Control UI opened on the Gateway host.");
      onOpenChange(false);
    } catch (openError) {
      toast.error(openError instanceof Error ? openError.message : "Unable to open the OpenClaw Control UI.");
    }
  };


  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-[620px] rounded-[22px]">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Plus className="h-5 w-5" />
            </span>
            <div>
              <DialogTitle>Connect account</DialogTitle>
              <DialogDescription className="mt-1">
                Choose an existing account or connect a new one. After it is online, choose a configured group or channel for the selected Agent.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {loading && providerChoices.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/30 p-4 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading OpenClaw providers…
          </div>
        ) : error && !selectedChoice ? (
          <div className="rounded-xl border border-destructive/25 bg-destructive/10 p-3 text-xs text-destructive">{error}</div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Workspace" htmlFor="channel-center-workspace">
                <select
                  id="channel-center-workspace"
                  value={workspaceId}
                  onChange={(event) => setWorkspaceId(event.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
                  disabled={saving}
                >
                  {snapshot.workspaces.length === 0 ? <option value="">No workspace available</option> : null}
                  {snapshot.workspaces.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                </select>
              </Field>
              <Field label="Provider" htmlFor="channel-center-provider">
                <select
                  id="channel-center-provider"
                  value={selectedChoice?.id ?? ""}
                  onChange={(event) => setProviderId(event.target.value || null)}
                  className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground"
                  disabled={saving || providerChoices.length === 0}
                >
                  {providerChoices.length === 0 ? <option value="">No provider reported</option> : null}
                  {providerChoices.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
                </select>
              </Field>
            </div>

            {selectedProvider ? (
              <div className="rounded-xl border border-border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-foreground">{selectedProvider.label}</p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">{selectedProvider.description}</p>
                  </div>
                  <Badge variant="muted" className="rounded-full px-2 text-[10px]">
                    {selectedProvider.capabilities.supportsAccounts ? `${accounts.length} runtime account${accounts.length === 1 ? "" : "s"}` : "Setup required"}
                  </Badge>
                </div>

                {accounts.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Existing accounts</p>
                    {accounts.map((account) => {
                      const attached = attachedAccountIds.has(account.accountId);
                      const presentation = presentChannelAccountState({
                        accountId: account.accountId,
                        configured: account.configured,
                        enabled: account.enabled,
                        linked: account.linked,
                        running: account.running,
                        connected: account.connected,
                        liveStatusAvailable: account.liveStatusAvailable,
                        authenticationRequired: account.authenticationRequired,
                        lastError: account.lastError,
                        healthState: account.healthState,
                        credentialState: account.credentialState
                      }, { statusError: center?.statusError });
                      const usable = presentation.state === "ONLINE" || presentation.state === "READY" || presentation.state === "STOPPED";
                      return (
                        <div key={account.accountId} className="flex flex-col gap-2 rounded-lg border border-border bg-background/60 p-2.5 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2"><p className="truncate text-xs font-medium text-foreground">{account.name}</p><Badge variant="muted" className="h-5 rounded-full px-2 text-[9px]">{presentation.label}</Badge></div>
                            <p className="truncate font-mono text-[10px] text-muted-foreground">{account.accountId}</p>
                            {!usable ? <p className="mt-1 text-[10px] leading-4 text-amber-700 dark:text-amber-200">{presentation.detail}</p> : null}
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant={attached ? "ghost" : "secondary"}
                            className="h-8 rounded-lg px-3 text-[11px]"
                            disabled={attached || saving || !workspace || !usable}
                            onClick={() => {
                              void saveAccount({
                                channelId: account.accountId,
                                type: selectedProvider.id,
                                name: account.name,
                                workspacePath: workspace?.path ?? ""
                              }, `${account.name} is attached to ${workspace?.name ?? "the workspace"}.`);
                            }}
                          >
                            {attached ? "Attached" : "Attach"}
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

              </div>
            ) : null}
            {open && selectedChoice ? (
              <NativeChannelSetup key={selectedChoice.id} provider={selectedChoice.id} label={selectedChoice.label}
                onConfigured={async () => { await loadCenter(); await onRefresh(); }} onOpenControlUi={openControlUi} />
            ) : null}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={saving}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}
