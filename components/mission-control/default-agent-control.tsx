"use client";

import { PikoLoader } from "@/components/ui/piko-loader";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import type { ModelManagementSnapshot } from "@/lib/openclaw/domains/model-management";

export function DefaultAgentControl({ defaultAgent, agentId, onChange }: {
  defaultAgent: NonNullable<ModelManagementSnapshot["defaultAgent"]>;
  agentId?: string;
  onChange: (id: string) => void;
}) {
  const [selection, setSelection] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedId = agentId ?? (selection || defaultAgent.id || "");
  const isDefault = Boolean(selectedId && defaultAgent.id === selectedId);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/agents/default", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: selectedId })
      });
      const result = await response.json() as { defaultAgentId?: string; error?: string };
      if (!response.ok || result.defaultAgentId !== selectedId) {
        throw new Error(result.error || "OpenClaw could not confirm the default agent.");
      }
      setSelection("");
      onChange(result.defaultAgentId);
      toast.success("OpenClaw default agent updated.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "OpenClaw could not change the default agent.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="OpenClaw default agent" className="space-y-2 rounded-xl border border-border bg-muted/25 p-3">
      <PikoLoader open={saving} title="Saving default agent" description="Updating OpenClaw." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">OpenClaw default agent</p>
          <p className="text-xs text-muted-foreground">Used by OpenClaw when no agent is selected.</p>
        </div>
        {agentId && isDefault ? <span className="text-xs font-medium text-muted-foreground" role="status">Current default</span> : null}
        {agentId && !isDefault ? (
          <Button type="button" size="sm" variant="secondary" className="min-h-11" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Set as default agent"}
          </Button>
        ) : null}
      </div>
      {!agentId ? (
        <div className="flex flex-wrap gap-2">
          <select aria-label="Choose default agent" className="min-h-11 min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-sm" value={selectedId} onChange={(event) => setSelection(event.target.value)} disabled={saving}>
            <option value="" disabled>Choose an agent</option>
            {defaultAgent.options.map(({ id, name }) => <option key={id} value={id}>{name === id ? name : `${name} (${id})`}</option>)}
          </select>
          <Button type="button" size="sm" variant="secondary" className="min-h-11" disabled={saving || isDefault || !selectedId} onClick={() => void save()}>
            {saving ? "Saving…" : "Save default agent"}
          </Button>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </section>
  );
}
