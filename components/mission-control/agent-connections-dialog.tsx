"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Cable, Check, ChevronDown, ExternalLink, RefreshCw } from "lucide-react";
import Link from "next/link";

import { AccountIcon } from "@/components/mission-control/account-icon";
import { ConnectorPicker } from "@/components/mission-control/connector-picker";
import { ConnectorDiscovery } from "@/components/mission-control/connector-discovery";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { AgentChannelsSection } from "@/components/operations/agents/agent-channels-section";
import { McpIntegrationsPanel } from "@/components/operations/agents/mcp-integrations-panel";
import {
  prepareSecureBrowserPopup,
  startSecureLiveView,
  type SecureBrowserAccountView
} from "@/components/operations/accounts/secure-browser-connect-client";
import { Button } from "@/components/ui/button";
import { useWorkerEffectiveCapabilities } from "@/hooks/use-worker-effective-capabilities";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import {
  findChromeExtensionProfile,
  findManagedChromeProfile,
  isBrowserToolDenied,
  readChromeConnectionStatus,
  type ChromeConnectionStatus,
  type OpenClawBrowserProfileStatus
} from "@/lib/openclaw/browser-profile-types";
import { formatAgentDisplayName } from "@/lib/openclaw/presenters";
import type { AgentToolAssignmentUpdate } from "@/lib/openclaw/types";
import {
  buildConnectorCatalog,
  getConnectorPresentation,
  type ConnectorCatalogResponse
} from "@/lib/agentos/integrations/connector-catalog";

let cachedCatalog: { key: string; until: number; data: ConnectorCatalogResponse } | undefined;

type AgentConnectionsDialogProps = {
  open: boolean;
  agentId: string | null;
  snapshot: MissionControlSnapshot;
  initialProviderId?: string | null;
  browserAccounts?: SecureBrowserAccountView[];
  chromeStatus?: ChromeConnectionStatus | null;
  onChromeStatus?: (status: ChromeConnectionStatus | null) => void;
  canConnectBrowserAccount?: boolean;
  onOpenBrowserAccount?: (agentId: string, website?: string) => void;
  onOpenEmployeeTools?: (agentId: string) => void;
  onOpenChange: (open: boolean) => void;
  onRefresh: () => Promise<void>;
  surfaceTheme?: "dark" | "light";
};

export function AgentConnectionsDialog(props: AgentConnectionsDialogProps) {
  const agent = props.open ? props.snapshot.agents.find(({ id }) => id === props.agentId) : undefined;
  const workspace = agent && props.snapshot.workspaces.find(({ id }) => id === agent.workspaceId);
  if (!agent || !workspace) return null;

  return (
    <AgentConnectionsContent
      key={`${agent.id}:${props.initialProviderId ?? ""}`}
      {...props}
      agent={agent}
      workspace={workspace}
    />
  );
}

