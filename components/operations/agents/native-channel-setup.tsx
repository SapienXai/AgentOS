"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import { NativeChannelQr } from "@/components/operations/agents/native-channel-qr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ChannelWizardResult } from "@/lib/openclaw/domains/channel-setup-wizard";
import { resolveModelSetupSignInUrl } from "@/lib/openclaw/domains/model-setup-wizard";

const setupUrl = "/api/openclaw/channels/setup-wizard";

function matchesChoice(left: unknown, right: unknown) {
  return Object.is(left, right) || (left !== null && right !== null &&
    typeof left === "object" && typeof right === "object" && JSON.stringify(left) === JSON.stringify(right));
}

function closeInput(sessionId: string) {
  return fetch(setupUrl, {
    method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "cancel", sessionId })
  });
}

export function NativeChannelSetup({ provider, label, onConfigured, onOpenControlUi }: {
  provider: string;
  label: string;
  onConfigured: (accountId?: string) => Promise<void>;
  onOpenControlUi: () => Promise<void>;
}) {
  const [result, setResult] = useState<ChannelWizardResult | null>(null);
  const [value, setValue] = useState<unknown>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fallback, setFallback] = useState(false);
  const session = useRef<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const step = result?.step;
  const accountId = result?.accounts?.[0]?.accountId;
  const automaticProgress = step?.type === "progress" && step.executor === "gateway" && !step.deviceCode && !step.externalUrl;

  useEffect(() => () => {
    pending.current?.abort();
    if (session.current) void closeInput(session.current).catch(() => {});
  }, []);

  async function run(action: "start" | "next", answer?: { stepId: string; value?: unknown }) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    setFallback(false);
    setBusy(true);
    if (step?.sensitive) setValue(undefined);
    try {
      const response = await fetch(setupUrl, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify(action === "start" ? { action, provider } : { action, sessionId: session.current, answer })
      });
      const payload = await response.json() as { sessionId?: string; result?: ChannelWizardResult; error?: string; code?: string };
      if (controller.signal.aborted) {
        if (payload.sessionId && !payload.result?.done) void closeInput(payload.sessionId).catch(() => {});
        return;
      }
      if (!response.ok || !payload.result) {
        setFallback(payload.code === "native-setup-unavailable");
        throw new Error(payload.error || "OpenClaw could not continue setup.");
      }
      const update = payload.result;
      session.current = update.done ? null : payload.sessionId ?? session.current;
      setResult(update);
      setValue(update.step?.initialValue);
      if (update.done && update.status === "done" && provider !== "whatsapp") await onConfigured(update.accounts?.[0]?.accountId);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "OpenClaw could not continue setup.");
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const advanceProgress = useEffectEvent(() => void run("next"));
  useEffect(() => {
    if (!automaticProgress || busy || error || result?.done) return;
    const timer = window.setTimeout(() => advanceProgress(), 250);
    return () => window.clearTimeout(timer);
  }, [automaticProgress, busy, error, result?.done, step?.id]);

  async function cancel() {
    const sessionId = session.current;
    session.current = null;
    pending.current?.abort();
    setResult(null);
    setValue(undefined);
    setBusy(Boolean(sessionId));
    setError("");
    setFallback(false);
    if (sessionId) {
      try {
        const response = await closeInput(sessionId);
        if (!response.ok) setError("OpenClaw could not confirm the session was closed. Refresh before starting again.");
      } catch {
        setError("OpenClaw could not confirm the session was closed. Refresh before starting again.");
      } finally {
        setBusy(false);
      }
    }
  }

  const signIn = step && resolveModelSetupSignInUrl(step);
  const currentError = error || result?.error;
  const submitStep = (answer: unknown) => {
    if (step) void run("next", step.executor === "gateway" ? undefined : { stepId: step.id, value: answer });
  };

  if (provider === "whatsapp" && result?.done && result.status === "done" && accountId) {
    return <NativeChannelQr initialAccountId={accountId} onLinked={() => onConfigured(accountId)} />;
  }

  return (
    <section aria-label={`${label} account setup`} className="space-y-3 rounded-xl border border-border bg-background/70 p-3">
      <div>
        <p className="text-sm font-semibold">{step?.title || `Set up ${label}`}</p>
        {step?.message ? <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">{step.message}</p> : null}
      </div>
      {currentError ? <p role="alert" className="break-words text-xs text-destructive">{currentError}</p> : null}
      {busy ? <p role="status" className="text-xs text-muted-foreground">Waiting for OpenClaw…</p> : null}
      {step?.deviceCode ? <p className="select-all break-all text-sm font-semibold">{step.deviceCode.code}</p> : null}
      {signIn ? <Button asChild size="sm" variant="secondary" className="min-h-11"><a href={signIn} target="_blank" rel="noopener noreferrer">Open provider sign-in</a></Button> : null}
      {step && !result?.done ? (
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); submitStep(value); }}>
          {step.type === "text" ? <label className="block space-y-1 text-xs font-medium"><span>{step.title || "OpenClaw setup value"}</span>
            <Input value={typeof value === "string" ? value : ""} onChange={(event) => setValue(event.target.value)}
              placeholder={step.placeholder} type={step.sensitive ? "password" : "text"} autoComplete={step.sensitive ? "off" : undefined} disabled={busy} />
          </label> : null}
          {step.type === "select" || step.type === "multiselect" ? <fieldset className="space-y-1" disabled={busy}>
            <legend className="sr-only">{step.title || "Available choices"}</legend>
            {step.options?.map((option, index) => {
              const multiple = step.type === "multiselect";
              const selected = Array.isArray(value) ? value : [];
              const checked = multiple ? selected.some((entry) => matchesChoice(entry, option.value)) : matchesChoice(value, option.value);
              return <label key={index} className="flex min-h-11 items-start gap-2 rounded-lg border border-border px-2.5 py-2 text-sm">
                <input type={multiple ? "checkbox" : "radio"} name={step.id} checked={checked} className="mt-1 shrink-0"
                  onChange={() => setValue(!multiple ? option.value : checked
                    ? selected.filter((entry) => !matchesChoice(entry, option.value)) : [...selected, option.value])} />
                <span className="min-w-0 break-words">{option.label}{option.hint ? <span className="block text-xs text-muted-foreground">{option.hint}</span> : null}</span>
              </label>;
            })}
          </fieldset> : null}
          <div className="flex flex-wrap gap-2">
            {step.type === "confirm" ? <>
              <Button type="button" variant="secondary" size="sm" className="min-h-11" disabled={busy} onClick={() => submitStep(false)}>No</Button>
              <Button type="button" size="sm" className="min-h-11" disabled={busy} onClick={() => submitStep(true)}>Yes, continue</Button>
            </> : automaticProgress && !error ? null : <Button type="submit" size="sm" className="min-h-11" disabled={busy || (step.type === "select" && value === undefined)}>
              {signIn ? "Continue after sign-in" : step.type === "progress" ? "Check progress" : "Continue"}
            </Button>}
            <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={() => void cancel()}>Cancel setup</Button>
          </div>
        </form>
      ) : session.current && !result?.done ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" className="min-h-11" disabled={busy} onClick={() => void run("next")}>Check progress</Button>
          <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={() => void cancel()}>Cancel setup</Button>
        </div>
      ) : <>
        {result?.status === "done" ? <p role="status" className="text-xs text-muted-foreground">{accountId ? "OpenClaw configured the account. Choose a route when the account comes online." : "The wizard finished without returning a configured account."}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" className="min-h-11" disabled={busy} onClick={() => void run("start")}>{result ? "Set up another account" : "Start setup"}</Button>
          {fallback ? <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={() => void onOpenControlUi()}>Open Control UI on Gateway host</Button> : null}
        </div>
      </>}
    </section>
  );
}
