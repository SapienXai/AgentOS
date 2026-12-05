import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { setOpenClawAdapterForTesting, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { continueChannelSetupWizard, startChannelSetupWizard } from "@/lib/openclaw/application/channel-setup-wizard-service";
import type { ConnectorCatalogResponse } from "@/lib/agentos/integrations/connector-catalog";

const catalog = async (): Promise<ConnectorCatalogResponse> => ({
  source: "openclaw-gateway",
  catalogVersion: null,
  complete: true,
  channels: [{ id: "whatsapp", label: "WhatsApp", installed: false, origin: "installable", docsUrl: null }]
});

afterEach(() => setOpenClawAdapterForTesting(null));

test("channel setup calls the native wizard for the selected provider and keeps its session actor-bound", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  setOpenClawAdapterForTesting({
    callNativeGateway: async <T>(method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === "wizard.start") return {
        sessionId: "native-session",
        done: false,
        status: "running",
        step: { id: "value", type: "text", sensitive: true, initialValue: "private" }
      } as T;
      return {
        done: true,
        status: "done",
        accounts: [{ channel: "discord", accountId: "other" }, { channel: "whatsapp", accountId: "company" }]
      } as T;
    }
  } as unknown as OpenClawAdapter);
  const started = await startChannelSetupWizard("whatsapp", "owner", {}, new AbortController().signal, catalog);
  assert.equal(started.result.step?.initialValue, undefined);
  await assert.rejects(() => continueChannelSetupWizard(started.sessionId, "another-owner", "next", {}), /no longer active/);
  const result = await continueChannelSetupWizard(started.sessionId, "owner", "next", {}, { stepId: "value", value: "entered" });
  assert.deepEqual(result?.accounts, [{ channel: "whatsapp", accountId: "company" }]);
  assert.deepEqual(calls, [
    { method: "wizard.start", params: { flow: "channels", channel: "whatsapp" } },
    { method: "wizard.next", params: { sessionId: "native-session", answer: { stepId: "value", value: "entered" } } }
  ]);
});

test("closing channel setup tells the Gateway to close input for that exact wizard", async () => {
  const calls: unknown[] = [];
  setOpenClawAdapterForTesting({
    callNativeGateway: async <T>(method: string, params: Record<string, unknown>) => {
      calls.push([method, params]);
      return (method === "wizard.start" ? { sessionId: "close-me", done: false, status: "running" } : { status: "cancelled" }) as T;
    }
  } as unknown as OpenClawAdapter);
  const started = await startChannelSetupWizard("whatsapp", "owner", {}, new AbortController().signal, catalog);
  await continueChannelSetupWizard(started.sessionId, "owner", "cancel", {});
  await assert.rejects(() => continueChannelSetupWizard(started.sessionId, "owner", "next", {}), /no longer active/);
  assert.deepEqual(calls.at(-1), ["wizard.cancel", { sessionId: "close-me", closeInput: true }]);
});