function AgentConnectionsContent({
  agent, workspace, initialProviderId, onOpenChange, onRefresh, surfaceTheme = "dark",
  browserAccounts = [], chromeStatus, onChromeStatus, canConnectBrowserAccount, onOpenBrowserAccount, onOpenEmployeeTools, snapshot
}: AgentConnectionsDialogProps & {
  agent: MissionControlSnapshot["agents"][number];
  workspace: MissionControlSnapshot["workspaces"][number];
}) {
  const [view, updateView] = useState(initialProviderId ?? "");
  const titleRef = useRef<HTMLSpanElement>(null);
  const [invoker] = useState(() => typeof document !== "undefined" && document.activeElement instanceof HTMLElement
    ? document.activeElement : null);
  const agentName = formatAgentDisplayName(agent);
  const accountGroup = view.startsWith("account:") ? view.slice("account:".length) : null;
  const chrome = view === "chrome";
  const presentation = getConnectorPresentation(view);
  const google = presentation?.kind === "google";
  const mcp = view === "mcp";
  const inventoryKey = JSON.stringify([snapshot.diagnostics.workspaceRoot, snapshot.diagnostics.version]);
  const [catalog, setCatalog] = useState(() => cachedCatalog?.key === inventoryKey && cachedCatalog.until > Date.now() ? cachedCatalog.data : null);
  const [catalogError, setCatalogError] = useState(false);
  const [revision, setRevision] = useState(0);
  const catalogReady = catalog?.complete === true;
  const capabilities = useWorkerEffectiveCapabilities({ agentId: agent.id, enabled: mcp || presentation?.kind === "mcp" });

  useEffect(() => {
    if (catalogReady) return;
    const controller = new AbortController();
    void fetch("/api/openclaw/channels/center?view=catalog", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Catalog unavailable");
        const inventory = await response.json() as ConnectorCatalogResponse;
        if (!controller.signal.aborted) {
          if (inventory.complete) cachedCatalog = { key: inventoryKey, until: Date.now() + 60_000, data: inventory };
          setCatalog(inventory);
          setCatalogError(!inventory.complete);
        }
      })
      .catch(() => { if (!controller.signal.aborted) setCatalogError(true); });
    return () => controller.abort();
  }, [catalogReady, inventoryKey, revision]);

  const apps = buildConnectorCatalog({ snapshot, agentId: agent.id, channels: catalog?.channels,
    browserAccounts, browserDispatchSupported: canConnectBrowserAccount,
    chromeRelayConnected: chromeStatus?.connected, chromeManagedRunning: chromeStatus?.managedRunning });
  const selected = apps.find((app) => app.id === view);
  const accounts = browserAccounts.filter((account) => account.workspaceId === workspace.id && account.connectionStatus !== "revoked" &&
    account.primaryDomain === (presentation?.hostname ?? accountGroup));
  const title = !view ? "Connect apps" : mcp ? "MCP servers" : view === "discover" ? "Explore plugins" :
    accountGroup ? accounts[0]?.serviceName ?? accountGroup : selected?.name ?? (view === "channels" ? "Channels" : "App setup");

  function openBrowser(website?: string) {
    onOpenChange(false);
    onOpenBrowserAccount?.(agent.id, website);
  }
  function setView(next: string) {
    updateView(next);
    requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
  }

  return (
    <MissionControlDialogShell
      open
      onOpenChange={onOpenChange}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        titleRef.current?.focus({ preventScroll: true });
      }}
      onCloseAutoFocus={(event) => {
        if (!invoker?.isConnected || invoker === document.body || document.activeElement?.closest('[role="dialog"]')) return;
        event.preventDefault();
        invoker.focus({ preventScroll: true });
      }}
      surfaceTheme={surfaceTheme}
      variant="quiet"
      icon={Cable}
      title={<span tabIndex={-1} ref={titleRef} className="outline-none">{title}</span>}
      description={`${workspace.name} · ${agentName}`}
      overlayClassName="backdrop-filter-none sm:backdrop-blur-lg"
      contentClassName="!inset-x-0 !bottom-0 !top-auto !m-0 !h-auto !max-h-[85dvh] !w-full !transform-none overflow-visible rounded-t-2xl border-t backdrop-filter-none sm:!bottom-auto sm:!left-1/2 sm:!right-auto sm:!top-1/2 sm:!max-h-[min(85dvh,740px)] sm:!w-[min(520px,calc(100vw-2rem))] sm:!-translate-x-1/2 sm:!-translate-y-1/2 sm:!transform sm:overflow-hidden sm:rounded-2xl"
      bodyKey={view}
      bodyClassName="space-y-3 overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5 sm:pb-5"
    >
      {!view ? (
        <ConnectorPicker apps={apps} loading={!catalog && !catalogError} catalogError={catalogError}
          onRetry={() => { setCatalogError(false); setRevision((value) => value + 1); }} onSelect={setView} />
      ) : (
        <>
          <Button type="button" size="sm" variant="ghost" onClick={() => setView("")}>
            <ArrowLeft className="mr-1.5 size-4" /> All apps
          </Button>
          {chrome ? (
            <ChromeConnection agentId={agent.id} agentName={agentName} browserAssigned={agent.tools.includes("browser")}
              deniedTools={agent.toolPolicy?.deny} onRefresh={onRefresh}
              canConnectBrowserAccount={canConnectBrowserAccount} onOpenBrowserAccount={() => openBrowser()}
              onDone={() => onOpenChange(false)} onChromeStatus={onChromeStatus} onOpenTools={onOpenEmployeeTools ? () => {
                onOpenChange(false);
                onOpenEmployeeTools(agent.id);
              } : undefined} />
          ) : google || accountGroup || view === "website" ? (
            <>
              {accounts.map((account) => (
                <BrowserConnection
                  key={account.id} account={account} agentId={agent.id}
                  browserDenied={isBrowserToolDenied(agent.toolPolicy?.deny)}
                  memberNames={snapshot.agents.filter(({ id }) => account.allowedAgentIds.includes(id)).map((member) => formatAgentDisplayName(member))}
                  onRefresh={onRefresh}
                />
              ))}
              <div className="rounded-xl border border-border p-3">
                <p className="text-sm font-medium">{google ? "Use a signed-in browser" : "Connect a browser account"}</p>
                <p className="mt-1 text-xs text-muted-foreground">{canConnectBrowserAccount ? "Sign in to a private browser and grant this employee access." : "Secure task-bound browser access is unavailable on this Gateway."}</p>
                <Button className="mt-3" type="button" size="sm" disabled={!canConnectBrowserAccount || !onOpenBrowserAccount}
                  onClick={() => {
                    const hostname = presentation?.hostname ?? accountGroup;
                    openBrowser(hostname ? `https://${hostname}` : undefined);
                  }}>Connect browser account</Button>
              </div>
              {google ? <div className="space-y-2 rounded-xl border border-border p-3 text-xs text-muted-foreground">
                <p className="text-sm font-medium text-foreground">Google Workspace API access</p>
                <GoogleWorkspaceEligibility agentId={agent.id} />
                <p>Reading, drafting, sending and triggers use different account permissions.</p>
                <ConnectorGuide href="https://docs.openclaw.ai/mac/skills">Review native skill setup</ConnectorGuide>
                <Button type="button" variant="secondary" size="sm" onClick={() => setView("mcp")}>Open MCP settings</Button>
                {view === "gmail" ? <Button type="button" variant="ghost" size="sm" onClick={() => setView("email-automation")}>Email automation</Button> : null}
              </div> : null}
            </>
          ) : mcp || presentation?.kind === "mcp" ? (
            <>
              <McpIntegrationsPanel key={view} initiallyOpen effectiveTools={capabilities.data?.mcpTools}
                agentAccess={{
                  deniedTools: agent.toolPolicy?.deny ?? [],
                  update: async (pattern, disconnect) => {
                    const pending = await updateConnectorTools(agent.id, {
                      add: [], remove: [], ...(disconnect ? { denyAdd: [pattern] } : { denyRemove: [pattern] })
                    });
                    const [effective] = await Promise.all([capabilities.refresh(), onRefresh()]);
                    return { pending, effectiveTools: effective?.mcpTools ?? null };
                  }
                }}
                preset={presentation?.endpoint ? { name: presentation.id, url: presentation.endpoint } : undefined} />
              {onOpenEmployeeTools ? <Button type="button" size="sm" variant="secondary" onClick={() => {
                onOpenChange(false);
                onOpenEmployeeTools(agent.id);
              }}>Review employee tools</Button> : null}
            </>
          ) : view === "discover" ? (
            <ConnectorDiscovery />
          ) : view === "email-automation" ? (
            <div className="space-y-3 text-sm">
              <p>Incoming mail triggers can start an automation. Inbox access, drafts and sending require separate authorization.</p>
              <ConnectorGuide href="https://docs.openclaw.ai/automation/cron-jobs/gmail">Gmail Pub/Sub setup</ConnectorGuide>
              <ConnectorGuide href="https://docs.openclaw.ai/automation/imap">IMAP incoming mail setup</ConnectorGuide>
            </div>
          ) : selected?.kind === "built-in" ? (
            <p className="text-sm text-muted-foreground">WebChat is built into OpenClaw. Use Message on this employee’s card to open their conversation.</p>
          ) : presentation?.kind === "reference" && presentation.docsUrl ? (
            <div className="space-y-3 text-sm">
              <p>Review this vendor’s OpenClaw MCP requirements, authentication and scopes before saving a server. The employee’s effective permissions are verified separately.</p>
              <ConnectorGuide href={presentation.docsUrl}>Review official setup</ConnectorGuide>
              <Button type="button" variant="secondary" onClick={() => setView("mcp")}>Open MCP settings</Button>
            </div>
          ) : selected?.kind === "channel" || view === "channels" ? (
            <>
              <AgentChannelsSection
                key={view} agentId={agent.id} agentLabel={agentName}
                workspaceId={workspace.id} workspacePath={workspace.path}
                initialProviderId={view === "channels" ? null : view}
                initialProviderLabel={selected?.name}
                startInSetup={view !== "channels"}
                surfaceTheme={surfaceTheme} onRouteChanged={onRefresh}
              />
              {selected?.docsUrl ? <a href={selected.docsUrl} target="_blank" rel="noopener noreferrer" className="block text-xs text-muted-foreground underline underline-offset-4">Provider documentation</a> : null}
              <Link href="/channels" className="text-xs text-muted-foreground underline underline-offset-4">Open Channel Center</Link>
            </>
          ) : <p role="status" className="text-sm text-muted-foreground">{catalog || catalogError ?
            "This runtime did not report a setup path for this app." : "Checking OpenClaw’s catalog…"}</p>}
        </>
      )}
    </MissionControlDialogShell>
  );
}

