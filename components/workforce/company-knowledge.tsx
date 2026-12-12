"use client";

import { RememberNote } from "./remember-note";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, BookOpen, Brain, FileText, Globe2, Link2, Plus, ScrollText, Search, Table2, UsersRound } from "lucide-react";

import { EmployeeAvatar } from "@/components/workforce/employee-avatar";
import { SourceAssignments } from "@/components/workforce/source-assignments";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { KnowledgeImportDialog } from "@/components/workforce/knowledge-import-dialog";
import { PageHeader } from "@/components/operations/operations-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { FileView } from "@/components/operations/operations-data";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import { deferredSetupDocumentsKey, documentLabel, isAssignableDocument, knowledgeFormatFromPath, MAX_KNOWLEDGE_ASSIGNMENT_CHANGES } from "@/lib/agentos/domains/knowledge-import-formats";
import { redactSecretText } from "@/lib/security/redaction";
import { cn } from "@/lib/utils";

const groups = [
  { id: "documents", label: "Documents", icon: FileText, description: "Source material people and employees can use in this workspace." },
  { id: "profile", label: "Company profile", icon: BookOpen, description: "What this company does and what it aims to accomplish." },
  { id: "guidelines", label: "Guidelines", icon: ScrollText, description: "Working practices, decisions and recurring processes." },
  { id: "sources", label: "References", icon: Link2, description: "Saved links and references. Website contents stay at the source." },
  { id: "employees", label: "Employees", icon: UsersRound, description: "Review the sources assigned to each employee and their native memory." },
  { id: "memory", label: "Memory", icon: Brain, description: "Native memory files retained in the workspace." }
] as const;
export type KnowledgeGroup = typeof groups[number]["id"];
const sourceDate = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

const managedLabels: Record<string, string> = {
  "docs/brief.md": "Company brief",
  "docs/architecture.md": "How the workspace is organized",
  "docs/guidelines.md": "Working guidelines",
  "MEMORY.md": "Shared memory",
  "memory/decisions.md": "Decision history",
  "memory/blueprint.md": "Workspace plan"
};

export function knowledgeTitle(file: FileView) {
  return managedLabels[file.relativePath] ?? documentLabel(file.relativePath);
}

function groupFor(file: FileView): KnowledgeGroup | null {
  const { relativePath, category } = file;
  if (!file.source?.exists || relativePath.startsWith("agents/")) return null;
  if (relativePath === "docs/brief.md") return "profile";
  if (/^docs\/(?:working-)?guidelines(?:-[a-f0-9]{8})?\.md$/.test(relativePath)) return "guidelines";
  if (knowledgeFormatFromPath(relativePath) === "reference") return "sources";
  if (relativePath.startsWith("docs/")) return "documents";
  if (category === "memory") return "memory";
  return null;
}

