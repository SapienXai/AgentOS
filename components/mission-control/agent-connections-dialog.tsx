"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Blocks, Cable, ChevronRight, RefreshCw } from "lucide-react";
import Link from "next/link";

import { AccountIcon } from "@/components/mission-control/account-icon";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { SurfaceIcon } from "@/components/mission-control/surface-icon";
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
import type { OpenClawBrowserProfileView } from "@/lib/openclaw/browser-profile-types";
import { formatAgentDisplayName } from "@/lib/openclaw/presenters";
import { getSurfaceCatalogEntry } from "@/lib/openclaw/surface-catalog";

type AgentConnectionsDialogProps = {
  open: boolean;
  agentId: string | null;
  snapshot: MissionControlSnapshot;
  initialProviderId?: string | null;
  browserAccounts?: SecureBrowserAccountView[];
  canConnectBrowserAccount?: boolean;
  onOpenBrowserAccount?: (agentId: string, website?: string) => void;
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
  browserAccounts = [], canConnectBrowserAccount, onOpenBrowserAccount, snapshot
}: AgentConnectionsDialogProps & {
  agent: MissionControlSnapshot["agents"][number];
  workspace: MissionControlSnapshot["workspaces"][number];
}) {
  const [view, setView] = useState(initialProviderId ?? "");
  const [invoker] = useState(() => typeof document !== "undefined" && document.activeElement instanceof HTMLElement
    ? document.activeElement : null);
  const agentName = formatAgentDisplayName(agent);
  const accountGroup = view.startsWith("account:") ? view.slice("account:".length) : null;
  const chrome = view === "chrome";
  const gmail = view === "gmail";
  const mcp = view === "mcp";
  const provider = snapshot.surfaceRuntime.providerOrder.find((provider) => provider === view);
  const accounts = browserAccounts.filter((account) => account.workspaceId === workspace.id && account.connectionStatus !== "revoked" &&
    (gmail ? account.primaryDomain === "mail.google.com" : account.primaryDomain === accountGroup));
  const title = !view ? "Connect apps" : chrome ? "Chrome" : gmail ? "Gmail" : mcp ? "MCP servers" :
    accountGroup ? accounts[0]?.serviceName ?? accountGroup : provider ? getSurfaceCatalogEntry(provider).label :
      view === "telegram" ? "Telegram" : "Channels";

  function openBrowser(website?: string) {
    onOpenChange(false);
    onOpenBrowserAccount?.(agent.id, website);
  }

  return (
    <MissionControlDialogShell
      open
      onOpenChange={onOpenChange}
      onCloseAutoFocus={(event) => {
        if (!invoker?.isConnected || invoker === document.body || document.activeElement?.closest('[role="dialog"]')) return;
        event.preventDefault();
        invoker.focus({ preventScroll: true });
      }}
      surfaceTheme={surfaceTheme}
      variant="quiet"
      icon={Cable}
      title={title}
      description={`${workspace.name} · ${agentName}`}
      contentClassName="!inset-x-0 !bottom-0 !top-auto !m-0 !h-auto !max-h-[85dvh] !w-full !translate-x-0 !translate-y-0 rounded-t-2xl border-t sm:!bottom-auto sm:!left-1/2 sm:!right-auto sm:!top-1/2 sm:!max-h-[min(85dvh,740px)] sm:!w-[min(520px,calc(100vw-2rem))] sm:!-translate-x-1/2 sm:!-translate-y-1/2 sm:rounded-2xl"
      bodyClassName="space-y-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5 sm:pb-5"
    >
      {!view ? (
        <>
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
            <AppRow icon={<AccountIcon serviceId="chrome" className="size-9 bg-transparent shadow-none" />} label="Chrome" detail="Use a browser profile" onClick={() => setView("chrome")} />
            <AppRow icon={<SurfaceIcon provider="telegram" className="size-9 bg-transparent shadow-none" />} label="Telegram" detail="Connect a company group" onClick={() => setView("telegram")} />
            <AppRow icon={<AccountIcon serviceId="gmail" className="size-9 bg-transparent shadow-none" />} label="Gmail" detail="Use company email" onClick={() => setView("gmail")} />
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Button type="button" variant="ghost" className="h-11 px-1.5 text-xs sm:text-sm" onClick={() => setView("channels")}>Browse more apps</Button>
            <Button type="button" variant="ghost" className="h-11 px-1.5 text-xs sm:text-sm" onClick={() => setView("mcp")}><Blocks className="mr-1.5 size-4" /> Add MCP server</Button>
          </div>
        </>
      ) : (
        <>
          <Button type="button" size="sm" variant="ghost" onClick={() => setView("")}>
            <ArrowLeft className="mr-1.5 size-4" /> All apps
          </Button>
          {chrome ? (
            <ChromeConnection agentId={agent.id} canConnectBrowserAccount={canConnectBrowserAccount} onOpenBrowserAccount={() => openBrowser()} />
          ) : gmail || accountGroup ? (
            <>
              {accounts.map((account) => (
                <BrowserConnection
                  key={account.id} account={account} agentId={agent.id}
                  memberNames={snapshot.agents.filter(({ id }) => account.allowedAgentIds.includes(id)).map((member) => formatAgentDisplayName(member))}
                  onRefresh={onRefresh}
                />
              ))}
              <div className="rounded-xl border border-border p-3">
                <p className="text-sm font-medium">{gmail ? "Use a signed-in browser" : "Connect a browser account"}</p>
                <p className="mt-1 text-xs text-muted-foreground">{canConnectBrowserAccount ? "Sign in to a private browser and grant this employee access." : "Secure task-bound browser access is unavailable on this Gateway."}</p>
                <Button className="mt-3" type="button" size="sm" disabled={!canConnectBrowserAccount || !onOpenBrowserAccount}
                  onClick={() => openBrowser(gmail ? "https://mail.google.com" : accountGroup ? `https://${accountGroup}` : undefined)}>Connect browser account</Button>
              </div>
              {gmail ? <button type="button" className="w-fit rounded text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2"
                onClick={() => setView("mcp")}>Configure a native Gmail MCP server</button> : null}
            </>
          ) : mcp ? (
            <McpIntegrationsPanel initiallyOpen />
          ) : (
            <>
              <AgentChannelsSection
                key={view} agentId={agent.id} agentLabel={agentName}
                workspaceId={workspace.id} workspacePath={workspace.path}
                initialProviderId={view === "channels" ? null : view}
                surfaceTheme={surfaceTheme} onRouteChanged={onRefresh}
              />
              <Link href="/channels" className="text-xs text-muted-foreground underline underline-offset-4">Open Channel Center</Link>
            </>
          )}
        </>
      )}
    </MissionControlDialogShell>
  );
}