function ConnectorGuide({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Button asChild variant="secondary" size="sm" className="min-h-11">
      <a href={href} target="_blank" rel="noopener noreferrer">{children}<ExternalLink aria-hidden="true" className="ml-1.5 size-3.5" /></a>
    </Button>
  );
}

const googleSkillStatus: Record<string, string> = {
  "missing-executable": "The gog skill needs its executable on the Gateway host.",
  "blocked": "This employee’s skill policy blocks gog.",
  "eligible": "OpenClaw reports gog as eligible. Verify the Google account, OAuth scopes and this employee’s tool policy before use.",
  "needs-setup": "OpenClaw reports unmet requirements for the gog skill.",
  "unavailable": "OpenClaw did not list gog for this employee.",
  "unknown": "OpenClaw could not verify Google Workspace skill eligibility."
};

function GoogleWorkspaceEligibility({ agentId }: { agentId: string }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const route = `/api/openclaw/capabilities?view=google-workspace&agentId=${encodeURIComponent(agentId)}`;
    void fetch(route, { cache: "no-store", signal: controller.signal }).then(async (result) => {
      const { state } = await result.json() as { state?: string };
      if (!controller.signal.aborted) setStatus(state ?? "unknown");
    }).catch(() => { if (!controller.signal.aborted) setStatus("unknown"); });
    return () => controller.abort();
  }, [agentId]);
  return <p role="status">{status ? googleSkillStatus[status] ?? googleSkillStatus.unknown : "Checking gog eligibility with OpenClaw…"}</p>;
}

