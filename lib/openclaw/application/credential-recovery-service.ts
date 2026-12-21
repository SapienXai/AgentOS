import "server-only";

import { z } from "zod";
import { getOpenClawAdapter, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import type { CredentialRecovery } from "@/lib/openclaw/domains/model-setup-wizard";
import { requireSameOriginMutation } from "@/lib/security/instance-protection-route";
import { createHash } from "node:crypto";
import { auditResultForNativeDoctorMutation, executeNativeDoctorMutation, getNativeDoctorSnapshot, reconcileNativeDoctorMutation } from "@/lib/openclaw/application/native-doctor-service";
import { resolveGatewayRuntimeIdentity } from "@/lib/openclaw/lifecycle/runtime-discovery";
import { recordAgentOsAuditEvent } from "@/lib/security/agentos-audit";
import { readInstanceSessionCookie } from "@/lib/security/instance-protection";
import { evaluateLocalOperatorRequest, isLoopbackHost } from "@/lib/security/local-operator";
import { requireAgentOsProductPermission, requireOwnerProductPermission } from "@/lib/security/agentos-product-authorization";

export async function readLocalCredentialOwner(request: Request) {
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
  if (runtime.deploymentMode !== "local" || runtime.ownership !== "agentos-managed" ||
      !isLoopbackHost(new URL(runtime.gatewayUrl).host) ||
      !localBrowser) {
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
  provider: z.literal("openai"), status: z.literal("ok"),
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

let restartPending = false;
let nextRestartAt = 0;

type LocalOwner = Extract<Awaited<ReturnType<typeof readLocalCredentialOwner>>, { key: string }>;

// Onboarding can explicitly require applying its own pending configuration.
// A failed Models sign-in must never silently apply an unrelated revision.
async function restartIdleGateway(adapter: OpenClawAdapter, signal: AbortSignal, authorize: () => Promise<LocalOwner | null>,
  onboarding: boolean): Promise<CredentialRecovery> {
  if (restartPending || Date.now() < nextRestartAt) return "cooldown";
  restartPending = true;
  try {
    const commandOptions = { signal, allowCliFallback: false };
    const before = await getNativeDoctorSnapshot({ adapter, commandOptions, discoverAvailability: false });
    const generation = before.identity.connectionGeneration;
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
      reason: "AgentOS ChatGPT setup credential recovery", skipDeferral: false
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

function localRecovery(request: Request, ownerKey: string) {
  const root = getOpenClawAdapter();
  const adapter = root.capture?.() ?? root;
  const authorize = async () => {
    if (await requireSameOriginMutation(request)) return null;
    const owner = await readLocalCredentialOwner(request);
    if (!owner.key || owner.key !== ownerKey || !requireOwnerProductPermission(owner.actor, "lifecycle.manage") ||
        adapter.getConnectionIdentity?.()?.client !== getOpenClawAdapter().getConnectionIdentity?.()?.client) return null;
    return owner;
  };
  return { adapter, authorize };
}

export async function restartAfterSignIn(request: Request, ownerKey: string, signal: AbortSignal) {
  const { adapter, authorize } = localRecovery(request, ownerKey);
  return await restartIdleGateway(adapter, signal, authorize, true) === "verified";
}

export async function recoverOpenAiCredentialAuthority(request: Request, actorId: string, agentId?: string): Promise<CredentialRecovery> {
  const owner = await readLocalCredentialOwner(request);
  if (!owner.key || owner.actor.actorId !== actorId) return "local-required";
  const { adapter, authorize } = localRecovery(request, owner.key);
  if (!await authorize()) return "local-required";
  return recoverCurrentConnection(adapter, request.signal, authorize, agentId);
}

export async function recoverCurrentConnection(adapter: OpenClawAdapter, signal: AbortSignal,
  authorize: () => Promise<LocalOwner | null>, agentId?: string): Promise<CredentialRecovery> {
  try {
    if (!agentId) {
      const agents = await adapter.listAgents({ signal, allowCliFallback: false, timeoutMs: 8_000 });
      if (agents.selectionRequired || !agents.defaultId) return "unverified";
      agentId = agents.defaultId;
    }
    const prior = await currentProfile(adapter, agentId, signal);
    const restart = await restartIdleGateway(adapter, signal, authorize, false);
    if (restart !== "verified") return restart;
    if (!prior || !await authorize()) return "unverified";
    const current = await currentProfile(adapter, agentId, signal);
    if (!current || current.status !== "ok" || prior.profileId !== current.profileId) return "unverified";
    const probe = probeSchema.safeParse(await adapter.call("models.probe", {
      agentId, provider: "openai", profileId: current.profileId
    }, { signal, timeoutMs: 25_000, allowCliFallback: false }));
    return probe.success && probe.data.results.some(item => item.profileId === current.profileId && item.status === "ok")
      ? "verified" : "unverified";
  } catch {
    return "unverified";
  }
}