export function CompanyKnowledge({ group, setGroup, workspaceName, files, employees, workspaceId, loading, surfaceTheme, onOpen, onChanged, onManageFiles, children }: {
  group: KnowledgeGroup;
  setGroup: (group: KnowledgeGroup) => void;
  workspaceName?: string;
  files: FileView[];
  employees: MissionControlSnapshot["agents"];
  workspaceId: string | null;
  loading: boolean;
  surfaceTheme: "dark" | "light";
  onOpen: (file: FileView) => void;
  onChanged: () => void;
  onManageFiles: () => void;
  children?: React.ReactNode;
}) {
  const [search, setSearch] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [pendingSetup, setPendingSetup] = useState<string[]>([]);
  useEffect(() => {
    let names: string[] = [];
    try {
      const stored = workspaceId ? JSON.parse(sessionStorage.getItem(deferredSetupDocumentsKey(workspaceId)) ?? "null") : null;
      if (Array.isArray(stored)) names = stored.filter((name): name is string => typeof name === "string").slice(0, 12);
    } catch { /* Recovery metadata is optional. */ }
    const frame = window.requestAnimationFrame(() => setPendingSetup(names));
    return () => window.cancelAnimationFrame(frame);
  }, [workspaceId]);
  const [assignment, setAssignment] = useState<FileView | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchMode, setBatchMode] = useState<"selected" | "shared" | null>(null);
  const assignmentTrigger = useRef<HTMLButtonElement>(null);
  const selectionButton = useRef<HTMLButtonElement>(null);
  const sharedKnowledgeButton = useRef<HTMLButtonElement>(null);
  const selected = groups.find(item => item.id === group)!;
  const query = search.trim().toLowerCase();
  const visible = files.filter(file => groupFor(file) === group && (
    !query || [documentLabel(file.relativePath), managedLabels[file.relativePath], file.workspaceName, knowledgeFormatFromPath(file.relativePath)].join(" ").toLowerCase().includes(query)
  ));
  const SelectedIcon = selected.icon;
  const canSelect = (file: FileView) => file.workspaceId === workspaceId && isAssignableDocument(file.relativePath);
  const selectedSources = files.filter(file => selectedIds.includes(file.id) && canSelect(file));
  const assignableEmployees = employees.filter(employee => employee.workspaceId === workspaceId);
  const canBatch = Boolean(workspaceId && assignableEmployees.length && visible.some(canSelect));

  return (
    <>
      <PageHeader title="Knowledge" subtitle="What your company knows and works from."
        primaryAction={{ label: "Add knowledge", icon: Plus, disabled: !workspaceId,
          title: workspaceId ? undefined : "Choose one workspace to add a source.", onClick: () => setImportOpen(true) }} />
      {children}
      {pendingSetup.length > 0 && workspaceId && <div className="workforce-panel flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
        <div><p className="font-semibold">Finish adding setup documents</p><p className="text-muted-foreground">Select {pendingSetup.join(", ")} again to confirm they are saved.</p></div>
        <Button size="sm" variant="secondary" onClick={() => setImportOpen(true)}>Reattach documents</Button>
      </div>}
      {message ? <p role="status" className="rounded-lg bg-primary/5 px-3 py-2 text-sm">{message}</p> : null}
      <div className="workforce-library grid min-w-0 gap-4 md:grid-cols-[minmax(10rem,13rem)_minmax(0,1fr)]">
        <nav aria-label="Knowledge collections" className="workforce-collections grid min-w-0 grid-cols-3 gap-1 md:flex md:flex-col">
          {groups.map(item => (
            <button key={item.id} type="button" aria-label={item.label} aria-pressed={group === item.id} onClick={() => { setGroup(item.id); setSearch(""); }}
              className={cn("workforce-collection flex min-w-0 items-center gap-1.5 rounded-lg px-2 text-left text-sm font-medium md:gap-2.5 md:px-3",
                group === item.id ? "bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted/70 hover:text-foreground")}>
              <item.icon aria-hidden="true" className={cn("size-4 shrink-0", group === item.id && "text-primary")} />
              <span className="md:hidden">{item.id === "profile" ? "Company" : item.label}</span><span className="hidden md:inline">{item.label}</span>
            </button>
          ))}
        </nav>
        <section aria-labelledby="workforce-knowledge-heading" aria-busy={loading} className="workforce-panel min-w-0 overflow-hidden">
          <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border/75 p-4 sm:p-5">
            <div>
              <h2 id="workforce-knowledge-heading" className="workforce-section-title">{selected.label}</h2>
              <p className="mt-1 text-sm leading-5 text-muted-foreground">{selected.description}</p>
            </div>
            {group === "memory" && workspaceId && <RememberNote key={workspaceId} workspaceId={workspaceId}
              workspaceName={workspaceName ?? "this workspace"} onSaved={onChanged} />}
            {group !== "employees" && <label className="relative w-full max-w-[15rem]">
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={search} onChange={event => setSearch(event.target.value)} aria-label={"Search " + selected.label.toLowerCase()} placeholder={"Search " + selected.label.toLowerCase()} className="pl-9" />
            </label>}
            {group === "employees" && workspaceId && assignableEmployees.length > 0 && (
              <Button ref={sharedKnowledgeButton} type="button" size="sm" variant="secondary" className="min-h-11"
                onClick={() => setBatchMode("shared")}>Connect shared knowledge</Button>
            )}
          </header>
          {(canBatch || selecting) && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/75 px-4 py-1 sm:px-5">
            <Button ref={selectionButton} size="sm" variant="ghost" className="min-h-11" onClick={() => {
              setSelecting(!selecting);
              setSelectedIds([]);
            }}>{selecting ? "Clear selection" : "Select sources"}</Button>
            {selecting && <Button size="sm" variant="secondary" disabled={!selectedSources.length} className="min-h-11"
              onClick={() => setBatchMode("selected")}>Assign {selectedSources.length || ""} {selectedSources.length === 1 ? "source" : "sources"}</Button>}
          </div>}
          {group === "employees" ? (
            <ul className="divide-y divide-border px-3 py-1">
              {employees.map(employee => <li key={employee.id}>
                <Link href={"/agents/" + encodeURIComponent(employee.id) + "?tab=knowledge"} className="workforce-row flex w-full items-center gap-3 px-2 py-2">
                  <EmployeeAvatar agent={employee} name={employee.name} className="size-9 rounded-lg" />
                  <span className="flex-1 text-sm font-semibold">{employee.name}</span><ArrowUpRight aria-hidden="true" className="size-4 text-muted-foreground" />
                </Link>
              </li>)}
              {!employees.length && <li className="p-3 text-sm text-muted-foreground">Employee context appears here after you build your team.</li>}
            </ul>
          ) : visible.length ? (
            <ul className="divide-y divide-border/80 px-3 py-1">
              {visible.map(file => {
                const format = knowledgeFormatFromPath(file.relativePath);
                const title = knowledgeTitle(file);
                const FileIcon = format === "web" ? Globe2 : format === "xlsx" || format === "csv" ? Table2 : SelectedIcon;
                return <li key={file.id} className="workforce-row flex items-center gap-1">
                  {selecting && canSelect(file) && <label className="grid min-h-11 min-w-10 shrink-0 cursor-pointer place-items-center">
                    <input type="checkbox" aria-label={"Select " + title + (format ? ` (${format.toUpperCase()})` : "")}
                      checked={selectedIds.includes(file.id)} className="size-4 accent-primary"
                      disabled={!selectedIds.includes(file.id) && selectedSources.length >= MAX_KNOWLEDGE_ASSIGNMENT_CHANGES}
                      onChange={event => setSelectedIds(current => event.target.checked ? [...current, file.id] : current.filter(id => id !== file.id))} />
                  </label>}
                  <button type="button" onClick={() => onOpen(file)} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 text-left">
                    <span className="workforce-source-icon grid size-11 shrink-0 place-items-center rounded-xl"><FileIcon aria-hidden="true" className="size-4" /></span>
                    <span className="min-w-0 flex-1"><span className="block break-words text-sm font-semibold capitalize">{title}</span>
                      <span className="text-xs text-muted-foreground">{format === "reference" ? "Saved reference" : format === "web" ? "Imported webpage" : format === "note" ? "Note" : format?.toUpperCase() || "Workspace file"} · {file.workspaceName}
                        {file.source?.updatedAt && <> · <time dateTime={file.source.updatedAt}>{sourceDate.format(new Date(file.source.updatedAt))}</time></>}
                      </span>
                    </span>
                    <ArrowUpRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                  {!selecting && isAssignableDocument(file.relativePath) && employees.some(employee => employee.workspaceId === file.workspaceId) &&
                    <Button size="sm" variant="ghost" className="min-h-11" onClick={event => {
                      assignmentTrigger.current = event.currentTarget;
                      setAssignment(file);
                    }} aria-label={"Assign " + title + (format ? ` (${format.toUpperCase()})` : "")}>Assign</Button>}
                </li>;
              })}
            </ul>
          ) : (
            <div className="flex items-start gap-3 p-5 sm:p-6">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                <SelectedIcon aria-hidden="true" className="size-4" />
              </span>
              <div>
                <p role={loading ? "status" : undefined} className="text-sm font-semibold">{loading ? "Loading workspace sources…" : query ? "No matching sources" : "No " + selected.label.toLowerCase() + " yet"}</p>
                {!loading && !query && group === "documents" && <p className="mt-1 text-sm text-muted-foreground">Add materials your team can refer to, such as a product brief or an editorial guide.</p>}
              </div>
            </div>
          )}
        </section>
      </div>
      <details className="border-t border-border/75 py-3">
        <summary className="cursor-pointer text-sm font-medium">Advanced file access</summary>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Button size="sm" variant="secondary" disabled={!workspaceId} onClick={onManageFiles}>Manage workspace context</Button>
          <Link href="/files" className="text-sm font-medium text-primary hover:underline">Browse managed files</Link>
        </div>
      </details>
      {workspaceId && importOpen ? <KnowledgeImportDialog workspaceId={workspaceId} surfaceTheme={surfaceTheme}
        onClose={() => setImportOpen(false)} onImported={results => {
          const { title, kind, disposition } = results[0];
          if (pendingSetup.length) {
            const imported = new Set(results.flatMap(result => result.originalFilename ? [redactSecretText(result.originalFilename).slice(0, 200)] : []));
            const remaining = pendingSetup.filter(name => !imported.has(name));
            setPendingSetup(remaining);
            try {
              const key = deferredSetupDocumentsKey(workspaceId);
              if (remaining.length) sessionStorage.setItem(key, JSON.stringify(remaining));
              else sessionStorage.removeItem(key);
            } catch { /* Managed files are already saved. */ }
          }
          setImportOpen(false); setSearch(""); setGroup(kind === "reference" ? "sources" : "documents");
          setMessage(results.length > 1 ? results.length + " sources added." : title + (disposition === "already-saved" ? " is already in the workspace." : kind === "reference" ? " saved as a reference." : " added to the workspace.")); onChanged();
        }} /> : null}
      {assignment?.workspaceId ? <SourceAssignments surfaceTheme={surfaceTheme} title={knowledgeTitle(assignment)}
        workspaceId={assignment.workspaceId} path={assignment.relativePath} employees={employees}
        onCloseAutoFocus={event => {
          if (!assignmentTrigger.current?.isConnected) return;
          event.preventDefault();
          assignmentTrigger.current.focus();
        }}
        onClose={() => setAssignment(null)} /> : null}
      {batchMode && workspaceId && (batchMode === "shared" || selectedSources.length > 0) ? <BatchAssignment key={`${workspaceId}:${batchMode}`} workspaceId={workspaceId}
        surfaceTheme={surfaceTheme} sources={batchMode === "selected" ? selectedSources : undefined}
        employees={assignableEmployees} onClose={() => setBatchMode(null)}
        onCloseAutoFocus={event => {
          const trigger = batchMode === "shared" ? sharedKnowledgeButton.current : selectionButton.current;
          if (!trigger?.isConnected) return;
          event.preventDefault();
          trigger.focus();
        }}
        onAssigned={message => {
          setBatchMode(null);
          setSelecting(false);
          setSelectedIds([]);
          setMessage(message);
          onChanged();
        }} /> : null}
    </>
  );
}