type ChromeStatus = {
  profiles: OpenClawBrowserProfileStatus[];
  extension: {
    phase: string;
    reason: string | null;
    hostRegistered: boolean;
    automaticBootstrapSupported: boolean;
    awaitingApproval: boolean;
    connection: string;
  } | null;
  canPrepareOnHost: boolean;
};

function ChromeConnection({
  agentId, agentName, browserAssigned, deniedTools, onRefresh,
  canConnectBrowserAccount, onOpenBrowserAccount, onDone, onChromeStatus, onOpenTools
}: {
  agentId: string;
  agentName: string;
  browserAssigned: boolean;
  deniedTools?: string[];
  onRefresh: () => Promise<void>;
  canConnectBrowserAccount?: boolean;
  onOpenBrowserAccount: () => void;
  onDone: () => void;
  onChromeStatus?: (status: ChromeConnectionStatus | null) => void;
  onOpenTools?: () => void;
}) {
  const [status, setStatus] = useState<ChromeStatus | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<"prepare-chrome-extension" | "start-profile" | null>(null);
  const [checkingChrome, setCheckingChrome] = useState(true);
  const [error, setError] = useState("");
  const [savingAccess, setSavingAccess] = useState(false);
  const [accessMessage, setAccessMessage] = useState("");
  const { data: effectiveCapabilities, loading: checkingTools, refresh: refreshTools } = useWorkerEffectiveCapabilities({ agentId });
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    const suffix = revision > 0 ? "&verify=1" : "";
    void fetch(`/api/accounts/browser-profiles?view=chrome-extension${suffix}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const result = await response.json() as ChromeStatus & { error?: string };
        if (!response.ok) throw new Error(result.error || "OpenClaw could not check Chrome.");
        if (!controller.signal.aborted) {
          setStatus(result);
          onChromeStatus?.(readChromeConnectionStatus(result.profiles));
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setStatus(null);
          onChromeStatus?.(null);
          setError(cause instanceof Error ? cause.message : "Chrome status unavailable.");
        }
      })
      .finally(() => { if (!controller.signal.aborted) setCheckingChrome(false); });
    return () => controller.abort();
  }, [revision, onChromeStatus]);

  const runBrowserAction = async (action: NonNullable<typeof busy>) => {
    const starting = action === "start-profile";
    setBusy(action);
    setError("");
    try {
      const response = await fetch("/api/accounts/browser-profiles", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(starting ? { action, profileName: "openclaw" } : { action })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "OpenClaw could not complete browser setup.");
      setCheckingChrome(true);
      setRevision((value) => value + 1);
      if (starting) void refreshTools();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "OpenClaw could not complete browser setup.");
    } finally {
      setBusy(null);
    }
  };

  const extension = status?.extension;
  const extensionProfile = status && findChromeExtensionProfile(status.profiles);
  const managedProfile = status && findManagedChromeProfile(status.profiles);
  const browserTool = effectiveCapabilities?.capabilities.find(({ evidence }) =>
    evidence.tool?.id === "browser" || evidence.tool?.toolIds?.includes("browser"));
  const browserDenied = isBrowserToolDenied(deniedTools);
  const accessGranted = !browserDenied && (browserAssigned || browserTool?.effective === true);
  const accessLocked = deniedTools?.includes("*");
  const canReviewTools = onOpenTools && !accessGranted && (accessLocked || !managedProfile) && !checkingTools;
  const managedRunning = managedProfile?.running === true;
  const sharedTabs = extensionProfile?.running ? extensionProfile.tabCount : 0;
  const actionBusy = Boolean(busy) || savingAccess;

  async function changeBrowserAccess() {
    setSavingAccess(true);
    setError("");
    setAccessMessage("");
    try {
      const pending = await updateConnectorTools(agentId, accessGranted
        ? { add: [], remove: [], denyAdd: ["browser"] }
        : { add: ["browser"], remove: [], denyRemove: ["browser"] });
      await Promise.all([onRefresh(), refreshTools()]);
      setAccessMessage(pending ? "OpenClaw is still applying this change. Check connection to confirm." :
        accessGranted ? "Chrome disconnected from this agent." : "Chrome access added for this agent.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "OpenClaw could not update Chrome access.");
    } finally {
      setSavingAccess(false);
    }
  }

  function checkConnection() {
    setCheckingChrome(true);
    setRevision((value) => value + 1);
    void refreshTools();
    void onRefresh();
  }

  return (
    <>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {!status && !accessGranted && !error ? <p role="status" className="text-sm text-muted-foreground">Checking Chrome…</p> : null}
      {status || accessGranted ? (
        <div className="space-y-3">
          <section className="rounded-2xl border border-border bg-card p-4">
            <div className="flex items-start gap-3">
              <AccountIcon localOnly serviceId="chrome" className="size-11 shrink-0" />
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold">Managed Chrome</h3>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {browserDenied ? `Chrome access is off for ${agentName}.` : managedRunning && accessGranted
                    ? `Ask ${agentName} in chat to open a website with this browser.`
                    : `Start a separate browser profile for ${agentName}.`}
                </p>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <p role="status" className="text-xs font-medium text-foreground">
                {browserDenied ? "Disconnected" : managedRunning && !checkingChrome ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-700/30 bg-emerald-500/10 px-2.5 py-1">
                    <Check aria-hidden="true" className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    {accessGranted ? "Connected · Browser running" : "Browser running"}
                  </span>
                ) : busy === "start-profile" ? "Starting Chrome…" : checkingChrome ? "Checking status…" :
                  managedProfile ? "Browser stopped" : "Managed Chrome is unavailable on this Gateway."}
              </p>
              {managedProfile && accessGranted && !managedRunning ? (
                <Button type="button" size="sm" className="ml-auto min-h-10" disabled={actionBusy || checkingChrome}
                  onClick={() => void runBrowserAction("start-profile")}>Start managed Chrome</Button>
              ) : null}
              {accessGranted || (managedProfile && !accessLocked && !checkingTools) ? (
                <Button type="button" size="sm" variant={accessGranted ? "secondary" : "default"} className="ml-auto min-h-10"
                  disabled={actionBusy} onClick={() => void changeBrowserAccess()}>
                  {savingAccess ? (accessGranted ? "Disconnecting…" : "Connecting…") : accessGranted ? "Disconnect" : "Connect Chrome"}
                </Button>
              ) : null}
            </div>
            {accessMessage ? <p role="status" className="mt-2 text-xs text-muted-foreground">{accessMessage}</p> : null}
            {canReviewTools ? (
              <Button type="button" size="sm" variant="secondary" className="mt-3" onClick={onOpenTools}>Review agent browser access</Button>
            ) : null}
          </section>

          {status ? <details className="group rounded-xl border border-border px-3.5 py-2">
            <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 rounded text-sm font-medium focus-visible:outline-2 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
              Share existing Chrome tabs
              <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
            </summary>
            <div className="space-y-3 pb-2 text-xs leading-relaxed text-muted-foreground">
              <p role="status">
                {sharedTabs > 0 ? `${sharedTabs} shared ${sharedTabs === 1 ? "tab" : "tabs"}` :
                  extension?.awaitingApproval ? "Approve the OpenClaw extension in Chrome to continue." :
                    extensionProfile?.running ? "Extension connected. Choose the work tabs you want to share." :
                      "Connect the OpenClaw extension to share selected tabs from a work profile."}
              </p>
              <ol className="list-decimal space-y-1.5 pl-5">
                <li>Install or enable the OpenClaw extension in your work Chrome profile.</li>
                <li>Open the extension, choose Selected tabs, and add the work tab to the OpenClaw group.</li>
                <li>Return here and select Check connection.</li>
              </ol>
              <div className="flex flex-wrap items-center gap-2">
                {status.canPrepareOnHost && extension?.automaticBootstrapSupported && !extension.hostRegistered ? (
                  <Button type="button" size="sm" disabled={actionBusy}
                    onClick={() => void runBrowserAction("prepare-chrome-extension")}>Set up on this computer</Button>
                ) : null}
                <Button asChild size="sm" variant="secondary">
                  <a href="https://chromewebstore.google.com/detail/openclaw/kcdjddhmeafeomebliikmbpblkmkfoig" target="_blank" rel="noopener noreferrer">Open Chrome Web Store</a>
                </Button>
                <Button asChild size="sm" variant="ghost">
                  <a href="https://docs.openclaw.ai/tools/chrome-extension#install" target="_blank" rel="noopener noreferrer">Setup guide</a>
                </Button>
              </div>
              <p>Remove a tab from the OpenClaw group to stop sharing it.</p>
            </div>
          </details> : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="sm" className="min-h-10" disabled={actionBusy || checkingChrome}
          onClick={checkConnection}><RefreshCw aria-hidden="true" className="mr-1.5 size-4" /> Check connection</Button>
        {canConnectBrowserAccount ? <Button type="button" size="sm" variant="secondary" onClick={onOpenBrowserAccount}>Connect browser account</Button> : null}
        {managedRunning && accessGranted ? <Button type="button" size="sm" className="ml-auto min-h-10" onClick={onDone}>Done</Button> : null}
      </div>
    </>
  );
}

async function updateConnectorTools(agentId: string, toolAssignments: AgentToolAssignmentUpdate) {
  const response = await fetch("/api/agents", {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: agentId, toolAssignments })
  });
  const result = await response.json() as { error?: string; pending?: boolean };
  if (!response.ok || result.error) throw new Error(result.error || "OpenClaw could not update this agent’s access.");
  return result.pending === true;
}

function BrowserConnection({ account, agentId, browserDenied, memberNames, onRefresh }: {
  browserDenied: boolean;
  account: SecureBrowserAccountView;
  agentId: string;
  memberNames: string[];
  onRefresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const allowed = account.allowedAgentIds.includes(agentId);
  const updateAccess = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/accounts/browser-accounts", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-employee-access", accountId: account.id, workspaceId: account.workspaceId,
          agentId, granted: !allowed })
      });
      const result = await response.json() as { error?: string; result?: { allowedAgentIds: string[] } };
      if (!response.ok) throw new Error(result.error || "OpenClaw did not confirm access.");
      if (!result.result || result.result.allowedAgentIds.includes(agentId) === allowed) {
        throw new Error("The account did not confirm the requested access change.");
      }
      await onRefresh();
      setMessage(allowed ? "Account access revoked." : "Account access granted. Website actions remain unverified.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update access.");
    } finally {
      setBusy(false);
    }
  };
  const openLiveView = () => {
    const popup = window.open("about:blank", "_blank");
    if (!popup) { setError("Allow the Live View pop-up and try again."); return; }
    prepareSecureBrowserPopup(popup);
    void startSecureLiveView(account.id, account.workspaceId).then((launchUrl) => {
      popup.opener = null;
      popup.location.href = launchUrl;
    }).catch((cause: unknown) => {
      popup?.close();
      setError(cause instanceof Error ? cause.message : "Unable to open Live View.");
    });
  };

  return (
    <section className="rounded-xl border border-border p-3">
      <p className="text-sm font-medium">{account.serviceName}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {account.connectionStatus === "connected" && account.verificationSource === "provider_verified" ? "Sign-in verified · Website actions unverified" : "Open Live View to check sign-in"}
        {memberNames.length ? ` · ${memberNames.join(", ")}` : ""}
        {browserDenied ? " · Browser blocked by employee policy" : ""}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={openLiveView}>Open Live View</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy || (browserDenied && !allowed)} onClick={() => void updateAccess()}>
          {busy ? (allowed ? "Disconnecting…" : "Connecting…") : allowed ? "Disconnect" : "Connect to agent"}
        </Button>
      </div>
      {error ? <p role="alert" className="mt-2 text-xs text-destructive">{error}</p> : null}
      {message ? <p role="status" className="mt-2 text-xs text-muted-foreground">{message}</p> : null}
    </section>
  );
}
