"use client";

import { useEffect, useMemo, useState } from "react";
import { BrainCircuit, Check, Database, Eye, FilePlus2, FileText, Filter, Folder, FolderOpen, HardDrive, Import, ListFilter, Plus, SlidersHorizontal, SquareArrowOutUpRight, Upload, type LucideIcon } from "lucide-react";

import { AgentChatMessageContent } from "@/components/mission-control/agent-chat-message-content";
import { MissionControlDialogShell } from "@/components/mission-control/mission-control-dialog-shell";
import { WorkspaceContextFilesDialog } from "@/components/mission-control/workspace-context-files-dialog";
import { CompanyKnowledge, knowledgeTitle, type KnowledgeGroup } from "@/components/workforce/company-knowledge";
import { KnowledgeImportDialog } from "@/components/workforce/knowledge-import-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/sonner";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import type { WorkspaceManagedFile, WorkspaceManagedFileListResponse, WorkspaceManagedFileReadResponse } from "@/lib/openclaw/workspace-file-types";
import { knowledgeFormatFromPath } from "@/lib/agentos/domains/knowledge-import-formats";
import { cn } from "@/lib/utils";
import { buildFileViews, fileCollectionIcons, formatBytes, type FileView } from "@/components/operations/operations-data";
import { EmptyState, EntityIcon, InspectorPanelFrame, KeyValue, MiniBadge, MoreButton, OperationsPageLayout, useInspectorSelection, PageHeader, ProgressBar, SearchToolbar, SectionCard, StatCard, StatGrid, ToolbarButton, ViewToggle } from "@/components/operations/operations-ui";
import { formatFileSortLabel, readClientError, sortFileViews } from "@/components/operations/operations-shared";