function AppRow({ icon, label, detail, onClick }: { icon: React.ReactNode; label: string; detail: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-16 w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/75">
      <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{detail}</span>
      </span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

type ChromeStatus = {
  profiles: OpenClawBrowserProfileView[];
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

function ChromeConnection({ agentId, canConnectBrowserAccount, onOpenBrowserAccount }: {
  agentId: string;
  canConnectBrowserAccount?: boolean;
  onOpenBrowserAccount: () => void;
}) {
  const [status, setStatus] = useState<ChromeStatus | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { data: effectiveCapabilities, loading: checkingTools, refresh: refreshTools } = useWorkerEffectiveCapabilities({ agentId });
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void fetch("/api/accounts/browser-profiles?view=chrome-extension", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "OpenClaw could not check Chrome.");
        if (!controller.signal.aborted) setStatus(result);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Chrome status unavailable.");
      });
    return () => controller.abort();
  }, [revision]);

  const prepareChrome = async () => {
    setBusy(true);
    try {
      const response = await fetch("/api/accounts/browser-profiles", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "prepare-chrome-extension" })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "OpenClaw could not prepare Chrome.");
      setRevision((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Chrome could not be prepared.");
    } finally {
      setBusy(false);
    }
  };

  const extension = status?.extension;
  const extensionProfile = status?.profiles.find(({ name, driver }) => name === "chrome" && driver === "extension");
  const browserTool = effectiveCapabilities?.capabilities.find(({ id }) => id === "browser" || id === "tool:browser");
  const toolStatus = checkingTools ? "Checking employee browser access…" :
    browserTool?.effective === true ? "OpenClaw reports the browser tool available to this employee." :
      browserTool?.effective === false ? "The browser tool is unavailable to this employee. Review Tools on the agent card." :
        "OpenClaw has not verified browser tool access for this employee.";
  const extensionDetail = !extension
    ? "OpenClaw extension setup is unavailable on this host."
    : extension.awaitingApproval ? "Complete the permission prompt in Chrome, then check again."
    : !extension.hostRegistered ? "The OpenClaw native host needs to be installed on this computer."
    : extensionProfile?.running && extensionProfile.tabCount ? "Chrome has shared tabs. Shared tabs are owner-trusted access."
    : "Open the OpenClaw extension and share the work tabs you want to use.";

  return (
    <>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {!status && !error ? <p role="status" className="text-sm text-muted-foreground">Checking Chrome through OpenClaw…</p> : null}
      {status ? <div className="space-y-3">
        <div className="rounded-xl border border-border p-3">
          <p className="text-sm font-medium">OpenClaw Chrome extension</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{extensionDetail}</p>
          {extension?.automaticBootstrapSupported && !extension.hostRegistered ? (
            <Button className="mt-3" type="button" size="sm" disabled={!status.canPrepareOnHost || busy} onClick={() => void prepareChrome()}>Prepare on this computer</Button>
          ) : null}
          {!status.canPrepareOnHost && extension && !extension.hostRegistered ? <p className="mt-2 text-xs text-muted-foreground">Open AgentOS on the computer running Chrome to prepare it.</p> : null}
          {extension?.hostRegistered ? (
            <Button asChild variant="secondary" size="sm" className="mt-3">
              <a href="https://chromewebstore.google.com/detail/openclaw/kcdjddhmeafeomebliikmbpblkmkfoig" target="_blank" rel="noopener noreferrer">Open Chrome Web Store</a>
            </Button>
          ) : null}
          <p className="mt-2 text-xs text-muted-foreground">
            Use a company profile and Selected tabs. Chrome shares the OpenClaw tab group with the trusted browser runtime. Remove a tab from that group to end its access.
          </p>
        </div>
        {status.profiles.filter(({ driver }) => driver !== "extension").map((profile) => (
          <div className="rounded-xl border border-border p-3 text-sm" key={profile.name}>
            <p className="font-medium">{profile.driverLabel}</p>
            <p className="mt-1 text-xs text-muted-foreground">{profile.running ? `${profile.tabCount ?? 0} open tabs on the host` : "Stopped"}</p>
          </div>
        ))}
      </div> : null}
      <p role="status" className="text-xs text-muted-foreground">{toolStatus}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => {
          setRevision((value) => value + 1);
          void refreshTools();
        }}><RefreshCw className="mr-1.5 size-4" /> Check connection</Button>
        <Button type="button" size="sm" disabled={!canConnectBrowserAccount} onClick={onOpenBrowserAccount}>Connect isolated browser</Button>
      </div>
      {!canConnectBrowserAccount ? <p className="text-xs text-muted-foreground">Secure task-bound browser access is unavailable on this Gateway.</p> : null}
    </>
  );
}

