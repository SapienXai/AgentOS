"use client";

import { useId, useState } from "react";
import { Blocks, Search, Telescope } from "lucide-react";

import { AccountIcon } from "@/components/mission-control/account-icon";
import { SurfaceIcon } from "@/components/mission-control/surface-icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { connectorCategories, hasConnectorConnection, type ConnectorCategory, type ConnectorEntry } from "@/lib/agentos/integrations/connector-catalog";
import { cn } from "@/lib/utils";

export function ConnectorPicker({ apps, loading, catalogError, onRetry, onSelect }: {
  apps: ConnectorEntry[];
  loading: boolean;
  catalogError: boolean;
  onRetry: () => void;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ConnectorCategory>("All");
  const [expanded, setExpanded] = useState(false);
  const pickerId = useId();
  const search = query.trim().toLowerCase();
  const matches = apps.filter((app) => (category === "All" || app.category === category) &&
    (!search || [app.name, app.id, app.category].some((field) => field.toLowerCase().includes(search))));
  const featuredOnly = !expanded && !search && category === "All";
  const displayed = featuredOnly ? matches.filter((app) => app.featured || hasConnectorConnection(app)) : matches;

  return (
    <>
      <label className="relative block">
        <span className="sr-only">Search apps</span>
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground" />
        <Input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
          placeholder="Search apps" className="min-h-11 rounded-xl bg-background/50 pl-9 text-base sm:text-sm" />
      </label>
      <div role="group" aria-label="App categories" className="flex flex-wrap gap-x-1 gap-y-1">
        {connectorCategories.map((item) => (
          <button key={item} type="button" aria-pressed={category === item} onClick={() => setCategory(item)}
            className={cn("min-h-11 rounded-lg px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-primary sm:min-h-8 sm:px-2.5",
              category === item ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-muted")}>{item}</button>
        ))}
      </div>
      {displayed.length ? (
        <ul aria-label="Apps" className="grid grid-cols-3 gap-1.5 sm:gap-2">
          {displayed.map((app) => (
            <li key={app.id} className="min-w-0">
              <button type="button" aria-label={`Open ${app.name}`} aria-describedby={`${pickerId}-${app.id}`} onClick={() => onSelect(app.id)}
                className="flex h-full min-h-[82px] w-full flex-col items-center justify-center gap-1 rounded-xl border border-border bg-background px-1.5 py-1.5 text-center text-foreground hover:border-primary/40 hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary sm:min-h-[88px]">
                {app.kind === "channel" || app.kind === "built-in" ? <SurfaceIcon provider={app.id} className="size-9 bg-transparent shadow-none" /> :
                  <AccountIcon localOnly serviceId={app.id} serviceName={app.name} className="size-9 bg-transparent shadow-none" />}
                <span className="max-w-full break-words text-xs font-semibold leading-tight sm:text-sm">{app.name}</span>
                <span id={`${pickerId}-${app.id}`} className={cn("text-[10px] leading-tight text-muted-foreground",
                  (hasConnectorConnection(app) || app.status === "Running") && "text-emerald-700 dark:text-emerald-300")}>{app.status}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="rounded-xl border border-dashed border-border px-3 py-5 text-center text-sm text-muted-foreground">
          {loading ? "Checking OpenClaw’s catalog…" : "No matching apps."}
        </p>
      )}
      {catalogError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <p role="status">OpenClaw could not confirm the full channel catalog.</p>
          <Button type="button" variant="ghost" onClick={onRetry}>Retry</Button>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-x-1 border-t border-border/70 pt-1 sm:flex sm:flex-wrap">
        {featuredOnly ? <Button type="button" variant="ghost" className="min-h-11 px-2 text-xs" onClick={() => setExpanded(true)}>Browse all apps</Button> : null}
        <Button type="button" variant="ghost" className="min-h-11 px-2 text-xs" onClick={() => onSelect("discover")}><Telescope aria-hidden="true" className="mr-1 size-4" />Explore plugins</Button>
        <Button type="button" variant="ghost" className="min-h-11 px-2 text-xs" onClick={() => onSelect("mcp")}><Blocks aria-hidden="true" className="mr-1 size-4" />Add MCP server</Button>
        {!displayed.some((app) => app.id === "website") ? <Button type="button" variant="ghost" className="min-h-11 px-2 text-xs" onClick={() => onSelect("website")}>Connect website</Button> : null}
      </div>
    </>
  );
}
