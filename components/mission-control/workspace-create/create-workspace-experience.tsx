"use client";

import { FileText, Github, Globe2, Loader2, Sparkles } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AgentOsSurfaceTheme } from "@/components/ui/design-system";
import type { WorkspaceCreateResult } from "@/lib/agentos/contracts";
import { deriveProjectNameFromText } from "@/lib/workspace-naming";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  firstWorkspace?: boolean;
  surfaceTheme: AgentOsSurfaceTheme;
  onWorkspaceCreated: (result: WorkspaceCreateResult) => void;
  onOpenModelSetup?: () => void;
};

type Source = "website" | "repository";

function newWorkspaceRequestId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // Web Crypto's random bytes also work on the local HTTP LAN surface.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function CreateWorkspaceExperience({
  open, onOpenChange, firstWorkspace, surfaceTheme, onWorkspaceCreated, onOpenModelSetup
}: Props) {
  const formId = useId();
  const filesId = useId();
  const focusReturn = useRef<HTMLElement | null>(null);
  const submitting = useRef(false);
  const [brief, setBrief] = useState("");
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [repository, setRepository] = useState("");
  const [expanded, setExpanded] = useState<Source[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [phase, setPhase] = useState<"creating" | "attaching" | null>(null);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<WorkspaceCreateResult | null>(null);

  const compactBrief = brief.trim();
  const nameFromBrief = compactBrief.length <= 44 && !/[.!?\n]/.test(compactBrief)
    ? compactBrief
    : deriveProjectNameFromText(compactBrief) ?? "";
  const suggestedName = nameFromBrief || deriveProjectNameFromText(website || repository) || "";
  const projectName = name.trim() || suggestedName;
  const needsName = Boolean(compactBrief && !suggestedName);
  const requestIdentity = useRef<{ key: string; id: string } | null>(null);
  const controlsLocked = phase !== null || created !== null;

  function finish(result: WorkspaceCreateResult) {
    onWorkspaceCreated(result);
    onOpenChange(false);
    setBrief("");
    setName("");
    setWebsite("");
    setRepository("");
    setExpanded([]);
    setFiles([]);
    setCreated(null);
    setError("");
    if (requestIdentity.current) {
      try { sessionStorage.removeItem(requestIdentity.current.key); } catch { /* storage may be unavailable */ }
    }
    requestIdentity.current = null;
  }

  async function createWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!projectName || submitting.current) return;
    submitting.current = true;
    setError("");
    let result = created;
    try {
      if (!result) {
        setPhase("creating");
        const request = {
          experience: "manager-first",
          name: projectName,
          brief: compactBrief !== projectName ? compactBrief : undefined,
          website: website.trim() || undefined,
          repository: repository.trim() || undefined
        };
        const digest = crypto.subtle
          ? await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(request)))
          : null;
        const signature = digest
          ? Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
          : `lan:${projectName.toLowerCase()}`;
        const key = `agentos:workspace-create:${signature}`;
        let requestId = requestIdentity.current?.key === key ? requestIdentity.current.id : newWorkspaceRequestId();
        try {
          requestId = sessionStorage.getItem(key) ?? requestId;
          sessionStorage.setItem(key, requestId);
        } catch { /* the current request can still proceed */ }
        requestIdentity.current = { key, id: requestId };
        const response = await fetch("/api/workspaces", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...request, requestId })
        });
        const payload = await response.json() as WorkspaceCreateResult & { error?: string | { message: string } };
        if (!response.ok || !payload.nativeConfirmed || !payload.primaryAgentId) {
          throw new Error(
            (typeof payload.error === "string" ? payload.error : payload.error?.message) ??
            payload.warnings?.[0] ?? "OpenClaw could not confirm the workspace manager. Retry to check the same request."
          );
        }
        result = payload;
        setCreated(result);
      }

      if (files.length > 0) {
        setPhase("attaching");
        const workspaceId = result.workspaceId;
        const uploads = await Promise.allSettled(files.map(async (file) => {
          const body = new FormData();
          body.set("document", file);
          const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/knowledge`, {
            method: "POST",
            body
          });
          if (!response.ok) {
            const payload = await response.json() as { error?: string };
            throw new Error(payload.error ?? "Upload failed.");
          }
        }));
        const failures = uploads.flatMap((upload, index) => upload.status === "rejected"
          ? [{ file: files[index], message: upload.reason instanceof Error ? upload.reason.message : "Upload failed." }]
          : []);
        if (failures.length > 0) {
          setFiles(failures.map(({ file }) => file));
          setError(failures.map(({ file, message }) => `${file.name} — ${message}`).join("\n"));
          return;
        }
      }

      finish(result);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not create the workspace.");
    } finally {
      setPhase(null);
      submitting.current = false;
    }
  }

  return (
    <MissionControlDialogShell
      open={open}
      onOpenChange={(next) => {
        if (submitting.current) return;
        if (!next && created) finish(created);
        else onOpenChange(next);
      }}
      onCloseAutoFocus={(event) => {
        if (!focusReturn.current?.isConnected) return;
        event.preventDefault();
        focusReturn.current.focus();
      }}
      title={firstWorkspace ? "Welcome to AgentOS" : "New workspace"}
      description="Give your Workspace Manager a project to work on."
      surfaceTheme={surfaceTheme}
      icon={Sparkles}
      variant="quiet"
      contentClassName="sm:h-auto sm:w-[min(92vw,560px)] sm:grid-rows-[auto_minmax(0,auto)_auto]"
      bodyClassName="px-5 py-5 sm:px-7"
      disableOutsideDismiss={controlsLocked}
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          {created && phase === null ? (
            <Button type="button" variant="ghost" className="min-h-11" onClick={() => finish(created)}>Open workspace</Button>
          ) : null}
          <Button
            type="submit"
            form={formId}
            disabled={!projectName || phase !== null}
            className="min-h-11 w-full flex-1 sm:w-auto sm:flex-none"
          >
            {phase ? <Loader2 aria-hidden className="mr-2 size-4 motion-safe:animate-spin" /> : null}
            {phase === "creating" ? "Creating workspace…" : phase === "attaching" ? "Adding files…" : created ? "Retry files" : "Create workspace"}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={createWorkspace} className="space-y-4" aria-busy={phase !== null}>
        <div className="space-y-2">
          <label htmlFor={`${formId}-brief`} className="block text-sm font-semibold">What are you working on?</label>
          <Textarea
            id={`${formId}-brief`}
            autoFocus
            ref={(element) => {
              if (element && !focusReturn.current && document.activeElement instanceof HTMLElement) {
                focusReturn.current = document.activeElement;
              }
            }}
            rows={3}
            maxLength={4000}
            disabled={controlsLocked}
            value={brief}
            onChange={(event) => setBrief(event.target.value)}
            placeholder="Enter a project name or describe what you want to do."
            className="min-h-24 resize-y text-base"
          />
        </div>
        {needsName || name ? (
          <div className="space-y-2">
            <label htmlFor={`${formId}-name`} className="block text-sm font-medium">Project name</label>
            <Input id={`${formId}-name`} value={name} onChange={(event) => setName(event.target.value)} maxLength={44} disabled={controlsLocked} className="min-h-11 text-base" required={needsName} />
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1">
          {([{ key: "website", label: "Website", icon: Globe2 }, { key: "repository", label: "GitHub", icon: Github }] as const).map(({ key, label, icon: Icon }) => (
            <Button
              key={key}
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 text-muted-foreground"
              aria-expanded={expanded.includes(key)}
              aria-controls={expanded.includes(key) ? `${formId}-${key}` : undefined}
              disabled={controlsLocked}
              onClick={() => setExpanded((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])}
            >
              <Icon aria-hidden className="mr-1.5 size-4" /> {label}
            </Button>
          ))}
          <Button type="button" variant="ghost" size="sm" className="min-h-11 text-muted-foreground" disabled={controlsLocked} onClick={() => document.getElementById(filesId)?.click()}>
            <FileText aria-hidden className="mr-1.5 size-4" /> Files
          </Button>
          <input id={filesId} type="file" multiple hidden onChange={(event) => {
            const selected = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            setFiles((current) => [...current, ...selected].slice(0, 5));
            if (files.length + selected.length > 5) setError("Choose up to five documents.");
          }} />
        </div>
        {expanded.includes("website") ? (
          <div className="space-y-2">
            <label htmlFor={`${formId}-website`} className="block text-sm font-medium">Website URL</label>
            <Input id={`${formId}-website`} type="url" value={website} onChange={(event) => setWebsite(event.target.value)} placeholder="https://example.com" maxLength={2048} disabled={controlsLocked} className="min-h-11 text-base" />
          </div>
        ) : null}
        {expanded.includes("repository") ? (
          <div className="space-y-2">
            <label htmlFor={`${formId}-repository`} className="block text-sm font-medium">Repository URL</label>
            <Input id={`${formId}-repository`} type="url" value={repository} onChange={(event) => setRepository(event.target.value)} placeholder="https://github.com/organization/project" maxLength={2048} disabled={controlsLocked} className="min-h-11 text-base" />
          </div>
        ) : null}
        {files.length > 0 ? (
          <ul className="space-y-1 text-sm">
            {files.map((file, index) => (
              <li key={`${file.name}:${index}`} className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2">
                <span className="min-w-0 truncate">{file.name}</span>
                {controlsLocked ? null : (
                  <Button type="button" size="sm" variant="ghost" className="min-h-11" aria-label={`Remove ${file.name}`} onClick={() => setFiles((current) => current.filter((_, candidate) => candidate !== index))}>Remove</Button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        <p role="status" className="sr-only">{phase === "creating" ? "Waiting for OpenClaw to confirm the manager." : phase === "attaching" ? "Adding source documents." : ""}</p>
        {error ? <p role="alert" className="whitespace-pre-line text-sm text-destructive">{error}</p> : null}
        {error && !created && /model|provider|inference/i.test(error) && onOpenModelSetup ? (
          <Button type="button" variant="secondary" className="min-h-11" onClick={onOpenModelSetup}>Open model setup</Button>
        ) : null}
      </form>
    </MissionControlDialogShell>
  );
}
