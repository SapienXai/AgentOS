import { useState } from "react";
import Link from "next/link";
import { Brain, ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { PikoLoader } from "@/components/ui/piko-loader";
import { invalidateModelCatalogCache, useModelCatalog } from "@/hooks/use-model-catalog";
import type { AgentRecord, MissionControlSnapshot } from "@/lib/agentos/contracts";
import { isSelectableModel } from "@/lib/openclaw/domains/model-management";
import { modelsHref } from "@/lib/openclaw/domains/models-navigation";
import { resolveAgentModelLabel } from "@/lib/openclaw/presenters";
import { findTaskReasoningModel } from "@/lib/openclaw/task-reasoning";
import type { ChatThinking } from "./agent-chat-runner";

export function chatModelContext(snapshot: MissionControlSnapshot, agent: AgentRecord, sessionId?: string | null) {
  const matches = sessionId ? snapshot.runtimes.filter(row =>
    row.source === "session" && row.agentId === agent.id && row.sessionId === sessionId
  ) : [];
  const session = matches.length === 1 ? matches[0] : undefined;
  const modelId = session?.modelId || agent.modelId;
  const levels = findTaskReasoningModel(snapshot.models, modelId)?.thinkingLevels ?? [];
  return {
    session, modelId, label: resolveAgentModelLabel(modelId, snapshot.models),
    levels: levels.filter((level): level is { id: ChatThinking; label: string } =>
      ["off", "minimal", "low", "medium", "high"].includes(level.id))
  };
}

export function AgentChatModel({ context, agent, snapshot, thinking, onThinking, busy, onSnapshotChange, onRefresh }: {
  context: ReturnType<typeof chatModelContext>;
  agent: AgentRecord;
  snapshot: MissionControlSnapshot;
  thinking?: ChatThinking;
  onThinking: (level?: ChatThinking) => void;
  busy: boolean;
  onSnapshotChange?: (update: (current: MissionControlSnapshot) => MissionControlSnapshot) => void;
  onRefresh?: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selection, setSelection] = useState("");
  const [error, setError] = useState("");
  const { session, levels, label } = context;
  const catalog = useModelCatalog({ enabled: open && Boolean(session?.key) && !busy, snapshot, agentId: agent.id, sessionKey: session?.key });
  const available = catalog.models.filter(isSelectableModel);
  const confirmed = catalog.selection?.scope === "session" &&
    catalog.selection.agentId === agent.id && catalog.selection.sessionKey === session?.key &&
    catalog.selection.effectiveStatus === "known" && !catalog.error && !catalog.stale;
  const inherit = selection === ":inherit";
  const canSave = confirmed && !busy && !saving && !catalog.isLoading &&
    (inherit ? catalog.selection?.overrideSource === "user" : available.some(m => m.id === selection));
  const save = async () => {
    if (!canSave || !session?.key) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/sessions/model", {
        method: "POST", signal: AbortSignal.timeout(30_000), headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: agent.id, sessionKey: session.key,
          ...(inherit ? { action: "inherit" } : { action: "set", modelId: selection }) })
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "Session model change unconfirmed.");
      onThinking(undefined);
      invalidateModelCatalogCache();
      if (result.snapshot && onSnapshotChange) onSnapshotChange(() => result.snapshot);
      else await onRefresh?.();
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error && reason.name === "Error" ? reason.message :
        "Model change unconfirmed. Check the session before trying again.");
    } finally {
      setSaving(false);
    }
  };
  const level = levels.find(item => item.id === thinking);
  return (
    <Dialog open={open} onOpenChange={value => {
      if (!saving) { setOpen(value); setSelection(""); setError(""); }
    }}>
      <DialogTrigger asChild>
        <button type="button" className="chat-model" aria-label={`Model and reasoning · ${label} · ${level?.label ?? "OpenClaw default"}`}>
          <span className="truncate">{label}</span><ChevronDown aria-hidden className="size-3.5 shrink-0" />
          <span className="chat-level" data-selected={level ? true : undefined}>
            <Brain aria-hidden className="size-4" />
            <span className="truncate">{level?.label ?? "Default"}</span>
            <ChevronDown aria-hidden className="size-3" />
          </span>
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-sm rounded-2xl">
        <DialogTitle>Model and reasoning</DialogTitle>
        <DialogDescription>{session?.modelId ? "Session model" : "Agent configuration"} · {label}</DialogDescription>
        {busy ? <p className="text-sm text-muted-foreground">Model changes are available when this conversation is idle.</p>
          : !session?.key ? <p className="text-sm text-muted-foreground">Session model unavailable until OpenClaw confirms this conversation.</p>
          : catalog.isLoading || saving ? <PikoLoader open inline title={saving ? "Saving model" : "Loading models"} description="Checking this session with OpenClaw." />
          : !confirmed ? <p className="text-sm" role="status">Session model unconfirmed. <button type="button" className="underline" onClick={() => void catalog.refresh(true)}>Check again</button></p>
          : <label className="grid gap-2 text-sm font-medium">Session model
            <select className="min-h-11 w-full rounded-lg border bg-background px-2 text-base" value={selection} onChange={event => setSelection(event.target.value)}>
              <option value="">Keep current model</option>
              {catalog.selection?.overrideSource === "user" && <option value=":inherit">Inherit agent model</option>}
              {available.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
            </select>
          </label>}
        <Link href={modelsHref(null, agent.id)} className="w-fit text-sm text-primary underline">Manage agent models</Link>
        <label className="grid gap-2 text-sm font-medium">Thinking for next message
          <select className="min-h-11 w-full rounded-lg border bg-background px-2 text-base" value={level?.id ?? ""}
            disabled={!levels.length || Boolean(selection) || saving}
            onChange={event => onThinking(levels.find(value => value.id === event.target.value)?.id)}>
            <option value="">OpenClaw default</option>
            {levels.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        {!levels.length && <p className="text-sm text-muted-foreground">No supported thinking levels reported for this model.</p>}
        {selection && <p className="text-sm text-muted-foreground">Changing the session model resets your next message to OpenClaw defaults.</p>}
        {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
        {selection ? <Button type="button" disabled={!canSave} onClick={save}>Save session model</Button>
          : <Button type="button" onClick={() => setOpen(false)}>Done</Button>}
      </DialogContent>
    </Dialog>
  );
}
