import "server-only";

import { z } from "zod";
import { getOpenClawAdapter, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import type { CredentialRecovery } from "@/lib/openclaw/domains/model-setup-wizard";
import { checkTailscaleIngress, requireSameOriginMutation } from "@/lib/security/instance-protection-route";
import { createHash } from "node:crypto";
import { auditResultForNativeDoctorMutation, executeNativeDoctorMutation, getNativeDoctorSnapshot, reconcileNativeDoctorMutation } from "@/lib/openclaw/application/native-doctor-service";
import { resolveGatewayRuntimeIdentity } from "@/lib/openclaw/lifecycle/runtime-discovery";
import { recordAgentOsAuditEvent } from "@/lib/security/agentos-audit";
import { readInstanceSessionCookie } from "@/lib/security/instance-protection";
import { evaluateLocalOperatorRequest, isLoopbackHost } from "@/lib/security/local-operator";
import { requireAgentOsProductPermission, requireOwnerProductPermission } from "@/lib/security/agentos-product-authorization";

export function readLocalCredentialOwner(request: Request) {
  return credentialOwner(request, "setup");
}

type RecoverySource = "setup" | "chat";

async function credentialOwner(request: Request, source: RecoverySource) {
  const permission = await requireAgentOsProductPermission(request, "secrets.manage");
  if ("response" in permission || !permission.actor.authenticated ||
      !requireOwnerProductPermission(permission.actor, "secrets.manage")) {
    return { reason: "owner" as const };
  }
  const actor = permission.actor;
  const runtime = resolveGatewayRuntimeIdentity();
  const localBrowser = evaluateLocalOperatorRequest({
    method: request.method, url: request.url, headers: request.headers,
    allowSafeMethods: false, allowTrustedRemote: false
  }).ok;
  // Setup and onboarding remain local. Only a verified native chat failure can
  // use the owner's existing, approved private Tailscale session.
  const privateChat = !localBrowser && source === "chat" && actor.authenticationMethod === "instance-session" &&
    request.method === "POST" && await checkTailscaleIngress(request).then(ingress =>
      ingress.allowed && ingress.origin !== null && ingress.origin === request.headers.get("origin"));
  if (runtime.deploymentMode !== "local" || runtime.ownership !== "agentos-managed" ||
      !isLoopbackHost(new URL(runtime.gatewayUrl).host) ||
      (!localBrowser && !privateChat)) {
    return { reason: "local-required" as const };
  }
  const cookie = readInstanceSessionCookie(request.headers);
  if (actor.authenticationMethod === "instance-session" && !cookie) return { reason: "owner" as const };
  const key = createHash("sha256").update(JSON.stringify([actor.actorId, actor.authenticationMethod, cookie ?? null])).digest("hex");
  return { key, actor };
}

const preflightSchema = z.object({
  safe: z.boolean(), blockers: z.array(z.unknown()), counts: z.object({ totalActive: z.number().int().nonnegative() })
});

const authSchema = z.object({ providers: z.array(z.unknown()) });
const openAiProvider = z.object({
  provider: z.literal("openai"),
  effectiveProfileOrder: z.array(z.string()),
  profiles: z.array(z.object({ profileId: z.string(), status: z.string(), reasonCode: z.string().nullish() }))
});
const probeSchema = z.object({
  provider: z.literal("openai"), status: z.enum(["ok", "auth"]),
  results: z.array(z.object({ profileId: z.string().optional(), status: z.string() }))
});

async function currentProfile(adapter: OpenClawAdapter, agentId: string, signal: AbortSignal) {
  const auth = authSchema.parse(await adapter.call("models.authStatus", { agentId, refresh: true },
    { signal, timeoutMs: 8_000, allowCliFallback: false }));
  for (const entry of auth.providers) {
    const parsed = openAiProvider.safeParse(entry);
    if (!parsed.success) continue;
    const first = parsed.data.effectiveProfileOrder[0];
    return parsed.data.profiles.find(profile => profile.profileId === first && profile.reasonCode !== "setup_inactive");
  }
}

async function probeProfile(adapter: OpenClawAdapter, signal: AbortSignal, agentId: string, profileId: string) {
  const generation = adapter.getNativeConnectionGeneration?.();
  if (generation == null) return null;
  const probe = probeSchema.safeParse(await adapter.call("models.probe", { agentId, provider: "openai", profileId },
    { signal, timeoutMs: 25_000, allowCliFallback: false, expectedConnectionGeneration: generation }));
  if (!probe.success || adapter.getNativeConnectionGeneration?.() !== generation) return null;
  const { status, results } = probe.data;
  return results.length === 1 && results[0].profileId === profileId && results[0].status === status ? status : null;
}

let restartPending = false;
let nextRestartAt = 0;

type LocalOwner = Extract<Awaited<ReturnType<typeof readLocalCredentialOwner>>, { key: string }>;

// Onboarding can explicitly require applying its own pending configuration.
// A failed Models sign-in must never silently apply an unrelated revision.
async function restartIdleGateway(adapter: OpenClawAdapter, signal: AbortSignal, authorize: () => Promise<LocalOwner | null>,
  onboarding: boolean, expectedGeneration?: number): Promise<CredentialRecovery> {
  if (restartPending || Date.now() < nextRestartAt) return "cooldown";
  restartPending = true;
  try {
    const commandOptions = { signal, allowCliFallback: false };
    const before = await getNativeDoctorSnapshot({ adapter, commandOptions, discoverAvailability: false });
    const generation = before.identity.connectionGeneration;
    if (expectedGeneration !== undefined && generation !== expectedGeneration) return "unverified";
    if (!before.identity.authenticated || !before.identity.deviceId || !before.identity.connectionId || generation === null ||
        !before.config.valid || (!onboarding && before.config.application !== "applied")) return "unverified";
    const bound = { ...commandOptions, expectedConnectionGeneration: generation };
    const check = preflightSchema.safeParse(await adapter.getNativeGatewayRestartPreflight?.(bound));
    if (!check.success) return "unverified";
    if (!check.data.safe || check.data.counts.totalActive || check.data.blockers.length) return "busy";
    const owner = await authorize();
    if (!owner) return "local-required";
    signal.throwIfAborted();
    if (adapter.getNativeConnectionGeneration?.() !== generation ||
        adapter.getConnectionIdentity?.()?.connectionId !== before.identity.connectionId) return "unverified";
    nextRestartAt = Date.now() + 60_000;
    const mutation = await executeNativeDoctorMutation({ action: "gateway.restart.request", input: {
      reason: "AgentOS OpenAI credential authority recovery", skipDeferral: false
    } }, { adapter, commandOptions: bound });
    const result = await reconcileNativeDoctorMutation(mutation, { before, adapter, commandOptions });
    await recordAgentOsAuditEvent({
      actor: owner.actor, operation: "gateway.restart.request", targetKind: "gateway", targetId: before.identity.connectionId,
      result: auditResultForNativeDoctorMutation(result.outcome, result.verification.status)
    }).catch(() => {});
    return result.verification.status === "verified" ? "verified" : "unverified";
  } finally {
    restartPending = false;
  }
}

function scopedRecovery(request: Request, ownerKey: string, source: RecoverySource) {
  const root = getOpenClawAdapter();
  const adapter = root.capture?.() ?? root;
  const authorize = async () => {
    if (await requireSameOriginMutation(request)) return null;
    const owner = await credentialOwner(request, source);
    if (!owner.key || owner.key !== ownerKey || !requireOwnerProductPermission(owner.actor, "lifecycle.manage") ||
        adapter.getConnectionIdentity?.()?.client !== getOpenClawAdapter().getConnectionIdentity?.()?.client) return null;
    return owner;
  };
  return { adapter, authorize };
}

export async function restartAfterSignIn(request: Request, ownerKey: string, signal: AbortSignal) {
  const { adapter, authorize } = scopedRecovery(request, ownerKey, "setup");
  return await restartIdleGateway(adapter, signal, authorize, true) === "verified";
}

export async function recoverOpenAiCredentialAuthority(request: Request, actorId: string, agentId?: string): Promise<CredentialRecovery> {
  const owner = await readLocalCredentialOwner(request);
  if (!owner.key || owner.actor.actorId !== actorId) return "local-required";
  const { adapter, authorize } = scopedRecovery(request, owner.key, "setup");
  if (!await authorize()) return "local-required";
  return recoverCurrentConnection(adapter, request.signal, authorize, agentId);
}

export async function recoverChatCredentialAuthority(request: Request, actorId: string, agentId: string,
  connection: { client: object; connectionId: string | null } | undefined): Promise<CredentialRecovery> {
  if (!connection?.connectionId || await requireSameOriginMutation(request)) return "unverified";
  const owner = await credentialOwner(request, "chat");
  if (!owner.key || owner.actor.actorId !== actorId) return "local-required";
  const { adapter, authorize } = scopedRecovery(request, owner.key, "chat");
  if (!await authorize()) return "local-required";
  const current = adapter.getConnectionIdentity?.();
  if (current?.client !== connection.client || current.connectionId !== connection.connectionId) return "unverified";
  return recoverCurrentConnection(adapter, request.signal, authorize, agentId, "chat");
}

export async function recoverCurrentConnection(adapter: OpenClawAdapter, signal: AbortSignal,
  authorize: () => Promise<LocalOwner | null>, agentId?: string, source: RecoverySource = "setup"): Promise<CredentialRecovery> {
  try {
    if (!agentId) {
      const agents = await adapter.listAgents({ signal, allowCliFallback: false, timeoutMs: 8_000 });
      if (agents.selectionRequired || !agents.defaultId) return "unverified";
      agentId = agents.defaultId;
    }
    const generation = adapter.getNativeConnectionGeneration?.();
    if (generation == null) return "unverified";
    const prior = await currentProfile(adapter, agentId, signal);
    if (!prior?.profileId || adapter.getNativeConnectionGeneration?.() !== generation) return "unverified";
    if (source === "chat") {
      if (prior.status !== "ok") return "unverified";
      if (restartPending || Date.now() < nextRestartAt) return "cooldown";
      const status = await probeProfile(adapter, signal, agentId, prior.profileId);
      if (!status || !await authorize()) return "unverified";
      const refreshed = await currentProfile(adapter, agentId, signal);
      if (refreshed?.profileId !== prior.profileId || refreshed.status !== "ok" ||
          adapter.getNativeConnectionGeneration?.() !== generation) return "unverified";
      if (status === "ok") return "verified";
    }
    const restart = await restartIdleGateway(adapter, signal, authorize, false, generation);
    if (restart !== "verified") return restart;
    if (!await authorize()) return "unverified";
    const current = await currentProfile(adapter, agentId, signal);
    if (!current || current.status !== "ok" || prior.profileId !== current.profileId) return "unverified";
    return await probeProfile(adapter, signal, agentId, current.profileId) === "ok" ? "verified" : "unverified";
  } catch {
    return "unverified";
  }
}
