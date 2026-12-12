import { NextResponse } from "next/server";
import { z } from "zod";

import { createOperation, getOperationsSnapshot, operateOperation, updateOperationSchedule } from "@/lib/agentos/application/operations-service";
import { redactErrorMessage, redactSecrets } from "@/lib/security/redaction";
import { requireAgentOsOpenClawPreflight } from "@/lib/security/agentos-openclaw-request";
import { requireAgentOsProductPermission } from "@/lib/security/agentos-product-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const trigger = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("at"), at: z.string().datetime(), timezone: z.string().optional().nullable() }),
  z.object({ kind: z.literal("cron"), expression: z.string().min(1), timezone: z.string().optional().nullable() }),
  z.object({ kind: z.literal("every"), everyMs: z.number().int().min(10_000) })
]);
const createSchema = z.object({
  action: z.literal("create"), name: z.string().min(1).max(160), description: z.string().max(2_000).optional().nullable(), automationId: z.string().min(1).max(200).optional().nullable(), idempotencyKey: z.string().min(1).max(200).optional().nullable(), agentId: z.string().min(1), workspaceId: z.string().min(1), prompt: z.string().min(1).max(20_000), model: z.string().max(200).optional().nullable(), thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh"]).optional().nullable(), trigger,
  enabled: z.boolean().optional(),
  context: z.object({ sessionTarget: z.union([z.literal("isolated"), z.literal("main"), z.string().regex(/^session:[^\s]+$/)]).optional(), lightContext: z.boolean().optional() }).optional(),
  safety: z.object({ accountTargetId: z.string().optional().nullable(), requiresApproval: z.boolean().optional(), fileLease: z.string().max(500).optional().nullable(), concurrency: z.enum(["allow", "forbid", "replace"]).optional() }).optional()
});
const actionSchema = z.object({ action: z.enum(["run", "pause", "resume", "cancel", "retry", "disable", "delete"]), jobId: z.string().min(1) });
const updateSchema = z.object({
  action: z.literal("update"), jobId: z.string().min(1), trigger: trigger.optional(),
  expectedConfigRevision: z.string().min(1).max(256).optional(),
  name: z.string().trim().min(1).max(160).optional(), description: z.string().max(2_000).optional(),
  prompt: z.string().max(20_000).refine((value) => Boolean(value.trim())).optional(),
  model: z.string().max(200).nullable().optional(),
  thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh"]).nullable().optional()
}).strict().refine(({ trigger, name, description, prompt, model, thinking }) =>
  [trigger, name, description, prompt, model, thinking].some((value) => value !== undefined), "No changes to save.");

export async function GET(request: Request) {
  const permission = await requireAgentOsProductPermission(request, "runtime.inspect");
  if ("response" in permission) return permission.response;
  try {
    const query = new URL(request.url).searchParams;
    const groupId = z.string().max(256).optional().parse(query.get("group") ?? undefined);
    if (query.get("summary") === "1") {
      const { jobs, scheduler } = await getOperationsSnapshot({ summary: true });
      const updates = jobs.filter(job => job.lastRunAt || job.status === "running" || job.status === "failed").map(job => ({
        id: job.id, name: job.name, agentId: job.agentId, workspaceId: job.workspaceId, lastRunAt: job.lastRunAt,
        lastRunStatus: job.lastRunStatus, status: job.status
      }));
      return NextResponse.json(redactSecrets({ scheduler, jobs: updates }), { headers: { "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json(redactSecrets(await getOperationsSnapshot({ groupId })), {
      headers: { "Cache-Control": "private, no-store" }
    });
  }
  catch (error) { return NextResponse.json({ error: redactErrorMessage(error, "Unable to load operations.") }, { status: 500 }); }
}
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const input = body?.action === "create"
      ? createSchema.parse(body)
      : body?.action === "update"
        ? updateSchema.parse(body)
        : actionSchema.parse(body);
    const action = input.action;
    const operation = action === "create"
      ? { method: "cron.add", targetId: null }
      : action === "update"
        ? { method: "cron.update", targetId: input.jobId }
        : { method: action === "delete" ? "cron.remove" : action === "run" || action === "retry" ? "cron.run" : "cron.update", targetId: input.jobId };
    const authorization = await requireAgentOsOpenClawPreflight(request, {
      operation: `operations.${action}`,
      method: operation.method,
      params: operation.targetId ? { id: operation.targetId } : {},
      targetKind: "openclaw-cron",
      targetId: operation.targetId,
    securityClass: "privileged-mutation",
      executionPath: "gateway-native",
      productPermission: "automations.manage"
    });
    if ("response" in authorization) return authorization.response;

    const result = action === "create"
      ? await createOperation(input as Parameters<typeof createOperation>[0], authorization.commandOptions, { actor: authorization.actor })
      : action === "update"
        ? await updateOperationSchedule(input, authorization.commandOptions, { actor: authorization.actor })
        : await operateOperation(
            input.action,
            input.jobId,
            authorization.commandOptions,
            { actor: authorization.actor }
          );
    return NextResponse.json(redactSecrets(result), { status: 202 });
  } catch (error) { return NextResponse.json({ error: redactErrorMessage(error, "Operations action failed.") }, { status: 400 }); }
}
