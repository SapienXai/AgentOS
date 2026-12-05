"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function NativeChannelQr({ onLinked, initialAccountId }: {
  onLinked: () => Promise<void>;
  initialAccountId?: string;
}) {
  const [accountId, setAccountId] = useState(initialAccountId ?? "");
  const [qr, setQr] = useState("");
  const [sessionKey, setSessionKey] = useState("");
  const [message, setMessage] = useState("");
  const [linked, setLinked] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => () => pending.current?.abort(), []);

  async function run(action: "web-login-start" | "web-login-wait") {
    if (pending.current || !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(accountId)) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/openclaw/channels/connect", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ action, provider: "whatsapp", accountId,
          ...(action === "web-login-start" ? { force: false } : { currentQrDataUrl: qr, sessionKey: sessionKey || undefined }) })
      });
      const payload = await response.json() as { error?: string; result?: { connected?: boolean; qrDataUrl?: string; sessionKey?: string; message?: string } };
      if (!response.ok) throw new Error(payload.error || "OpenClaw could not start WhatsApp linking.");
      const result = payload.result;
      if (controller.signal.aborted) return;
      if (result?.connected) {
        setLinked(true);
        setQr("");
        setMessage("OpenClaw reports the account linked. Select its route to grant this employee access.");
        await onLinked();
      } else {
        if (typeof result?.qrDataUrl === "string" && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(result.qrDataUrl)) setQr(result.qrDataUrl);
        if (result?.sessionKey) setSessionKey(result.sessionKey);
        setMessage(result?.message ?? "Check the link after scanning the OpenClaw QR code.");
      }
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "OpenClaw could not confirm the account.");
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="space-y-2 rounded-xl border border-border p-3">
      <p className="text-sm font-medium">Link a dedicated WhatsApp account</p>
      <p className="text-xs text-muted-foreground">Open WhatsApp → Linked devices → Link a device. Display this QR on a second screen if you are using the same phone.</p>
      {initialAccountId ? <p className="break-all text-xs text-muted-foreground">OpenClaw account · {initialAccountId}</p> : <label className="block space-y-1 text-xs font-medium">
        <span>OpenClaw account ID</span>
        <Input value={accountId} onChange={(event) => setAccountId(event.target.value.trim().toLowerCase())}
          disabled={busy || Boolean(qr)} autoComplete="off" maxLength={128} placeholder="company-whatsapp" />
      </label>}
      {qr ? <Image alt="WhatsApp link QR code" width={180} height={180} src={qr} unoptimized className="size-44" /> : null}
      {!linked ? <Button type="button" size="sm" className="min-h-11" disabled={busy || !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(accountId)}
        onClick={() => void run(qr ? "web-login-wait" : "web-login-start")}>{busy ? "Waiting for OpenClaw…" : qr ? "Check link" : "Show QR code"}</Button> : null}
      {qr && !busy ? <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => { setQr(""); setSessionKey(""); setMessage(""); }}>Close QR</Button> : null}
      {message ? <p role="status" className="text-xs text-muted-foreground">{message}</p> : null}
    </section>
  );
}
