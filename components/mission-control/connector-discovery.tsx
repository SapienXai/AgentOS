"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { PluginCatalogProjection } from "@/lib/openclaw/domains/plugin-catalog";

const directories = [
  ["integrations", "Integrations"], ["channels", "Channels"], ["productivity", "Productivity"],
  ["developer-tools", "Developer tools"], ["voice", "Voice and meetings"],
  ["inbox-collaboration", "Inbox and collaboration"], ["security", "Security"]
] as const;

export function ConnectorDiscovery() {
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [category, setCategory] = useState("integrations");
  const [community, setCommunity] = useState(false);
  const [cursor, setCursor] = useState("");
  const [revision, setRevision] = useState(0);
  const [catalog, setCatalog] = useState<PluginCatalogProjection | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      view: "connector-discovery", category, query: submittedQuery, intent: community ? "all" : "official", pageSize: "12"
    });
    if (cursor) params.set("cursor", cursor);
    void fetch(`/api/openclaw/capabilities?${params}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Plugin catalog unavailable");
        const payload = await response.json() as { pluginCatalog: PluginCatalogProjection };
        if (!controller.signal.aborted) setCatalog(payload.pluginCatalog);
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [category, community, cursor, revision, submittedQuery]);

  const retry = () => {
    setError(false);
    setCatalog(null);
    setRevision((value) => value + 1);
  };

  return (
    <div className="space-y-3">
      <form className="flex flex-wrap gap-2" onSubmit={(event) => {
        event.preventDefault();
        setCursor("");
        setSubmittedQuery(query.trim());
        retry();
      }}>
        <Input aria-label="Search OpenClaw plugins" value={query} onChange={(event) => setQuery(event.target.value)}
          maxLength={200} className="min-h-11 min-w-40 flex-1 text-base sm:text-sm" placeholder="Search plugins" />
        <Button type="submit" className="min-h-11">Search</Button>
      </form>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select aria-label="Plugin category" value={category} className="min-h-11 rounded-lg border border-border bg-background px-2" onChange={(event) => {
          setCategory(event.target.value);
          setCursor("");
          retry();
        }}>
          {directories.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <label className="inline-flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={community} onChange={(event) => {
            setCommunity(event.target.checked);
            setCursor("");
            retry();
          }} /> Include community plugins
        </label>
      </div>
      {!catalog || catalog.state !== "ready" ? (
        <div role="status" className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
          {error ? "OpenClaw plugin discovery is unavailable." : catalog?.recovery ?? "Reading the OpenClaw plugin catalog…"}
          {error || catalog ? <Button type="button" variant="ghost" onClick={retry}>Try again</Button> : null}
        </div>
      ) : null}
      {catalog?.items.length ? <ul className="space-y-2">
        {catalog.items.map(({ id, catalog: item, local }) => (
          <li key={id} className="rounded-xl border border-border p-3 text-sm">
            <p className="font-medium">{item.name}</p>
            <p className="mt-0.5 break-all text-xs text-muted-foreground">
              {item.official ? "Official" : "Community"} · {item.packageName ?? "Package not reported"}{item.latestVersion ? ` · ${item.latestVersion}` : ""}
            </p>
            {item.summary ? <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{item.summary}</p> : null}
            <p className="mt-2 text-xs font-medium">{local.present ? (local.enabled ? "Installed · enabled" : "Installed · disabled") : "Installation review required"}</p>
          </li>
        ))}
      </ul> : catalog?.state === "ready" ? <p role="status" className="text-xs text-muted-foreground">No matching plugins.</p> : null}
      <div className="flex flex-wrap gap-2">
        {catalog?.nextCursor ? <Button type="button" variant="secondary" onClick={() => {
          setCursor(catalog.nextCursor ?? "");
          retry();
        }}>Next page</Button> : null}
        <Button asChild variant="ghost"><a href="https://docs.openclaw.ai/tools/plugin" target="_blank" rel="noopener noreferrer">Review native installation</a></Button>
        <Button asChild variant="ghost"><a href="https://clawhub.ai/" target="_blank" rel="noopener noreferrer">Explore ClawHub</a></Button>
      </div>
    </div>
  );
}