function BatchAssignment({ workspaceId, surfaceTheme, sources, employees, onClose, onAssigned, onCloseAutoFocus }: {
  workspaceId: string;
  surfaceTheme: "light" | "dark";
  sources?: FileView[];
  employees: MissionControlSnapshot["agents"];
  onClose: () => void;
  onAssigned: (message: string) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const employeeSelectId = useId();
  const [employeeId, setEmployeeId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setSaving(true);
    setError("");
    try {
      const result = await fetch("/api/workspaces/" + encodeURIComponent(workspaceId) + "/knowledge/assignments", {
        method: sources ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sources
          ? { agentId: employeeId, changes: sources.map(file => ({ path: file.relativePath, selected: true })) }
          : { agentId: employeeId })
      });
      const data = await result.json();
      if (!result.ok) throw new Error(data.error || "The sources could not be assigned.");
      if (!sources && data.status === "no-corpus") {
        setError("This workspace has no indexed shared knowledge to connect. You can assign individual documents in Knowledge.");
        return;
      }
      if (data.status === "pending") {
        onAssigned("Awaiting OpenClaw confirmation. Check the employee profile or try again.");
        return;
      }
      onAssigned(sources ? "Sources added to employee memory search." : "Shared knowledge configured in OpenClaw.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The sources could not be assigned.");
    } finally {
      setSaving(false);
    }
  }
  return <MissionControlDialogShell open variant="quiet" surfaceTheme={surfaceTheme} title={sources ? "Assign selected sources" : "Connect shared knowledge"}
    description={sources ? "Add these sources to one employee’s memory search." : "Include this workspace’s indexed library in one employee’s memory search."}
    onOpenChange={open => { if (!open && !saving) onClose(); }} disableOutsideDismiss={saving}
    onCloseAutoFocus={onCloseAutoFocus}
    contentClassName="workforce-setup-card sm:h-auto sm:min-h-80 sm:w-[min(92vw,580px)]"
    footer={<><Button type="button" variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
      <Button type="button" disabled={!employeeId || saving} onClick={() => void save()}>
        {saving ? "Saving…" : sources ? "Assign sources" : "Connect library"}
      </Button></>}>
    <div className="space-y-4" aria-busy={saving}>
      <div className="space-y-1 text-sm font-medium">
        <label htmlFor={employeeSelectId} className="block">Employee</label>
        <select id={employeeSelectId} value={employeeId} onChange={event => setEmployeeId(event.target.value)} disabled={saving}
          className="block min-h-11 w-full rounded-lg border border-input bg-background px-3 text-base sm:text-sm">
          <option value="">Choose an employee</option>
          {employees.map(employee => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select>
      </div>
      {sources && <ul aria-label="Selected sources" className="max-h-[min(36dvh,16rem)] divide-y divide-border overflow-y-auto rounded-xl border border-border px-3">
        {sources.map(source => <li className="flex items-baseline justify-between gap-3 py-2.5 text-sm" key={source.id}>
          <span className="min-w-0 break-words font-medium capitalize">{knowledgeTitle(source)}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{knowledgeFormatFromPath(source.relativePath)?.toUpperCase() || "Document"}</span>
        </li>)}
      </ul>}
      <p className="text-sm text-muted-foreground">File access follows the workspace policy.</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  </MissionControlDialogShell>;
}