function BrowserConnection({ account, agentId, memberNames, onRefresh }: {
  account: SecureBrowserAccountView;
  agentId: string;
  memberNames: string[];
  onRefresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const allowed = account.allowedAgentIds.includes(agentId);
  const updateAccess = async () => {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/accounts/browser-accounts", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-employee-access", accountId: account.id, workspaceId: account.workspaceId,
          agentId, granted: !allowed })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "OpenClaw did not confirm access.");
      await onRefresh();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Unable to update access.");
    } finally {
      setBusy(false);
    }
  };
  const openLiveView = () => {
    const popup = window.open("about:blank", "_blank");
    if (!popup) { setMessage("Allow the Live View pop-up and try again."); return; }
    prepareSecureBrowserPopup(popup);
    void startSecureLiveView(account.id, account.workspaceId).then((launchUrl) => {
      popup.opener = null;
      popup.location.href = launchUrl;
    }).catch((cause: unknown) => {
      popup?.close();
      setMessage(cause instanceof Error ? cause.message : "Unable to open Live View.");
    });
  };

  return (
    <section className="rounded-xl border border-border p-3">
      <p className="text-sm font-medium">{account.serviceName}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {account.connectionStatus === "connected" && account.verificationSource === "provider_verified" ? "Verified browser account" : "Browser login needs attention"}
        {memberNames.length ? ` · ${memberNames.join(", ")}` : ""}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={openLiveView}>Open Live View</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void updateAccess()}>{allowed ? "Remove employee access" : "Grant employee access"}</Button>
      </div>
      {message ? <p role="alert" className="mt-2 text-xs text-destructive">{message}</p> : null}
    </section>
  );
}
