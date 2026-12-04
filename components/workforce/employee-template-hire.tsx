"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";

import { ClawHubTemplateCatalog } from "@/components/mission-control/workspace-create/clawhub-template-catalog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmployeeAvatar } from "@/components/workforce/employee-avatar";
import {
  EMPLOYEE_TEMPLATES,
  type EmployeeHireResult,
  type EmployeeTemplate,
  type EmployeeTemplateField,
  type EmployeeTemplateReview,
  type EmployeeTemplateSource
} from "@/lib/agentos/domains/employee-templates";

const archiveLimit = 1024 * 1024;

export function EmployeeTemplateHire({ onBusyChange, onRefresh, workspace }: {
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => Promise<void>;
  workspace?: { id: string; name: string };
}) {
  const [template, setTemplate] = useState<EmployeeTemplate>();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [review, setReview] = useState<EmployeeTemplateReview>();
  const [result, setResult] = useState<EmployeeHireResult>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [approved, setApproved] = useState(false);
  const [verifyRoutines, setVerifyRoutines] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [placement, setPlacement] = useState<"existing" | "dedicated">("existing");
  const [objective, setObjective] = useState("");
  const submitLock = useRef(false);
  const stageHeading = useRef<HTMLHeadingElement>(null);
  const idPrefix = useId();
  const stage = result ? "result" : review ? "review" : template ? "configure" : "catalog";
  const installationDetails = review ? (
    <div className="space-y-2">
      <ul className="grid gap-1 text-sm sm:grid-cols-2" aria-label="Installation actions">
        {review.actions.map(({ kind, id, action }, index) => (
          <li key={`${kind}:${id}:${index}`} className="break-words rounded-md border border-border px-2.5 py-1.5">
            <span className="capitalize">{action}</span> {id} <span className="text-xs text-muted-foreground">({kind})</span>
          </li>
        ))}
      </ul>
      {review.tools.length ? <p className="break-words text-sm"><strong>Configured tools</strong> {review.tools.join(", ")}</p> : null}
      {review.schedules.length ? (
        <ul className="space-y-1 text-sm" aria-label="Native schedules">
          {review.schedules.map(({ id, schedule, enabled }) => (
            <li key={id} className="break-words">{id} · {schedule} · {enabled ? "Starts enabled" : "Paused"}</li>
          ))}
        </ul>
      ) : null}
    </div>
  ) : null;

  useEffect(() => { stageHeading.current?.focus(); }, [stage]);

  function renderField(field: EmployeeTemplateField) {
    const id = `${idPrefix}-${field.id}`;
    const multiline = field.kind === "textarea" || field.kind === "urls";
    const shared = {
      id, name: field.id, value: fields[field.id] ?? "", maxLength: 6000,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const value = event.currentTarget.value;
        setFields((current) => ({ ...current, [field.id]: value }));
      },
      required: field.required, "aria-describedby": field.hint ? `${id}-hint` : undefined
    };
    return (
      <div key={field.id} className={multiline ? "space-y-1 sm:col-span-2" : "min-w-0 space-y-1"}>
        <label className="text-sm font-medium" htmlFor={id}>{field.label}</label>
        {multiline
          ? <Textarea {...shared} rows={3} />
          : <Input {...shared} type={field.kind === "url" || field.kind === "number" ? field.kind : "text"}
              min={field.routineInterval?.min} max={field.routineInterval?.max} />}
        {field.hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{field.hint}</p> : null}
      </div>
    );
  }

  async function execute(message: string, operation: () => Promise<void>) {
    if (submitLock.current) return;
    submitLock.current = true;
    setBusy(true);
    onBusyChange(true);
    setStatus(message);
    setError("");
    try {
      await operation();
    } catch (error) {
      setError(error instanceof Error ? error.message : "OpenClaw could not complete this request.");
    } finally {
      setStatus("");
      submitLock.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  function preview(source: EmployeeTemplateSource, fields?: Record<string, string>, existing = false) {
    return execute("Reading the native installation plan…", async () => {
      setApproved(false);
      setVerifyRoutines(false);
      setAttempted(false);
      setReview(await requestTemplate<EmployeeTemplateReview>(existing && workspace
        ? { intent: "review", source, fields, workspaceId: workspace.id, objective }
        : { intent: "review", source, fields }));
    });
  }

  function chooseArchive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const archive = new FormData(event.currentTarget).get("archive");
    if (!(archive instanceof File) || !archive.size || archive.size > archiveLimit) {
      setError("Choose an OpenClaw .tgz archive of up to 1 MiB.");
      return;
    }
    void execute("Reading the native installation plan…", async () => {
      const archiveBase64 = await readArchive(archive);
      setApproved(false);
      setVerifyRoutines(false);
      setAttempted(false);
      setReview(await requestTemplate<EmployeeTemplateReview>({
        intent: "review", source: { kind: "archive", archiveBase64 }
      }));
    });
  }

  function hire() {
    if (!review?.reviewId || attempted) return;
    const reviewId = review.reviewId;
    void execute("OpenClaw is installing the employee…", async () => {
      setAttempted(true);
      let outcome: EmployeeHireResult;
      try {
        outcome = await requestTemplate<EmployeeHireResult>({
          intent: review.workspaceName ? "apply-workspace" : "apply", reviewId, confirm: true, dependencyConsent: approved,
          ...(review.workspaceName ? {} : { verifyRoutines })
        });
      } catch (error) {
        setResult({
          state: "uncertain", agentId: review.agentId, visible: false,
          messages: ["The hire could not be confirmed. Check its status before starting another hire."]
        });
        throw error;
      }
      setResult(outcome);
      if (outcome.visible) await onRefresh();
    });
  }

  function checkStatus() {
    if (!review?.reviewId) return;
    const reviewId = review.reviewId;
    void execute("Checking the native employee and workspace…", async () => {
      const outcome = await requestTemplate<EmployeeHireResult>({ intent: "status", reviewId });
      setResult(outcome);
      if (outcome.visible) await onRefresh();
    });
  }

  const joining = placement === "existing" && Boolean(workspace && template?.workspaceFields);
  const setupFields = template?.fields.filter(({ id }) => !joining || template.workspaceFields?.includes(id)) ?? [];

  return (
    <section className="mx-auto w-full max-w-2xl space-y-5">
      {stage === "catalog" ? (
        <>
          <h2 ref={stageHeading} tabIndex={-1} className="text-lg font-semibold">Ready-made employees</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {EMPLOYEE_TEMPLATES.map((entry) => (
              <button key={entry.id} type="button" disabled={busy}
                className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card p-4 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
                onClick={() => {
                  setError("");
                  setPlacement(workspace && entry.workspaceFields ? "existing" : "dedicated");
                  setObjective("");
                  setFields(Object.fromEntries(entry.fields.map((field) => [field.id, field.initial ?? ""])));
                  setTemplate(entry);
                }}>
                <EmployeeAvatar name={entry.name} avatar={entry.portrait} />
                <span className="min-w-0 space-y-1">
                  <span className="block font-semibold">{entry.name}</span>
                  <span className="block text-sm text-muted-foreground">{entry.summary}</span>
                </span>
              </button>
            ))}
          </div>
          <fieldset disabled={busy}>
            <legend className="sr-only">Find or import a template</legend>
            <p className="mb-2 text-sm text-muted-foreground">ClawHub and imported templates create a dedicated workspace.</p>
            <ClawHubTemplateCatalog onSelect={(entry) => void preview({ kind: "clawhub", ...entry })} />
            <details className="mt-3 rounded-xl border border-border px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium">Import an OpenClaw template</summary>
              <form onSubmit={chooseArchive} className="mt-3 space-y-2">
                <label className="block" htmlFor={`${idPrefix}-archive`}>Native .tgz archive</label>
                <Input id={`${idPrefix}-archive`} name="archive" type="file" accept=".tgz,.tar.gz" required />
                <Button type="submit" size="sm" variant="secondary">Review archive</Button>
              </form>
            </details>
          </fieldset>
        </>
      ) : null}

      {stage === "configure" && template ? (
        <form aria-labelledby={`${idPrefix}-configure`} className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const fields = Object.fromEntries(setupFields.map(({ id }) => [id, String(form.get(id) ?? "")]));
          void preview({ kind: "bundled", id: template.id }, fields, joining);
        }}>
          <h2 id={`${idPrefix}-configure`} ref={stageHeading} tabIndex={-1} className="text-lg font-semibold">Configure {template.name}</h2>
          {workspace && template.workspaceFields ? (
            <fieldset disabled={busy} className="space-y-2 text-sm">
              <legend className="mb-1 font-medium">Workspace</legend>
              <label className="flex min-h-11 items-center gap-2">
                <input type="radio" name={`${idPrefix}-placement`} checked={placement === "existing"} onChange={() => setPlacement("existing")} />
                Join {workspace.name}
              </label>
              <label className="flex min-h-11 items-center gap-2">
                <input type="radio" name={`${idPrefix}-placement`} checked={placement === "dedicated"} onChange={() => setPlacement("dedicated")} />
                Create a dedicated workspace
              </label>
            </fieldset>
          ) : null}
          {joining ? (
            <div className="space-y-1">
              <label className="text-sm font-medium" htmlFor={`${idPrefix}-objective`}>First objective (optional)</label>
              <Textarea id={`${idPrefix}-objective`} value={objective} onChange={event => setObjective(event.target.value)} maxLength={1200} rows={3} disabled={busy} />
            </div>
          ) : null}
          {setupFields.length ? <>
          <p className="text-sm text-muted-foreground">Enter approved public URLs and business details for this role.</p>
          <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">
            <legend className="sr-only">Business details</legend>
            {setupFields.filter((field) => field.required).map(renderField)}
            {setupFields.some((field) => !field.required) ? (
              <details className="rounded-lg border border-border px-3 sm:col-span-2"
                onInvalidCapture={(event) => { event.currentTarget.open = true; }}>
                <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">Optional details</summary>
                <div className="grid gap-4 pb-3 sm:grid-cols-2">
                  {setupFields.filter((field) => !field.required).map(renderField)}
                </div>
              </details>
            ) : null}
          </fieldset>
          </> : null}
          {template.work?.some(({ authorization }) => authorization) ? (
            <p className="text-sm text-muted-foreground">Research can start independently. Review account access before submissions or follow-up.</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => { setTemplate(undefined); setError(""); }}>Back</Button>
            <Button type="submit" disabled={busy}>Review permissions</Button>
          </div>
        </form>
      ) : null}

      {stage === "review" && review ? (
        <section className="min-w-0 space-y-4">
          <h2 ref={stageHeading} tabIndex={-1} className="text-lg font-semibold">Review installation</h2>
          <div>
            <p className="break-words font-medium">{template?.name ?? review.packageName}</p>
            <p className="break-all text-xs text-muted-foreground">{review.packageName} · {review.version}</p>
            {review.integrity && !review.workspaceName ? <p className="break-all text-xs text-muted-foreground">{review.integrity}</p> : null}
          </div>
          <p className="text-sm">{review.workspaceName
            ? <>OpenClaw will add this employee to <strong>{review.workspaceName}</strong>. The shared library is connected when available.</>
            : "OpenClaw will create a new employee and a dedicated workspace."}</p>
          {review.workspaceName
            ? review.schedules.length > 0 && <p className="text-sm">The reviewed routine starts paused.</p>
            : installationDetails}
          {review.work?.some(({ authorization }) => authorization) ? (
            <p className="text-sm text-muted-foreground">Hiring does not grant access to browser accounts or inboxes.</p>
          ) : null}
          {review.canVerifyRoutines ? <p className="break-words text-sm">
            <strong>Routine tools</strong> {review.routineTools.join(", ")}
          </p> : null}
          {review.manifest || review.files.length ? (
            <details className="rounded-lg border border-border px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium">Review instructions and package contents</summary>
              {review.workspaceName && <div className="mt-2 space-y-2">
                {review.integrity ? <p className="break-all text-xs text-muted-foreground">{review.integrity}</p> : null}
                {installationDetails}
              </div>}
              {review.files.map((file, index) => (
                <details key={`${file.path}:${index}`} className="mt-2">
                  <summary className="cursor-pointer break-all">{file.path}</summary>
                  <pre className="whitespace-pre-wrap break-words p-2 text-xs">{file.content}</pre>
                </details>
              ))}
              {review.manifest ? (
                <details className="mt-2">
                  <summary className="cursor-pointer">Template manifest</summary>
                  <pre className="whitespace-pre-wrap break-words p-2 text-xs">{review.manifest}</pre>
                </details>
              ) : null}
            </details>
          ) : null}
          {!!review.plugins.length && (
            <ul className="space-y-2 text-sm" aria-label="Plugin capability grants">
              {review.plugins.map((plugin) => <li key={plugin.name} className="break-all"><strong>{plugin.name}</strong>
                <ul>{plugin.capabilities.map((capability) => <li key={capability}>{capability}</li>)}</ul>
              </li>)}
            </ul>
          )}
          {[...review.blockers, ...review.warnings].map((message, index) => (
            <p key={index} className="break-words rounded-lg border border-border p-3 text-sm">{message}</p>
          ))}
          {review.needsDependencyConsent && review.reviewId ? (
            <label className="flex min-h-11 items-start gap-2 rounded-lg border border-border p-3 text-sm">
              <input type="checkbox" checked={approved} disabled={busy} onChange={(event) => setApproved(event.target.checked)} />
              I reviewed the source, warnings, and dependency permissions for this release.
            </label>
          ) : null}
          {review.canVerifyRoutines && review.reviewId ? (
            <label className="flex min-h-11 items-start gap-2 rounded-lg border border-border p-3 text-sm">
              <input type="checkbox" checked={verifyRoutines} disabled={busy}
                onChange={(event) => setVerifyRoutines(event.target.checked)} />
              Run one scheduled check with routines paused.
            </label>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => { setReview(undefined); setError(""); }}>Back</Button>
            <Button type="button" onClick={hire}
              disabled={busy || !review.reviewId || attempted || (review.needsDependencyConsent && !approved)}>Hire employee</Button>
          </div>
        </section>
      ) : null}

      {result ? (
        <section className="space-y-3">
          <h2 ref={stageHeading} tabIndex={-1} className="text-lg font-semibold">
            {result.state === "complete" ? "Employee hired" : result.state === "installing" ? "Installation in progress"
              : result.visible ? "Employee created with setup pending" : "Check installation"}
          </h2>
          <p className="break-all text-sm text-muted-foreground">{result.agentId}</p>
          {result.messages.map((message) => <p key={message} className="text-sm">{message}</p>)}
          {result.readiness?.length ? (
            <section className="rounded-lg border border-border p-3" aria-labelledby={`${idPrefix}-readiness`}>
              <h3 id={`${idPrefix}-readiness`} className="text-sm font-semibold">Work readiness</h3>
              <ul className="mt-2 grid gap-2 text-sm">
                {result.readiness.map(({ label, tools, authorization }) => (
                  <li key={label} className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                    <span>{label}</span>
                    <span className="text-muted-foreground">
                      {tools === "missing" ? "Tools unavailable" : tools === "unverified" ? "Tools unverified" : "Tools available"}
                      {authorization ? ` · ${authorization === "inbox-account" ? "Inbox" : "Account"} access unverified` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {result.visible ? (
            <div className="flex flex-wrap gap-2">
              <Button asChild><Link href={`/agents/${encodeURIComponent(result.agentId)}`}>Open employee</Link></Button>
              {result.readiness?.length ? (
                <Button asChild variant="secondary"><Link href={`/agents/${encodeURIComponent(result.agentId)}?tab=capabilities`}>Check abilities</Link></Button>
              ) : null}
            </div>
          ) : result.state === "uncertain" || result.state === "installing" ? (
            <Button type="button" variant="secondary" disabled={busy} onClick={checkStatus}>Check status</Button>
          ) : null}
        </section>
      ) : null}
      <p role="status" className={status ? "text-sm text-muted-foreground" : "sr-only"}>{status}</p>
      {error ? <p role="alert" className="break-words rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}</p> : null}
    </section>
  );
}

async function requestTemplate<T>(body: unknown) {
  const response = await fetch("/api/workspaces/templates", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "OpenClaw template request failed.");
  return data;
}

function readArchive(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = () => reject(new Error("The template archive could not be read."));
    reader.readAsDataURL(file);
  });
}
