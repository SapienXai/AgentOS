import { NextResponse } from "next/server";
import { z } from "zod";

import {
  auditResultForNativeDoctorMutation,
  buildNativeDoctorConfirmation,
  claimNativeUpdateRunAdmission,
  confirmationMatches,
  consumeNativeUpdateConfirmation,
  executeNativeDoctorMutation,
  getNativeDoctorSnapshot,
  issueNativeUpdateConfirmation,
  normalizeNativeUpdateRunOutcome,
  reconcileNativeDoctorMutation
} from "@/lib/openclaw/application/native-doctor-service";
import { runOwnerOpenClawUpdate } from "@/lib/openclaw/application/owner-runtime-review";
import { isOwnerRuntimeVersion } from "@/lib/openclaw/upstream/release-discovery";
import { getOpenClawLifecycleService } from "@/lib/openclaw/lifecycle/service";
import { getNormalOpenClawUpdatePolicy } from "@/lib/openclaw/application/normal-update-policy-service";
import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import {
  requireOwnerProductPermission,
  requireAgentOsProductPermission
} from "@/lib/security/agentos-product-authorization";
import { recordAgentOsAuditEvent } from "@/lib/security/agentos-audit";
import { redactErrorMessage, redactSecrets } from "@/lib/security/redaction";
import { guardNormalOpenClawUpdate } from "@/lib/openclaw/domains/normal-update-policy";
import { reconcileAgentOsSessionSecurityDefaults } from "@/lib/openclaw/domains/session-security-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const confirmationSchema = z.object({
  challengeId: z.string().uuid().nullable(),
  connectionId: z.string().nullable(),
  deviceId: z.string().nullable(),
  connectionGeneration: z.number().int().nonnegative().nullable(),
  currentVersion: z.string().nullable(),
  effectiveChannel: z.string().nullable(),
  availableVersion: z.string().nullable(),
  selectedVersion: z.string().refine(isOwnerRuntimeVersion).optional(),
  reviewFingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  updateReadStatus: z.enum(["available", "unavailable", "forbidden", "unknown"]),
  updateStatus: z.enum(["available", "current", "unavailable", "unknown"]),
  updateAvailable: z.boolean().nullable(),
  availabilitySource: z.enum(["native-gateway", "openclaw-cli-fallback"]).nullable(),
  authenticated: z.boolean().nullable(),
  grantedScopesKnown: z.boolean().nullable(),
  updateAuthorized: z.boolean(),
  runtimeStatus: z.enum(["healthy", "degraded", "unavailable", "unknown"]),
  statusReadStatus: z.enum(["available", "unavailable", "forbidden", "unknown"]),
  configReadStatus: z.enum(["available", "unavailable", "forbidden", "unknown"]),
  configValid: z.boolean().nullable(),
  configApplication: z.enum(["applied", "restart-required", "unknown"]),
  configuredRevisionHash: z.string().nullable(),
  appliedRevisionHash: z.string().nullable(),
  recoveryStatus: z.enum(["healthy", "needs-attention", "restart-required", "unavailable", "unknown"]),
  agentOsVersion: z.string().nullable(),
  compatibilityStatus: z.enum(["certified", "candidate", "blocked", "unknown"]).nullable(),
  compatibilityAllowed: z.boolean().nullable(),
  requiresAgentOsUpdate: z.boolean().nullable(),
  minRequiredAgentOsVersion: z.string().nullable()
}).strict();

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update.run"),
    confirmation: confirmationSchema.extend({ challengeId: z.string().uuid() }),
    unverifiedAcknowledged: z.boolean().optional(),
    note: z.string().trim().max(200).optional()
  }).strict(),
  z.object({
    action: z.literal("update.hold"),
    confirmation: confirmationSchema
  }).strict(),
  z.object({
    action: z.literal("gateway.restart.request"),
    confirmation: confirmationSchema,
    reason: z.string().trim().max(200).optional()
  }).strict(),
  z.object({
    action: z.literal("gateway.suspend.prepare"),
    confirmation: confirmationSchema,
    requestId: z.string().trim().min(1).max(128),
    terminalPolicy: z.enum(["preserve", "terminate"]).optional(),
    drain: z.boolean().optional()
  }).strict(),
  z.object({
    action: z.literal("gateway.suspend.status"),
    suspensionId: z.string().trim().min(1).max(128)
  }).strict(),
  z.object({
    action: z.literal("gateway.suspend.resume"),
    confirmation: confirmationSchema,
    suspensionId: z.string().trim().min(1).max(128)
  }).strict()
]);