export function FilesPageContent({
  snapshot,
  activeWorkspaceId,
  surfaceTheme,
  workspaceSelectionReady = true,
  knowledge = false
}: {
  knowledge?: boolean;
  workspaceSelectionReady?: boolean;
  snapshot: MissionControlSnapshot;
  activeWorkspaceId: string | null;
  surfaceTheme: "dark" | "light";
}) {
  const activeWorkspace = activeWorkspaceId
    ? snapshot.workspaces.find((workspace) => workspace.id === activeWorkspaceId) ?? null
    : null;
  const visibleWorkspaces = useMemo(
    () => !workspaceSelectionReady ? [] : (activeWorkspaceId ? (activeWorkspace ? [activeWorkspace] : []) : snapshot.workspaces),
    [activeWorkspace, activeWorkspaceId, snapshot.workspaces, workspaceSelectionReady]
  );
  const workspaceList = JSON.stringify(visibleWorkspaces.map(({ id, name }) => ({ id, name })));
  const [filesByWorkspace, setFilesByWorkspace] = useState<Record<string, WorkspaceManagedFile[]>>({});
  const [knowledgeGroup, setKnowledgeGroup] = useState<KnowledgeGroup>("documents");
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [collection, setCollection] = useState("All Files");
  const [sort, setSort] = useState<"name" | "path" | "size" | "collection">("path");
  const [view, setView] = useState<"grid" | "list">("list");
  const [selectedFileId, setSelectedFileId] = useState("");
  const mobileDetails = useInspectorSelection("File details", setSelectedFileId);
  const [previewFile, setPreviewFile] = useState<FileView | null>(null);
  const [workspaceFilesOpen, setWorkspaceFilesOpen] = useState(false);
  const [fileReloadKey, setFileReloadKey] = useState(0);

  useEffect(() => {
    const workspaces = JSON.parse(workspaceList) as Array<{ id: string; name: string }>;
    if (workspaces.length === 0) {
      setFilesByWorkspace({});
      setFileError(null);
      return;
    }

    const controller = new AbortController();
    setIsLoadingFiles(true);
    setFileError(null);

    void (async () => {
      const entries = await Promise.all(
        workspaces.map(async (workspace) => {
          try {
            const response = await fetch(`/api/workspaces/${encodeURIComponent(workspace.id)}/files`, {
              cache: "no-store", signal: controller.signal
            });
            const result = (await response.json()) as WorkspaceManagedFileListResponse & { error?: string };
            if (!response.ok || result.error) {
              throw new Error(result.error || "Workspace files could not be loaded.");
            }
            return { workspaceId: workspace.id, files: result.files, error: null as string | null };
          } catch (error) {
            return {
              workspaceId: workspace.id,
              files: [] as WorkspaceManagedFile[],
              error: `${workspace.name}: ${error instanceof Error ? error.message : "Workspace files could not be loaded."}`
            };
          }
        })
      );

      if (!controller.signal.aborted) {
        setFilesByWorkspace(previous => Object.fromEntries(entries.map(entry => [
          entry.workspaceId, entry.error ? previous[entry.workspaceId] ?? [] : entry.files
        ])));
        const errors = entries.map((entry) => entry.error).filter((error): error is string => Boolean(error));
        if (errors.length > 0) {
          setFileError(errors.join(" "));
        }
        setIsLoadingFiles(false);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [fileReloadKey, workspaceList]);

  const entries = useMemo(
    () =>
      visibleWorkspaces.flatMap((workspace) =>
        buildFileViews(
          filesByWorkspace[workspace.id] ?? [],
          workspace,
          snapshot.agents.filter((agent) => agent.workspaceId === workspace.id)
        )
      ),
    [filesByWorkspace, snapshot.agents, visibleWorkspaces]
  );

  const fileViews = entries.filter(file => file.source?.exists);
  const missing = entries.filter(file => !file.source?.exists);
  const filteredFiles = fileViews.filter((file) => {
    const query = search.trim().toLowerCase();
    const matchesSearch =
      !query ||
      [file.name, file.path, file.type, file.owner, file.workspaceName, ...file.tags].join(" ").toLowerCase().includes(query);
    const matchesCollection = collection === "All Files" || file.collection === collection;
    return matchesSearch && matchesCollection;
  }).sort((left, right) => sortFileViews(left, right, sort));
  const selectedFile = filteredFiles.find((file) => file.id === selectedFileId) ?? filteredFiles[0] ?? null;
  const totalSize = fileViews.reduce((sum, file) => sum + (file.sizeBytes ?? 0), 0);
  const generatedCount = fileViews.filter((file) => file.collection === "Generated Outputs").length;
  const memoryCount = fileViews.filter((file) => file.collection === "Memory").length;
  const coreCount = fileViews.filter((file) => file.collection === "Core Knowledge").length;
  const collectionItems = ["All Files", ...Array.from(new Set(fileViews.map((file) => file.collection))).sort()];
  const sortModes: Array<typeof sort> = ["path", "name", "collection", "size"];

  const revealFile = async (file: FileView) => {
    if (!file.workspacePath) {
      toast.message("This file is not attached to a workspace.");
      return;
    }

    try {
      const response = await fetch("/api/files/reveal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: file.source?.path ?? file.relativePath, basePath: file.workspacePath })
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok || result.error) {
        throw new Error(result.error || "Unable to reveal file.");
      }
      toast.success("File revealed in Finder.");
    } catch (error) {
      toast.error("File open failed.", {
        description: error instanceof Error ? error.message : "Unknown file error."
      });
    }
  };

  return (
    <>
      {knowledge ? (
        <div className="space-y-5">
          <CompanyKnowledge key={activeWorkspaceId ?? "all"} group={knowledgeGroup} setGroup={setKnowledgeGroup}
            workspaceName={activeWorkspace?.name} files={fileViews} employees={snapshot.agents}
            workspaceId={workspaceSelectionReady ? activeWorkspace?.id ?? null : null} loading={!workspaceSelectionReady || isLoadingFiles} surfaceTheme={surfaceTheme} onOpen={setPreviewFile}
            onManageFiles={() => setWorkspaceFilesOpen(true)} onChanged={() => setFileReloadKey(key => key + 1)}>
            {fileError ? <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/25 p-4 text-sm">
              <span>{fileError}</span><Button type="button" variant="secondary" onClick={() => setFileReloadKey(key => key + 1)}>Retry</Button>
            </div> : null}
          </CompanyKnowledge>
        </div>
      ) : <OperationsPageLayout reserveInspector mobileDetails={mobileDetails}
      main={
        <>
          <PageHeader
            surfaceTheme={surfaceTheme}
            title="Files"
            subtitle="Manage workspace documents, knowledge files, memory, and generated outputs."
            actions={
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-8 rounded-lg px-3 text-xs"
                  disabled
                  title="Runtime artifact import is not exposed by the current workspace file API."
                >
                  <Import className="mr-1.5 h-3.5 w-3.5" />
                  Import from Agent
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-8 rounded-lg px-3 text-xs"
                  disabled
                  title="Uploads are not exposed by the current workspace file API."
                >
                  <Upload className="mr-1.5 h-3.5 w-3.5" />
                  Upload Files
                </Button>
                <Button
                  size="sm"
                  className="h-8 rounded-lg px-3 text-xs"
                  disabled={!activeWorkspaceId}
                  title={activeWorkspaceId ? "Open the existing workspace file reader/editor." : "Select a workspace to open workspace files."}
                  onClick={() => setWorkspaceFilesOpen(true)}
                >
                  <FileText className="mr-1.5 h-3.5 w-3.5" />
                  Workspace Files
                </Button>
              </>
            }
          />

          {missing.length > 0 && <details className="rounded-xl border px-4 text-sm">
            <summary className="cursor-pointer py-3">{entries.length} expected paths · {missing.length} not created</summary>
            <ul className="space-y-1 break-all pb-4 text-muted-foreground">
              {missing.map(file => <li key={file.id}>{file.workspaceName} · {file.path}</li>)}
            </ul>
          </details>}
          <StatGrid columns={5}>
            <StatCard label="Total Files" value={String(fileViews.length)} detail={isLoadingFiles ? "Loading workspace files" : `${filteredFiles.length} visible`} icon={FileText} tone="info" />
            <StatCard label="Core Files" value={String(coreCount)} detail={`${Math.round((coreCount / Math.max(1, fileViews.length)) * 100)}% of total`} icon={FilePlus2} tone="success" />
            <StatCard label="Generated Outputs" value={String(generatedCount)} detail="Managed workspace files" icon={BrainCircuit} tone="purple" />
            <StatCard label="Memory Docs" value={String(memoryCount)} detail="Durable context" icon={Database} tone="warning" />
            <StatCard label="Storage Used" value={formatBytes(totalSize)} detail={fileViews.some((file) => file.sizeBytes != null) ? "From file metadata" : "No file sizes reported"} icon={HardDrive} tone="info" />
          </StatGrid>

          <SearchToolbar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search files..."
            surfaceTheme={surfaceTheme}
            right={<ViewToggle value={view} onChange={setView} surfaceTheme={surfaceTheme} />}
          >
            <ToolbarButton surfaceTheme={surfaceTheme} icon={Filter} label={`Collection: ${collection}`} active={collection !== "All Files"} onClick={() => setCollection("All Files")} />
            <ToolbarButton surfaceTheme={surfaceTheme} icon={ListFilter} label="Workspace managed files" disabled title="Only managed workspace files are exposed by the current file API." />
            <ToolbarButton surfaceTheme={surfaceTheme} icon={SlidersHorizontal} label={`Sort: ${formatFileSortLabel(sort)}`} chevron onClick={() => setSort((current) => sortModes[(sortModes.indexOf(current) + 1) % sortModes.length])} />
          </SearchToolbar>

          {fileError ? (
            <div className="rounded-[10px] border border-[hsl(var(--status-warning)/0.24)] bg-[hsl(var(--status-warning)/0.10)] px-3 py-2.5 text-xs text-[hsl(var(--status-warning-foreground))]">{fileError}</div>
          ) : null}

          <div className="grid min-w-0 gap-2.5 xl:grid-cols-[180px_minmax(0,1fr)]">
            <SectionCard className="min-w-0 overflow-hidden" title="Collections" action={<button className="text-muted-foreground" disabled title="Custom collections are not exposed by the workspace file API."><Plus className="h-3.5 w-3.5" /></button>}>
              <div className="grid grid-cols-2 gap-2 p-2.5 sm:flex sm:gap-1 sm:overflow-x-auto xl:flex-col xl:overflow-visible">
                {collectionItems.map((item) => {
                  const Icon = fileCollectionIcons[item] ?? Folder;
                  const count = item === "All Files" ? fileViews.length : fileViews.filter((file) => file.collection === item).length;
                  return (
                    <button
                      type="button"
                      key={item}
                      onClick={() => setCollection(item)}
                      className={cn("flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors sm:min-h-0 sm:w-auto sm:shrink-0 sm:rounded-[9px] xl:w-full", collection === item ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Icon className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{item}</span>
                      </span>
                      <span className="text-[0.68rem] text-muted-foreground">{count}</span>
                    </button>
                  );
                })}
              </div>
              <div className="mt-auto hidden border-t border-border p-3 xl:block">
                <div className="mb-2 flex items-center justify-between text-[0.68rem] text-muted-foreground">
                  <span>Storage</span>
                  <span>{fileViews.some((file) => file.sizeBytes != null) ? "Reported" : "Unknown"}</span>
                </div>
                <ProgressBar value={fileViews.some((file) => file.sizeBytes != null) ? Math.min(100, (totalSize / 10_000_000_000) * 100) : 0} />
                <Button variant="secondary" size="sm" className="mt-3 h-7 w-full rounded-[8px] px-2 text-[0.7rem]" disabled title="Storage quota management is not exposed by the current workspace file API.">Manage Storage</Button>
              </div>
            </SectionCard>

            <SectionCard className="min-w-0 overflow-hidden" title={`Files (${fileViews.length})`}>
              {isLoadingFiles ? (
                <div className="p-6 text-center text-xs text-muted-foreground">Loading workspace files...</div>
              ) : filteredFiles.length === 0 ? (
                <EmptyState title="No files found" description={fileViews.length === 0 ? "No managed workspace files were returned by the current workspace file API." : "Clear search or collection filters to inspect another file set."} />
              ) : view === "list" ? (
                <FilesTable files={filteredFiles} selectedId={selectedFile?.id} onSelect={mobileDetails.inspect} onPreview={setPreviewFile} onReveal={revealFile} />
              ) : (
                <div className="grid min-w-0 gap-2.5 p-3 lg:grid-cols-2 2xl:grid-cols-3">
                  {filteredFiles.map((file) => (
                    <button key={file.id} type="button" onClick={() => mobileDetails.inspect(file.id)} className={cn("min-w-0 rounded-[10px] border p-3 text-left hover:bg-muted/60", file.id === selectedFile?.id ? "border-primary/60 bg-primary/10" : "border-border bg-card")}>
                      <div className="flex items-start gap-2.5">
                        <EntityIcon icon={file.icon} label={file.name} tone={file.iconTone} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-semibold text-foreground">{file.name}</span>
                          <span className="mt-1 block truncate text-[0.68rem] text-muted-foreground">{file.path}</span>
                        </span>
                      </div>
                      <div className="mt-2.5 flex flex-wrap gap-1.5">{file.tags.map((tag) => <MiniBadge key={tag}>{tag}</MiniBadge>)}</div>
                    </button>
                  ))}
                </div>
              )}
              <div className="flex flex-col items-start gap-1 border-t border-border px-3 py-2.5 text-[0.68rem] text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
                <span>Showing {filteredFiles.length} of {fileViews.length} files</span>
                <span>Workspace managed files only</span>
              </div>
            </SectionCard>
          </div>
        </>
      }
      inspector={selectedFile ? <FileInspector file={selectedFile} onReveal={() => revealFile(selectedFile)} onPreview={() => setPreviewFile(selectedFile)} /> : null}
    />}
      <WorkspaceContextFilesDialog
        snapshot={snapshot}
        workspaceId={activeWorkspaceId}
        open={workspaceFilesOpen}
        onOpenChange={(open) => {
          setWorkspaceFilesOpen(open);
          if (!open) setFileReloadKey(key => key + 1);
        }}
      />
      <FilePreviewDialog
        key={previewFile?.id ?? "closed"}
        knowledge={knowledge}
        surfaceTheme={surfaceTheme}
        file={previewFile}
        open={Boolean(previewFile)}
        onOpenChange={(open) => setPreviewFile(open ? previewFile : null)}
        onSaved={() => {
          setPreviewFile(null);
          setFileReloadKey((current) => current + 1);
        }}
      />
    </>
  );
}

function FilesTable({
  files,
  selectedId,
  onSelect,
  onPreview,
  onReveal
}: {
  files: FileView[];
  selectedId?: string;
  onSelect: (id: string) => void;
  onPreview: (file: FileView) => void;
  onReveal: (file: FileView) => void;
}) {
  const [showAllMobileFiles, setShowAllMobileFiles] = useState(false);
  const visibleMobileFiles = showAllMobileFiles ? files : files.slice(0, 10);

  return (
    <div className="min-w-0">
      <div className="space-y-2 p-2.5 sm:hidden">
        {visibleMobileFiles.map((file) => (
          <article
            key={file.id}
            className={cn(
              "min-w-0 rounded-xl border bg-card p-3",
              file.id === selectedId ? "border-primary/60 bg-primary/10" : "border-border"
            )}
          >
            <button type="button" className="flex min-w-0 w-full items-start gap-3 text-left" onClick={() => onSelect(file.id)}>
              <EntityIcon icon={file.icon} label={file.name} tone={file.iconTone} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-foreground">{file.name}</span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">{file.workspaceName}</span>
                <span className="mt-2 line-clamp-2 break-all text-[0.68rem] leading-4 text-muted-foreground">{file.path}</span>
                <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.68rem] text-muted-foreground">
                  <span>{file.updatedLabel}</span>
                  <span>{file.sizeLabel}</span>
                  <span>{file.owner}</span>
                </span>
              </span>
            </button>
            <div className="mt-3 grid min-w-0 grid-cols-2 gap-2">
              <Button variant="secondary" size="sm" className="h-11 min-w-0 w-full rounded-xl px-2 text-xs" disabled={!file.source?.exists} title={file.source?.exists ? "Preview" : "File is not created yet."} onClick={() => onPreview(file)}>
                <Eye className="mr-1.5 h-4 w-4" /> Preview
              </Button>
              <Button variant="secondary" size="sm" className="h-11 min-w-0 w-full rounded-xl px-2 text-xs" disabled={!file.workspacePath} title={file.workspacePath ? "Reveal in Finder" : "Reveal requires a workspace path."} onClick={() => onReveal(file)}>
                <FolderOpen className="mr-1.5 h-4 w-4" /> Reveal
              </Button>
            </div>
          </article>
        ))}
        {!showAllMobileFiles && files.length > visibleMobileFiles.length ? (
          <Button variant="secondary" className="h-11 w-full rounded-xl text-xs" onClick={() => setShowAllMobileFiles(true)}>
            Show {files.length - visibleMobileFiles.length} more files
          </Button>
        ) : null}
      </div>
      <div className="hidden overflow-x-auto sm:block">
      <table className="w-full min-w-[660px] text-left text-[0.72rem]">
        <thead className="border-b border-border text-[0.56rem] uppercase tracking-[0.14em] text-muted-foreground">
          <tr>
            <th className="w-8 px-3 py-2.5"><span className="block h-3.5 w-3.5 rounded border border-border" /></th>
            <th className="px-2 py-2.5 font-semibold">Name</th>
            <th className="px-2 py-2.5 font-semibold">Last Updated</th>
            <th className="px-2 py-2.5 font-semibold">Owner / Agent</th>
            <th className="px-2 py-2.5 font-semibold">Size</th>
            <th className="px-2 py-2.5 font-semibold">Tags</th>
            <th className="px-3 py-2.5 font-semibold">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border text-foreground/80">
          {files.map((file) => (
            <tr
              key={file.id}
              onClick={() => onSelect(file.id)}
              className={cn("cursor-pointer hover:bg-muted/50", file.id === selectedId && "bg-primary/10 outline outline-1 outline-primary/45")}
            >
              <td className="px-3 py-2.5"><span className={cn("flex h-3.5 w-3.5 items-center justify-center rounded border", file.id === selectedId ? "border-primary bg-primary text-primary-foreground" : "border-border")}><Check className="h-2.5 w-2.5" /></span></td>
              <td className="px-2 py-2.5">
                <div className="flex items-center gap-2.5">
                  <EntityIcon icon={file.icon} label={file.name} tone={file.iconTone} size="sm" />
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-foreground">{file.name}</span>
                    <span className="mt-0.5 block truncate text-[0.66rem] text-muted-foreground">{file.workspaceName} · {file.path}</span>
                  </span>
                </div>
              </td>
              <td className="px-2 py-2.5">{file.updatedLabel}</td>
              <td className="px-2 py-2.5"><span className="line-clamp-2 max-w-24">{file.owner}</span></td>
              <td className="px-2 py-2.5">{file.sizeLabel}</td>
              <td className="px-2 py-2.5"><div className="flex max-w-28 flex-wrap gap-1">{file.tags.slice(0, 2).map((tag) => <MiniBadge key={tag}>{tag}</MiniBadge>)}</div></td>
              <td className="px-3 py-2.5">
                <div className="flex items-center gap-1.5">
                  <FileActionButton
                    label="Preview"
                    disabled={!file.source?.exists}
                    disabledLabel="File is not created yet."
                    icon={Eye}
                    onClick={() => onPreview(file)}
                  />
                  <FileActionButton
                    label="Reveal in Finder"
                    disabled={!file.workspacePath}
                    disabledLabel="Reveal requires a workspace path."
                    icon={FolderOpen}
                    onClick={() => onReveal(file)}
                  />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}

function FileActionButton({
  label,
  disabled,
  disabledLabel,
  icon: Icon,
  onClick
}: {
  label: string;
  disabled: boolean;
  disabledLabel: string;
  icon: LucideIcon;
  onClick: () => void;
}) {
  const tooltipLabel = disabled ? disabledLabel : label;

  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">
            <Button
              variant="secondary"
              size="icon"
              className="h-7 w-7 rounded-[8px]"
              disabled={disabled}
              title={tooltipLabel}
              aria-label={tooltipLabel}
              onClick={(event) => {
                event.stopPropagation();
                onClick();
              }}
            >
              <Icon className="h-3.5 w-3.5" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="px-2.5 py-1.5 text-[0.68rem]">
          {tooltipLabel}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function FileInspector({
  file,
  onReveal,
  onPreview
}: {
  file: FileView;
  onReveal: () => void;
  onPreview: () => void;
}) {
  return (
    <InspectorPanelFrame>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <EntityIcon icon={file.icon} label={file.name} tone={file.iconTone} size="lg" />
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-foreground">{file.name}</h2>
            <div className="mt-1.5 flex gap-1.5"><MiniBadge>{file.type}</MiniBadge><MiniBadge>{file.sizeLabel}</MiniBadge></div>
          </div>
        </div>
        <MoreButton />
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        <Button size="sm" className="h-8 rounded-[9px] bg-primary px-2 text-xs text-primary-foreground hover:bg-primary/90" onClick={onReveal}><SquareArrowOutUpRight className="mr-1.5 h-3.5 w-3.5" />Open</Button>
        <Button variant="secondary" size="sm" className="h-8 rounded-[9px] px-2 text-xs" disabled={!file.source?.exists} title={file.source?.exists ? "Read this managed workspace file." : "File is not created yet."} onClick={onPreview}>Preview</Button>
        <Button variant="secondary" size="sm" className="h-8 rounded-[9px] px-2 text-xs" disabled title="Additional file actions require backend support.">More</Button>
      </div>
      <div className="mt-3 border-b border-border px-3 py-2.5 text-xs text-primary">Details</div>
      <>
          <div className="mt-3 rounded-[10px] border border-border bg-muted/35 px-3">
            <KeyValue label="File Path" value={file.path} />
            <KeyValue label="Type" value={file.type} />
            <KeyValue label="Size" value={file.sizeLabel} />
            <KeyValue label="Last Updated" value={file.updatedLabel} />
            <KeyValue label="Workspace" value={file.workspaceName} />
            <KeyValue label="Owner / Agent" value={file.owner} />
            <KeyValue label="Workspace API" value={file.source ? "Managed file" : "Not reported"} />
          </div>
          <div className="mt-3">
            <p className="text-[0.58rem] font-semibold uppercase tracking-[0.16em] text-muted-foreground">Tags</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">{file.tags.map((tag) => <MiniBadge key={tag}>{tag}</MiniBadge>)}</div>
          </div>
          <div className="mt-3">
            <p className="text-[0.58rem] font-semibold uppercase tracking-[0.16em] text-muted-foreground">Description</p>
            <p className="mt-1.5 text-xs leading-5 text-foreground/80">{file.source?.description ?? "Workspace context file managed by AgentOS and OpenClaw."}</p>
          </div>
        </>
      <SectionCard title="Quick Actions" className="mt-4">
        <div className="grid grid-cols-2 gap-2 p-2.5">
          <Button variant="secondary" size="sm" className="h-8 rounded-[9px] px-2 text-xs" disabled title="Share requires backend support.">Share</Button>
          <Button variant="secondary" size="sm" className="h-8 rounded-[9px] px-2 text-xs" disabled title="Context selection persistence is not exposed by the workspace file API.">Add to Context</Button>
          <Button variant="destructive" size="sm" className="col-span-2 h-8 rounded-[9px] px-2 text-xs" disabled title="Trash/delete is not exposed by the workspace file API.">Move to Trash</Button>
        </div>
      </SectionCard>
    </InspectorPanelFrame>
  );
}

function FilePreviewDialog({
  file,
  knowledge,
  surfaceTheme,
  open,
  onOpenChange,
  onSaved
}: {
  file: FileView | null;
  knowledge: boolean;
  surfaceTheme: "dark" | "light";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [revision, setRevision] = useState<string>();
  const [conflict, setConflict] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [retry, setRetry] = useState(0);
  const [refreshWebsite, setRefreshWebsite] = useState(false);
  const canRead = Boolean(file?.workspaceId && file?.source?.exists);
  const canSave = Boolean(file?.workspaceId && file?.source?.editable && content !== savedContent && !loading && !saving);

  useEffect(() => {
    if (!open || !file) {
      setContent("");
      setSavedContent("");
      setError(null);
      return;
    }

    if (!canRead) {
      setError("This file cannot be read because it is not created yet or is not attached to a workspace.");
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    void (async () => {
      try {
        const response = await fetch(
          `/api/workspaces/${encodeURIComponent(file.workspaceId ?? "")}/files?path=${encodeURIComponent(file.relativePath)}`,
          { cache: "no-store" }
        );
        const result = (await response.json()) as WorkspaceManagedFileReadResponse & { error?: string };
        if (!response.ok || result.error) {
          throw new Error(result.error || "Workspace file could not be read.");
        }

        if (!cancelled) {
          setContent(result.content);
          setSavedContent(result.content);
          setRevision(result.revision);
          setConflict(false);
        }
      } catch (error) {
        if (!cancelled) {
          setError(readClientError(error));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [canRead, file, open, retry]);

  const saveFile = async () => {
    if (!file?.workspaceId) {
      setError("This file is not attached to a workspace.");
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(file.workspaceId)}/files`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: file.relativePath,
          content,
          ...(knowledge && revision ? { revision } : {})
        })
      });
      const result = (await response.json()) as WorkspaceManagedFileReadResponse & { error?: string };
      if (!response.ok || result.error) {
        if (response.status === 409) setConflict(true);
        throw new Error(result.error || "Workspace file could not be saved.");
      }
      setSavedContent(result.content);
      setContent(result.content);
      setRevision(result.revision);
      toast.success("Workspace file saved.");
      onSaved();
    } catch (error) {
      setError(readClientError(error));
    } finally {
      setSaving(false);
    }
  };

  if (knowledge && file) {
    const format = knowledgeFormatFromPath(file.relativePath);
    const reference = format === "reference";
    const isJson = file.source?.language === "json";
    const origin = format === "web" ? /^# [^\r\n]+\n\n<(https?:\/\/[^>\r\n]+)>/.exec(savedContent)?.[1] : undefined;
    const extracted = format && ["pdf", "docx", "txt"].includes(format)
      ? /^# [^\r\n]+\n\n(Source: [^\r\n]+)\n\n(`{3,})\n([\s\S]+)\n\2\n?$/.exec(content) : null;
    // Import-generated headings can carry a friendly original name. The path remains in Advanced.
    const heading = savedContent.match(/^# ([^\r\n]{1,120})\n\n/)?.[1];
    const title = format && heading && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(heading) ? heading : knowledgeTitle(file);
    const subtitle = reference ? "Saved reference · " + file.workspaceName :
      (format ? format === "web" ? "Imported webpage" : format === "note" ? "Workspace note" : format.toUpperCase() + " document" : "Workspace source") + " · " + file.workspaceName;
    if (refreshWebsite && origin && file.workspaceId) return <KnowledgeImportDialog workspaceId={file.workspaceId}
      surfaceTheme={surfaceTheme} initialWebsite={origin} onClose={() => setRefreshWebsite(false)} onImported={() => {
        setRefreshWebsite(false);
        onSaved();
        onOpenChange(false);
        toast.success("Reviewed page saved to Knowledge.");
      }} />;
    return (
      <MissionControlDialogShell open={open} onOpenChange={value => { if (!saving) onOpenChange(value); }}
        surfaceTheme={surfaceTheme} title={<span className="break-words capitalize">{title}</span>}
        description={subtitle} variant="quiet"
        contentClassName="workforce-setup-card sm:w-[min(92vw,720px)]"
        bodyClassName="px-5 py-4 sm:px-7 sm:py-6"
        footer={editing ? <>
          <Button variant="ghost" disabled={saving} onClick={() => {
            setEditing(false);
            setContent(savedContent);
            setError(null);
            if (conflict) setRetry(value => value + 1);
          }}>{conflict ? "Discard draft and reload" : "Cancel edit"}</Button>
          <Button disabled={!canSave || conflict} onClick={() => void saveFile()}>{saving ? "Saving…" : "Save source"}</Button>
        </> : <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
          {origin && !loading && !error && <Button variant="secondary" onClick={() => setRefreshWebsite(true)}>Refresh webpage</Button>}
          {file.source?.editable && !loading && !error ? <Button variant="secondary" onClick={() => setEditing(true)}>Edit source</Button> : null}
        </>}>
        {error ? <div role="alert" className="mb-3 space-y-2 text-sm text-destructive">
          <p>{error}</p>{!editing && <Button variant="secondary" onClick={() => setRetry(value => value + 1)}>Retry</Button>}
        </div> : null}
        {editing ? <Textarea aria-label="Source text" value={content} onChange={event => setContent(event.target.value)}
          className="min-h-[16rem] w-full text-base" disabled={saving} autoFocus /> : loading ? (
          <p role="status" className="text-sm text-muted-foreground">Loading source…</p>
        ) : !error ? (
          <div className="space-y-4">
            {reference && <p className="text-sm text-muted-foreground">Open the link to read the content on its website.</p>}
            {extracted ? <div className="space-y-3">
              <p className="text-xs text-muted-foreground">{extracted[1]}</p>
              <p className="whitespace-pre-wrap break-words text-sm leading-7">{extracted[3]}</p>
            </div> : isJson ? <pre className="whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-sm">{content}</pre> :
              <AgentChatMessageContent text={format ? content.replace(/^# [^\r\n]+\n\n/, "") : content} className="workforce-source-preview break-words" />}
            {!reference && <p className="border-t border-border pt-3 text-sm text-muted-foreground">Shared in {file.workspaceName}. Employee memory assignments are managed separately.</p>}
          </div>
        ) : null}
        <details className="mt-4 border-t border-border pt-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer font-medium">Source details</summary>
          <dl className="mt-2 space-y-1.5">
            {file.source?.createdAt && <div><dt className="inline font-medium">Created </dt>
              <dd className="inline"><time dateTime={file.source.createdAt}>{new Date(file.source.createdAt).toLocaleDateString()}</time></dd></div>}
            {file.source?.updatedAt && <div><dt className="inline font-medium">Updated </dt>
              <dd className="inline"><time dateTime={file.source.updatedAt}>{new Date(file.source.updatedAt).toLocaleDateString()}</time></dd></div>}
            {origin && <div><dt className="font-medium">Original webpage</dt><dd className="break-all">{origin}</dd></div>}
            <div><dt className="font-medium">Managed file</dt><dd className="break-all">{file.relativePath}</dd></div>
          </dl>
        </details>
      </MissionControlDialogShell>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(82dvh,780px)] max-w-4xl flex-col rounded-[18px] p-4">
        <DialogHeader>
          <DialogTitle>{file?.name ?? "Workspace File"}</DialogTitle>
          <DialogDescription>
            Reads and saves through the existing workspace file API with workspace path safety checks.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <div className="rounded-[10px] border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</div>
        ) : null}
        <Textarea
          value={content}
          onChange={(event) => setContent(event.target.value)}
          readOnly={loading || saving || !file?.source?.editable}
          placeholder={loading ? "Loading workspace file..." : "File content"}
          className="min-h-0 flex-1 resize-none rounded-[12px] font-mono text-xs leading-5"
        />
        <DialogFooter>
          <Button variant="secondary" size="sm" className="h-8 rounded-[9px] text-xs" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button
            size="sm"
            className="h-8 rounded-[9px] bg-primary text-xs text-white hover:bg-primary/90"
            disabled={!canSave}
            title={file?.source?.editable ? "Save this managed workspace file." : "This managed file is read-only."}
            onClick={() => void saveFile()}
          >
            {saving ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
