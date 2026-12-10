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
  updateConfirmationMatches,
  reconcileNativeDoctorMutation
} from "@/lib/openclaw/application/native-doctor-service";
import { isOwnerRuntimeVersion } from "@/lib/openclaw/upstream/release-discovery";
import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import {
  requireOwnerProductPermission,
  requireAgentOsProductPermission
} from "@/lib/security/agentos-product-authorization";
import { recordAgentOsAuditEvent } from "@/lib/security/agentos-audit";
import { redactErrorMessage, redactSecrets } from "@/lib/security/redaction";
import { guardNormalOpenClawUpdate, resolveNormalOpenClawUpdatePolicy } from "@/lib/openclaw/domains/normal-update-policy";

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
  const canManageUpdates = requireOwnerProductPermission(permission.actor, "updates.manage");
  if (query.has("target")) {
    return NextResponse.json({ error: "OpenClaw updates use the connected Gateway’s current channel. Check for its available release." }, { status: 400 });
  }
  const snapshot = await getNativeDoctorSnapshot({ probe, refreshCheckout: probe, discoverAvailability: false });
  const policy = resolveNormalOpenClawUpdatePolicy(snapshot);
  if (query.get("view") === "update-summary") {
    return NextResponse.json(redactSecrets({
      state: policy.state,
      currentVersion: policy.currentVersion,
      availableVersion: policy.nativeAvailableVersion,
      channel: policy.effectiveChannel,
      canReview: canManageUpdates && policy.canRunNormalUpdate,
      reason: policy.reason
    }), { headers: { "Cache-Control": "no-store" } });
  }

  const confirmation = buildNativeDoctorConfirmation(snapshot);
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

  const isUpdate = input.action === "update.run";
  let releaseUpdateAdmission: (() => void) | null = null;
  try {
    const adapter = getOpenClawAdapter();
    const current = await getNativeDoctorSnapshot({
      adapter,
      discoverAvailability: false,
      ...(isUpdate ? { refreshCheckout: true, commandOptions: { signal: request.signal } } : {})
    });
    const policy = resolveNormalOpenClawUpdatePolicy(current);
    const currentConfirmation = buildNativeDoctorConfirmation(current);
    const confirmationMatchesCurrent = input.action === "gateway.suspend.status" ||
      (isUpdate ? updateConfirmationMatches : confirmationMatches)(input.confirmation, currentConfirmation);
    const recordRejectedMutation = () => recordAgentOsAuditEvent({
      actor: permission.actor,
      operation: `openclaw.${input.action}`,
      targetKind: "gateway",
      targetId: current.identity.connectionId ?? "current-gateway",
      result: "failed"
    }).catch(() => {});

    if (input.action === "update.run") {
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
      if (!consumeNativeUpdateConfirmation(input.confirmation, permission.actor.actorId, currentConfirmation)) {
        await recordRejectedMutation();
        return NextResponse.json(
          { error: "This OpenClaw update confirmation is expired, already used, or belongs to another account. Refresh status and confirm again.", code: "UPDATE_CONFIRMATION_STALE" },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        );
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

    const mutation = await (async () => {
      if (input.action === "update.run") {
        return executeNativeDoctorMutation({ action: "update.run", input: { note: input.note } }, {
          adapter, commandOptions: { expectedConnectionGeneration: input.confirmation.connectionGeneration ?? undefined }
        });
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
    const result = input.action === "gateway.restart.request"
      ? await reconcileNativeDoctorMutation(mutation, { before: current, adapter })
      : mutation;

    await recordAgentOsAuditEvent({
      actor: permission.actor,
      operation: `openclaw.${input.action}`,
      targetKind: "gateway",
      targetId: current.identity.connectionId ?? "current-gateway",
      result: auditResultForNativeDoctorMutation(
        result.outcome,
        isUpdate ? "unknown" : undefined
      )
    }).catch(() => {});

    return NextResponse.json(redactSecrets({ result }), {
      status: result.outcome === "failed" ? 400 : !isUpdate && (result.outcome === "unknown" || result.verification.status === "unknown") ? 409 : 200,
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