export async function GET(request: Request) {
  const permission = await requireAgentOsProductPermission(request, "runtime.use");
  if ("response" in permission) return permission.response;

  const query = new URL(request.url).searchParams;
  const probe = query.get("probe") === "1";
  const selected = query.get("target");
  const canManageUpdates = requireOwnerProductPermission(permission.actor, "updates.manage");
  if (selected !== null && (!canManageUpdates || !isOwnerRuntimeVersion(selected))) {
    return NextResponse.json({ error: "An owner must choose an exact official OpenClaw release." }, { status: canManageUpdates ? 400 : 403 });
  }
  const snapshot = await getNativeDoctorSnapshot(probe ? { probe: true, refreshCheckout: true } : {});
  const policy = await getNormalOpenClawUpdatePolicy(snapshot, { refreshReview: probe && canManageUpdates, targetVersion: selected ?? undefined });
  const confirmation = buildNativeDoctorConfirmation(snapshot, {
    agentOsVersion: policy.agentOsVersion,
    decision: policy.agentOsDecision,
    selectedVersion: policy.selectedVersion,
    reviewFingerprint: policy.ownerReview?.fingerprint ?? undefined
  });
  return NextResponse.json(redactSecrets({
    snapshot,
    confirmation: canManageUpdates ? issueNativeUpdateConfirmation(confirmation, permission.actor.actorId) : undefined,
    policy,
    permissions: {
      canManageUpdates
    }
  }), {
    headers: { "Cache-Control": "no-store" }
  });
}

