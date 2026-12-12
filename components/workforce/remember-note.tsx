"use client";

import { useRef, useState } from "react";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { useSurfaceTheme } from "@/components/ui/surface-theme-provider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export function RememberNote({ workspaceId, workspaceName, onSaved }: {
  workspaceId: string; workspaceName: string; onSaved?: () => void;
}) {
  const { surfaceTheme } = useSurfaceTheme();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);

  async function save(form: HTMLFormElement) {
    if (busy.current) return;
    const input = new FormData(form);
    const text = String(input.get("text") ?? "").trim();
    if (!text) return setError("Write a short note first.");
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await fetch("/api/workspaces/" + encodeURIComponent(workspaceId) + "/files", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remember", category: input.get("category"), text }),
        signal: AbortSignal.timeout(15000)
      });
      const response = await result.json();
      if (!result.ok || typeof response.added !== "boolean") {
        setError(response.error || "Check your workspace access and try again.");
        return;
      }
      setReceipt(response.added ? "Saved to shared memory." : "Already in shared memory.");
      setOpen(false);
      onSaved?.();
    } catch {
      setError("Save not confirmed. Check Memory or retry the same note.");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return <>
    <MissionControlDialogShell open={open} variant="quiet" surfaceTheme={surfaceTheme}
      title="Save to memory" description={"Shared with employees who can access " + workspaceName + "."}
      contentClassName="sm:max-w-lg sm:h-auto sm:max-h-[85dvh]"
      trigger={<Button type="button" variant="secondary" className="min-h-11">Save to memory</Button>}
      onOpenChange={next => {
        if (!busy.current) { setOpen(next); setError(""); if (next) setReceipt(""); }
      }}
      showCloseButton={!saving}
      footer={<Button type="submit" form="workspace-note" disabled={saving} className="min-h-11 w-full">
        {saving ? "Saving…" : "Save shared note"}
      </Button>}>
      <form id="workspace-note" className="space-y-4 text-sm" onSubmit={e => { e.preventDefault(); void save(e.currentTarget); }}>
        <div><label htmlFor="note-category" className="block font-medium">Type</label>
          <select id="note-category" name="category" className="mt-2 block min-h-11 w-full rounded-lg border border-border bg-card px-3 text-base" disabled={saving}>
            <option>Decision</option><option>Preference</option><option value="Project">Project detail</option>
          </select>
        </div>
        <div>
          <label htmlFor="note-text" className="font-medium">What should the team remember?</label>
          <Textarea id="note-text" name="text" aria-describedby="note-help" required maxLength={600} disabled={saving}
            rows={5} className="mt-2 text-base" placeholder="Use Monday as the start of each reporting week." />
          <p id="note-help" className="mt-2 text-xs leading-5 text-muted-foreground">
            Only this note is added to memory/decisions.md. Leave out secrets and private details. Recall depends on employee access.
          </p>
        </div>
        {error && <p role="alert">{error}</p>}
      </form>
    </MissionControlDialogShell>
    {receipt && <span role="status" className="text-sm">{receipt}</span>}
  </>;
}
