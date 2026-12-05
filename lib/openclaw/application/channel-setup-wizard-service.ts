import "server-only";

import { getOpenClawAdapter, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { getNativeConnectorChannelCatalog } from "@/lib/openclaw/application/channel-connect-service";
import { channelWizardResultSchema, channelWizardSessionSchema, type ChannelWizardResult } from "@/lib/openclaw/domains/channel-setup-wizard";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";
import { OpenClawGatewayClientError } from "@/lib/openclaw/client/native-ws-gateway-errors";
import { redactSecretText } from "@/lib/security/redaction";

const SETUP_IDLE_MS = 15 * 60_000;

type ActiveWizard = {
  adapter: OpenClawAdapter;
  connectionId: string | null;
  actorId: string;
  provider: string;
  busy: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

const activeWizards = new Map<string, ActiveWizard>();

function nativeWizardCall(
  adapter: OpenClawAdapter,
  method: string,
  params: Record<string, unknown>,
  options: OpenClawCommandOptions = {}
) {
  if (!adapter.callNativeGateway) throw new OpenClawGatewayClientError("Native channel setup is unavailable on this Gateway.", "unsupported");
  return adapter.callNativeGateway<unknown>(method, params, { ...options, timeoutMs: method === "wizard.cancel" ? 15_000 : 120_000 }, "mutation");
}

function publicResult(payload: unknown, provider: string): ChannelWizardResult {
  const result = channelWizardResultSchema.parse(payload);
  const step = result.step;
  return {
    done: result.done,
    status: result.status,
    error: result.error ? redactSecretText(result.error) : undefined,
    accounts: result.accounts?.filter((entry) => entry.channel === provider),
    step: step ? {
      id: step.id,
      type: step.type,
      title: step.title ? redactSecretText(step.title) : undefined,
      message: step.message ? redactSecretText(step.message) : undefined,
      placeholder: step.placeholder,
      sensitive: step.sensitive,
      executor: step.executor,
      externalUrl: step.externalUrl,
      deviceCode: step.deviceCode,
      options: step.options?.map(({ value, label, hint }) => ({ value, label, hint })),
      initialValue: step.sensitive ? undefined : step.initialValue
    } : undefined
  };
}

function forget(sessionId: string, session: ActiveWizard) {
  clearTimeout(session.timer);
  if (activeWizards.get(sessionId) === session) activeWizards.delete(sessionId);
}

function cancel(sessionId: string, session: ActiveWizard) {
  forget(sessionId, session);
  return nativeWizardCall(session.adapter, "wizard.cancel", { sessionId, closeInput: true });
}

function expireInput(sessionId: string, session: ActiveWizard) {
  clearTimeout(session.timer);
  session.timer = setTimeout(() => void cancel(sessionId, session).catch(() => {}), SETUP_IDLE_MS);
  session.timer.unref();
}

export async function startChannelSetupWizard(
  provider: string,
  actorId: string,
  options: OpenClawCommandOptions,
  signal: AbortSignal,
  readCatalog = getNativeConnectorChannelCatalog
) {
  const root = getOpenClawAdapter();
  const adapter = root.capture?.() ?? root;
  const catalog = await readCatalog();
  if (!catalog.channels.some(({ id }) => id === provider)) {
    throw new Error("OpenClaw did not report an installable or available channel with this name.");
  }
  signal.throwIfAborted();
  // Keep this request alive so a late start can still be closed if the client leaves.
  const payload = await nativeWizardCall(adapter, "wizard.start", { flow: "channels", channel: provider }, options);
  const { sessionId } = channelWizardSessionSchema.parse(payload);
  const session: ActiveWizard = {
    adapter,
    actorId,
    provider,
    connectionId: adapter.getConnectionIdentity?.().connectionId ?? null,
    busy: false
  };
  try {
    signal.throwIfAborted();
    const result = publicResult(payload, provider);
    if (!result.done) {
      activeWizards.set(sessionId, session);
      expireInput(sessionId, session);
    }
    return { sessionId, result };
  } catch (error) {
    await cancel(sessionId, session).catch(() => {});
    throw error;
  }
}

export async function continueChannelSetupWizard(
  sessionId: string,
  actorId: string,
  action: "next" | "cancel",
  options: OpenClawCommandOptions,
  answer?: { stepId: string; value?: unknown }
) {
  const session = activeWizards.get(sessionId);
  if (!session || session.actorId !== actorId) throw new Error("This channel setup session is no longer active.");
  if (action === "cancel") {
    await cancel(sessionId, session);
    return null;
  }
  const connectionId = session.adapter.getConnectionIdentity?.().connectionId ?? null;
  if (session.connectionId && connectionId !== session.connectionId) {
    forget(sessionId, session);
    throw new Error("OpenClaw reconnected. Start channel setup again.");
  }
  if (session.busy) throw new Error("OpenClaw is still processing the previous step.");
  session.busy = true;
  expireInput(sessionId, session);
  try {
    const payload = await nativeWizardCall(session.adapter, "wizard.next", { sessionId, ...(answer ? { answer } : {}) }, options);
    const result = publicResult(payload, session.provider);
    if (result.done) forget(sessionId, session);
    return result;
  } finally {
    session.busy = false;
  }
}