export async function POST(request: Request) {
  let input: z.infer<typeof actionSchema>;
  try {
    input = actionSchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid native Doctor operation." }, { status: 400 });
  }

  const permissionName = input.action.startsWith("update.") ? "updates.manage" : "lifecycle.manage";
  const permission = await requireAgentOsProductPermission(request, permissionName);
  if ("response" in permission) return permission.response;

  if (input.action.startsWith("update.") && !requireOwnerProductPermission(permission.actor, "updates.manage")) {
    return NextResponse.json({ error: "Only the instance owner can manage this OpenClaw update." }, { status: 403 });
  }

  const selectedVersion = input.action === "update.run" ? input.confirmation.selectedVersion : undefined;
  const policyFor = (snapshot: Awaited<ReturnType<typeof getNativeDoctorSnapshot>>) =>
    getNormalOpenClawUpdatePolicy(snapshot, { targetVersion: selectedVersion });
  const confirmFor = (snapshot: Awaited<ReturnType<typeof getNativeDoctorSnapshot>>, policy: Awaited<ReturnType<typeof policyFor>> | null) =>
    buildNativeDoctorConfirmation(snapshot, policy ? {
      agentOsVersion: policy.agentOsVersion,
      decision: policy.agentOsDecision,
      selectedVersion: policy.selectedVersion,
      reviewFingerprint: policy.ownerReview?.fingerprint ?? undefined
    } : undefined);

  let releaseUpdateAdmission: (() => void) | null = null;
  try {
    const adapter = getOpenClawAdapter();
    let current = await getNativeDoctorSnapshot({
      adapter,
      ...(input.action.startsWith("update.") ? { refreshCheckout: true } : {})
    });
    let policy = input.action !== "gateway.suspend.status"
      ? await policyFor(current)
      : null;
    let confirmationMatchesCurrent = input.action === "gateway.suspend.status"
      ? true
      : confirmationMatches(input.confirmation, confirmFor(current, policy));
    const recordRejectedMutation = () => recordAgentOsAuditEvent({
      actor: permission.actor,
      operation: `openclaw.${input.action}`,
      targetKind: "gateway",
      targetId: current.identity.connectionId ?? "current-gateway",
      result: "failed"
    }).catch(() => {});

    if (input.action === "update.run" && policy) {
      const gate = guardNormalOpenClawUpdate({
        policy,
        confirmationMatches: confirmationMatchesCurrent,
        unverifiedAcknowledged: input.unverifiedAcknowledged === true
      });
      if (!gate.allowed) {
        await recordRejectedMutation();
        return NextResponse.json(redactSecrets({
          error: gate.error,
          code: gate.code,
          policy
        }), {
          status: gate.status,
          headers: { "Cache-Control": "no-store" }
        });
      }
    }

    if (input.action === "update.run") {
      releaseUpdateAdmission = claimNativeUpdateRunAdmission();
      if (!releaseUpdateAdmission) {
        await recordRejectedMutation();
        return NextResponse.json(
          { error: "An OpenClaw native update request is already being reconciled. Refresh native status before trying again.", code: "UPDATE_ALREADY_RUNNING" },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        );
      }
      const currentConfirmation = confirmFor(current, policy);
      if (!consumeNativeUpdateConfirmation(input.confirmation, permission.actor.actorId, currentConfirmation)) {
        await recordRejectedMutation();
        return NextResponse.json(
          { error: "This OpenClaw update confirmation is expired, already used, or belongs to another account. Refresh status and confirm again.", code: "UPDATE_CONFIRMATION_STALE" },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        );
      }
    }

    if (input.action === "update.run") {
      const securityMigration = await reconcileAgentOsSessionSecurityDefaults({ adapter });
      if (securityMigration.status === "blocked-external-runtime" || securityMigration.status === "blocked-unsafe-policy") {
        return NextResponse.json(redactSecrets({
          error: securityMigration.status === "blocked-unsafe-policy"
            ? "OpenClaw explicitly enables cross-agent access but omits its allowlist. Configure an explicit allowlist before using the normal update path."
            : "OpenClaw session-security settings are omitted, and AgentOS cannot safely change configuration on this externally managed Gateway.",
          code: "UPDATE_SECURITY_POLICY_REQUIRED",
          migration: securityMigration
        }), { status: 409, headers: { "Cache-Control": "no-store" } });
      }
      if (securityMigration.status === "failed") {
        return NextResponse.json(redactSecrets({
          error: "AgentOS could not make the OpenClaw session-security defaults explicit. Refresh and retry after reviewing Gateway configuration.",
          code: "UPDATE_SECURITY_POLICY_REQUIRED",
          migration: securityMigration
        }), { status: 503, headers: { "Cache-Control": "no-store" } });
      }

      // Session-security preflight may update config. Read fresh runtime facts
      // and bind the final update call to the exact confirmation again.
      current = await getNativeDoctorSnapshot({ adapter, refreshCheckout: true });
      policy = await policyFor(current);
      confirmationMatchesCurrent = confirmationMatches(
        input.confirmation,
        confirmFor(current, policy)
      );
      const freshGate = guardNormalOpenClawUpdate({
        policy,
        confirmationMatches: confirmationMatchesCurrent,
        unverifiedAcknowledged: input.unverifiedAcknowledged === true
      });
      if (!freshGate.allowed) {
        await recordRejectedMutation();
        return NextResponse.json(redactSecrets({ error: freshGate.error, code: freshGate.code, policy }), {
          status: freshGate.status,
          headers: { "Cache-Control": "no-store" }
        });
      }
    }

    if (input.action === "update.hold" && policy && !confirmationMatchesCurrent) {
      await recordRejectedMutation();
      return NextResponse.json(
        redactSecrets({
          error: "The OpenClaw Gateway identity, update channel, or available target changed. Refresh before retrying.",
          code: "UPDATE_CONFIRMATION_STALE",
          policy
        }),
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (input.action === "update.hold" && policy && !policy.canHoldUpdate) {
      await recordRejectedMutation();
      return NextResponse.json(
        redactSecrets({
          error: "OpenClaw does not report an active automatic update campaign that can be held.",
          code: "UPDATE_HOLD_NOT_AVAILABLE",
          policy
        }),
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (input.action !== "gateway.suspend.status") {
      if (!confirmationMatchesCurrent) {
        await recordRejectedMutation();
        return NextResponse.json(
          { error: "The OpenClaw Gateway identity, update channel, or available target changed. Refresh before retrying.", code: "UPDATE_CONFIRMATION_STALE" },
          { status: 409 }
        );
      }
    }

    if (
      input.action === "update.run" &&
      adapter.getNativeConnectionGeneration?.() !== current.identity.connectionGeneration
    ) {
      await recordRejectedMutation();
      return NextResponse.json(
        { error: "The Gateway reconnected after confirmation. Refresh update status and confirm the current target again.", code: "UPDATE_CONFIRMATION_STALE" },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    const review = policy?.ownerReview;
    const reviewedVersion = review?.version;
    const reviewedFingerprint = review?.fingerprint;
    const sourceVersion = policy?.currentVersion;
    const runtime = input.action === "update.run" ? await getOpenClawLifecycleService().getStatus() : null;
    if (input.action === "update.run" && (!reviewedVersion || !reviewedFingerprint || !sourceVersion || !runtime)) {
      return NextResponse.json({ error: "Review the exact package and verified local Gateway before updating." }, { status: 409 });
    }
    const mutation = await (async () => {
      if (input.action === "update.run") {
        if (!runtime || !reviewedVersion || !reviewedFingerprint || !sourceVersion) {
          throw new Error("Review the exact package and verified local Gateway before updating.");
        }
        const nativeResult = await runOwnerOpenClawUpdate({
          runtime, version: reviewedVersion, fingerprint: reviewedFingerprint, fromVersion: sourceVersion,
          verifyCurrent: async () => {
            const fresh = await getNativeDoctorSnapshot({ adapter });
            const freshPolicy = await policyFor(fresh);
            return freshPolicy.canRunNormalUpdate && confirmationMatches(input.confirmation, confirmFor(fresh, freshPolicy));
          }
        });
        return normalizeNativeUpdateRunOutcome({ result: nativeResult });
      }
      if (input.action === "update.hold") return executeNativeDoctorMutation({ action: input.action });
      if (input.action === "gateway.restart.request") return executeNativeDoctorMutation({
        action: input.action, input: { reason: input.reason, skipDeferral: false }
      });
      if (input.action === "gateway.suspend.prepare") return executeNativeDoctorMutation({
        action: input.action,
        input: { requestId: input.requestId, terminalPolicy: input.terminalPolicy, drain: input.drain }
      });
      return executeNativeDoctorMutation({ action: input.action, input: { suspensionId: input.suspensionId } });
    })();
    const result = input.action === "gateway.restart.request" || input.action === "update.run"
      ? await reconcileNativeDoctorMutation(mutation, { before: reviewedVersion && input.action === "update.run"
          ? { ...current, update: { ...current.update, latestVersion: reviewedVersion, updateAvailable: true } }
          : current, adapter })
      : mutation;

    await recordAgentOsAuditEvent({
      actor: permission.actor,
      operation: `openclaw.${input.action}`,
      targetKind: "gateway",
      targetId: current.identity.connectionId ?? "current-gateway",
      result: auditResultForNativeDoctorMutation(
        result.outcome,
        input.action === "update.run" ? result.verification.status : undefined
      )
    }).catch(() => {});

    return NextResponse.json(redactSecrets({ result }), {
      status: result.outcome === "failed" ? 400 : result.outcome === "unknown" || result.verification.status === "unknown" ? 409 : 200,
      headers: { "Cache-Control": "no-store" }
    });
  } catch (error) {
    await recordAgentOsAuditEvent({
      actor: permission.actor,
      operation: `openclaw.${input.action}`,
      targetKind: "gateway",
      result: "failed"
    }).catch(() => {});
    return NextResponse.json(
      { error: redactErrorMessage(error, "Unable to complete the native OpenClaw operation.") },
      { status: 400 }
    );
  } finally {
    releaseUpdateAdmission?.();
  }
}
