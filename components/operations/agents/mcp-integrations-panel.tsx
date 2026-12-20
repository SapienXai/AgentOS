"use client";

import { useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Server = {
  name: string;
  host: string | null;
  transport: "streamable-http" | "sse" | "stdio" | "unknown";
  enabled: boolean;
  auth: "none" | "shared" | "per-requester";
  sharedSignIn?: keyof typeof sharedSignInLabels | null;
  editable: boolean;
};

const sharedSignInLabels = {
  authorized: "Shared sign-in verified at last refresh.",
  "requires-authorization": "Shared sign-in needs authorization.",
  "pending-authorization": "Shared sign-in is awaiting approval.",
  unauthenticated: "Shared sign-in is required."
};

type EffectiveTool = { id: string; available: boolean; serverName?: string };

export function McpIntegrationsPanel({ agentAccess, effectiveTools, initiallyOpen = false, preset }: {
  agentAccess?: {
    deniedTools: string[];
    update: (pattern: string, disconnect: boolean) => Promise<{ pending: boolean; effectiveTools: EffectiveTool[] | null }>;
  };
  effectiveTools?: EffectiveTool[] | null;
  initiallyOpen?: boolean;
  preset?: { name: string; url: string };
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [revision, setRevision] = useState(0);
  const [inventory, setInventory] = useState<{ servers: Server[]; controlUiUrl?: string | null } | null>(null);
  const servers = inventory?.servers;
  const [readError, setReadError] = useState("");
  const [message, setMessage] = useState("");
  const [accessError, setAccessError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<{ server?: Server }>();
  const [confirmation, setConfirmation] = useState<{ action: "remove" | "logout"; name: string }>();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = false;
    let retryOnReturn = false;
    async function readInventory() {
      if (pending || controller.signal.aborted) return;
      pending = true;
      clearTimeout(timer);
      retryOnReturn = true;
      try {
        const response = await fetch("/api/integrations/mcp", { cache: "no-store", signal: controller.signal });
        const result = await response.json() as {
          servers?: Server[]; controlUiUrl?: string | null; recheckAfterMs?: number; error?: string;
        };
        if (controller.signal.aborted) return;
        if (!response.ok || !Array.isArray(result.servers)) {
          setInventory(null);
          retryOnReturn = response.status >= 500;
          setReadError(response.status === 401 || response.status === 403
            ? "MCP configuration is available to authorized operators."
            : (result.error || "OpenClaw could not read the MCP inventory."));
          return;
        }
        setReadError("");
        setInventory({ servers: result.servers, controlUiUrl: result.controlUiUrl });
        retryOnReturn = result.servers.some(server => server.auth === "shared" && server.sharedSignIn !== "authorized");
        // Only OpenClaw knows when the shared OAuth evidence expires.
        if (result.recheckAfterMs && result.recheckAfterMs > 0) {
          timer = setTimeout(() => {
            setInventory(current => current && {
              ...current,
              servers: current.servers.map(server => server.sharedSignIn === "authorized"
                ? { ...server, sharedSignIn: null } : server)
            });
            if (document.hidden) retryOnReturn = true;
            else void readInventory();
          }, Math.min(2_147_483_647, Math.max(1000, result.recheckAfterMs)));
        }
      } catch {
        if (!controller.signal.aborted) {
          setInventory(null);
          setReadError("OpenClaw could not read the MCP inventory.");
        }
      } finally {
        pending = false;
      }
    }
    function checkOnReturn() {
      if (retryOnReturn && !document.hidden) void readInventory();
    }
    void readInventory();
    window.addEventListener("focus", checkOnReturn);
    document.addEventListener("visibilitychange", checkOnReturn);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("focus", checkOnReturn);
      document.removeEventListener("visibilitychange", checkOnReturn);
    };
  }, [open, revision]);

  const refresh = () => {
    setReadError("");
    setInventory(null);
    setRevision((current) => current + 1);
  };

  const mutate = async (input: Record<string, unknown>, success: string) => {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/integrations/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "OpenClaw rejected the change.");
      setMessage(success);
      setForm(undefined);
      setConfirmation(undefined);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Refresh the inventory to check the result.");
    } finally {
      refresh();
      setBusy(false);
    }
  };

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const endpoint = String(fields.get("endpoint") ?? "").trim();
    void mutate({
      ...(form?.server ? { action: "edit", name: form.server.name } :
        { action: "create", name: String(fields.get("name")).trim(), oauth: fields.has("oauth") }),
      ...(endpoint ? { endpoint } : {}),
      enabled: fields.has("enabled"),
      transport: fields.get("transport")
    }, "OpenClaw saved the server configuration.");
  };

  async function updateAgentServer(name: string, pattern: string, disconnect: boolean) {
    if (!agentAccess) return;
    setBusy(true);
    setAccessError("");
    setMessage("");
    try {
      const result = await agentAccess.update(pattern, disconnect);
      const available = result.effectiveTools?.some((tool) => tool.serverName === name && tool.available);
      setMessage(result.pending || available === undefined
        ? `Refresh to confirm ${name} access for this agent.`
        : disconnect && !available ? `${name} disconnected from this agent.`
          : !disconnect && available ? `OpenClaw lists tools from ${name} for this agent. No tool was run.`
            : `OpenClaw reports ${name} is ${available ? "still available" : "unavailable"} to this session.`);
    } catch (error) {
      setAccessError(error instanceof Error ? error.message : "Could not update this agent’s MCP access.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details open={open} className="border-t border-border/70 pt-3" onToggle={(event) => {
      setOpen(event.currentTarget.open);
      if (!event.currentTarget.open) setInventory(null);
    }}>
      <summary className="cursor-pointer text-xs font-semibold">MCP integrations</summary>
      {open ? (
        <div className="mt-2 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-muted-foreground">Manage servers configured on this OpenClaw Gateway.</p>
            <div className="flex flex-wrap gap-2">
              {servers ? <Button type="button" size="sm" variant="secondary" disabled={busy || (preset !== undefined && servers.some((server) => server.name === preset.name))}
                onClick={() => { setConfirmation(undefined); setForm({}); }}>{preset ? "Review setup" : "Add server"}</Button> : null}
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={refresh}>Refresh</Button>
            </div>
          </div>
          <p role="status" className={message ? "text-muted-foreground" : "sr-only"}>{message}</p>
          {accessError ? <p role="alert" className="text-destructive">{accessError}</p> : null}
          {readError ? <p role="status" className="text-muted-foreground">{readError}</p> : null}
          {!servers && !readError ? <p role="status" className="text-muted-foreground">Loading MCP inventory…</p> : null}
          {servers?.length === 0 ? <p className="text-muted-foreground">No servers are configured.</p> : null}
          {servers?.length ? (
            <ul className="space-y-2">
              {servers.map((server) => {
                const prefix = `${server.name.toLowerCase()}__`;
                const pattern = `${prefix}*`;
                const serverTools = effectiveTools?.filter((tool) => tool.serverName === server.name);
                const disconnected = agentAccess?.deniedTools.includes(pattern) === true;
                const namespaceVerified = /^[a-z][a-z0-9-]{0,29}$/.test(server.name) &&
                  !servers.some(({ name }) => name !== server.name && (name.toLowerCase() === server.name || name.toLowerCase().startsWith(prefix))) &&
                  !serverTools?.some((tool) => !tool.id.toLowerCase().startsWith(prefix)) &&
                  !effectiveTools?.some((tool) => tool.id.toLowerCase().startsWith(prefix) && tool.serverName !== server.name);
                const available = serverTools?.some((tool) => tool.available);
                return (
                  <li key={server.name} className="rounded-xl border border-border bg-background/65 px-3 py-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <p className="break-words font-medium">{server.name}</p>
                        <p className="break-all text-muted-foreground">
                          {server.host ? `${server.host} · ` : ""}{server.transport} · {server.enabled ? "Enabled" : "Disabled"}
                        </p>
                        {agentAccess && <p className="text-muted-foreground">
                          {disconnected ? "Disconnected from this agent"
                            : !server.enabled ? "Server disabled"
                            : server.auth === "shared" && server.sharedSignIn !== "authorized" ? "Check shared sign-in before use"
                            : !effectiveTools ? "Agent access unverified"
                            : available ? "Tools listed for this agent · Task execution unverified"
                            : "No available tools reported for this agent"}
                        </p>}
                        {server.auth === "shared" ? (
                          <>
                            <p className="text-muted-foreground" aria-live="polite">
                              {server.sharedSignIn ? sharedSignInLabels[server.sharedSignIn] : "Shared sign-in status unavailable."}
                            </p>
                            <p className="text-muted-foreground">
                              {inventory?.controlUiUrl ? <a className="underline underline-offset-2" href={inventory.controlUiUrl}
                                target="_blank" rel="noopener noreferrer">Open OpenClaw MCP settings (opens in a new tab)</a>
                                : "Manage this sign-in in the OpenClaw Control UI."}
                            </p>
                          </>
                        ) : null}
                        {server.auth === "per-requester" ? <p className="text-muted-foreground">
                          OpenClaw authorizes each requester in their native session.
                        </p> : null}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {agentAccess && namespaceVerified && (available || disconnected) ? (
                          <Button type="button" size="sm" variant="secondary"
                            disabled={busy || (disconnected && (!server.enabled ||
                              (server.auth === "shared" && server.sharedSignIn !== "authorized")))}
                            onClick={() => void updateAgentServer(server.name, pattern, !disconnected)}>
                            {disconnected ? "Connect to agent" : "Disconnect"}
                          </Button>
                        ) : null}
                        {server.editable ? <>
                          <Button type="button" size="sm" variant="ghost" disabled={busy}
                            onClick={() => { setConfirmation(undefined); setForm({ server }); }}>Edit</Button>
                          <Button type="button" size="sm" variant="ghost" disabled={busy}
                            onClick={() => { setForm(undefined); setConfirmation({ action: "remove", name: server.name }); }}>Remove</Button>
                        </> : null}
                        {server.auth === "shared" ? <Button type="button" size="sm" variant="ghost" disabled={busy}
                          onClick={() => { setForm(undefined); setConfirmation({ action: "logout", name: server.name }); }}>Sign out</Button> : null}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {confirmation ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2.5">
              <p className="flex-1">{confirmation.action === "remove"
                ? `Remove ${confirmation.name} from the Gateway configuration?`
                : `Clear the shared OpenClaw sign-in for ${confirmation.name}?`}</p>
              <Button type="button" size="sm" variant="destructive" disabled={busy}
                onClick={() => void mutate(confirmation, confirmation.action === "remove" ? "Server removed." : "Shared credentials cleared.")}>
                {confirmation.action === "remove" ? "Remove server" : "Clear sign-in"}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmation(undefined)}>Cancel</Button>
            </div>
          ) : null}
          {form ? (
            <form key={form.server?.name ?? "new"} onSubmit={save} className="space-y-3 rounded-xl border border-border px-3 py-2.5">
              {form.server ? <p className="font-medium">Edit {form.server.name}</p> : (
                <label className="block space-y-1">Server name
                  <Input name="name" defaultValue={preset?.name} required maxLength={64} pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{0,63}" />
                </label>
              )}
              <label className="block space-y-1">{form.server ? "Replacement endpoint (optional)" : "Endpoint"}
                <Input name="endpoint" defaultValue={form.server ? undefined : preset?.url} type="url" required={!form.server} maxLength={2048} autoComplete="off" />
              </label>
              <label className="block space-y-1">Transport
                <select name="transport" defaultValue={form.server?.transport ?? "streamable-http"}
                  className="block h-9 rounded-md border border-input bg-background px-2 text-sm">
                  <option value="streamable-http">Streamable HTTP</option>
                  <option value="sse">SSE</option>
                </select>
              </label>
              <label className="flex items-center gap-2"><input name="enabled" type="checkbox" defaultChecked={form.server?.enabled ?? !preset} /> Enable on this Gateway</label>
              {!form.server ? <label className="flex items-center gap-2"><input name="oauth" type="checkbox" defaultChecked={Boolean(preset)} /> Requires OAuth sign-in</label> : null}
              {preset && !form.server ? <p className="text-muted-foreground">Saving adds a Gateway definition. Complete native sign-in and review the employee’s effective tools to verify access.</p> : null}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={busy}>Save server</Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setForm(undefined)}>Cancel</Button>
              </div>
            </form>
          ) : null}
          <div className="space-y-1">
            <p className="font-medium">MCP tools for the selected session</p>
            {effectiveTools?.length ? (
              <ul className="space-y-1 text-muted-foreground">
                {effectiveTools.map(({ id, available }) => (
                  <li key={id} className="break-words">{id} · {available ? "Listed for session" : "Denied by session"}</li>
                ))}
              </ul>
            ) : <p className="text-muted-foreground">{effectiveTools
              ? "OpenClaw currently reports no effective MCP tools for this session."
              : "OpenClaw has not verified MCP tools for the selected session."}</p>}
          </div>
        </div>
      ) : null}
    </details>
  );
}
