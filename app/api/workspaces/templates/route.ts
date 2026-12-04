import { NextResponse } from "next/server";
import { z } from "zod";

import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import {
  EmployeeTemplateError,
  employeeTemplateRequest,
  employeeTemplateService,
  MAX_EMPLOYEE_TEMPLATE_REQUEST_BYTES
} from "@/lib/openclaw/application/employee-template-service";
import { requireAgentOsActorContext } from "@/lib/security/agentos-actor";
import { recordAgentOsAuditEvent } from "@/lib/security/agentos-audit";
import { requireAgentOsOpenClawPreflight } from "@/lib/security/agentos-openclaw-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };
const packageName = z.string().max(180).regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/);
const catalogEntry = z.object({
  packageName,
  displayName: z.string(),
  summary: z.string().optional(),
  latestVersion: z.string().optional(),
  official: z.boolean()
});
const nativeDetail = catalogEntry.extend({
  version: z.string(),
  workspaceFiles: z.number(),
  skills: z.number(),
  plugins: z.number(),
  mcpServers: z.number(),
  scheduledJobs: z.number(),
  contents: z.object({ instructions: z.array(z.object({ name: z.string(), source: z.string() })) }).optional(),
  security: z.object({ verdict: z.string().optional() }).optional()
});
const input = z.object({
  q: z.string().trim().max(200).optional(),
  packageName: packageName.optional(),
  version: z.string().trim().min(1).max(160).optional()
});

export async function GET(request: Request) {
  const query = input.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return NextResponse.json({ error: "Invalid ClawHub catalog query." }, { status: 400, headers });
  const { q, packageName: id, version } = query.data;
  const method = id ? "templates.catalog.detail" : "templates.catalog.search";
  const params = id ? { packageName: id, version } : { query: q || undefined, limit: 20 };
  const access = await requireAgentOsOpenClawPreflight(request, {
    operation: "workspace.templates.read",
    method,
    params,
    targetKind: "clawhub-template",
    targetId: id,
    securityClass: "read",
    requireNativeIdentity: true,
    productPermission: "workspace.manage"
  });
  if ("response" in access) return access.response;
  try {
    const result = await getOpenClawAdapter().call(method, params, {
      allowCliFallback: false, signal: request.signal, timeoutMs: 12_000
    });
    const projected = id
      ? z.object({ detail: nativeDetail }).parse(result)
      : z.object({ entries: z.array(catalogEntry) }).parse(result);
    return NextResponse.json(projected, { headers });
  } catch {
    return NextResponse.json({
      error: "OpenClaw could not read the ClawHub template catalog. Check template availability in OpenClaw."
    }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  const actor = await requireAgentOsActorContext(request);
  if ("response" in actor) return actor.response;
  if (!actor.actor.authenticated) {
    return NextResponse.json({ error: "Sign in to AgentOS to hire from a native template." }, { status: 401, headers });
  }

  try {
    const input = employeeTemplateRequest.safeParse(await readTemplateRequest(request));
    if (!input.success) throw new EmployeeTemplateError("Invalid employee template request.");
    const data = input.data;
    const workspaceApply = data.intent === "apply-workspace";
    const method = data.intent === "review" ? "templates.add.plan"
      : workspaceApply ? "agents.create" : data.intent === "apply" ? "templates.add.apply" : "agents.list";
    const operation = `workspace.templates.${data.intent}`;
    const access = await requireAgentOsOpenClawPreflight(request, {
      operation, method, targetKind: "employee-template",
      securityClass: data.intent === "apply" || workspaceApply ? "privileged-mutation" : "read",
      requireNativeIdentity: true,
      productPermission: "workspace.manage"
    });
    if ("response" in access) return access.response;
    const connectionId = access.authorization.identity.connectionId;
    if (!connectionId) {
      throw new EmployeeTemplateError("OpenClaw could not verify the active connection.", 503);
    }
    const scope = { actorId: access.actor.actorId, connectionId };
    if (data.intent === "review") {
      return NextResponse.json(await employeeTemplateService.review(data, scope), { headers });
    }
    if (data.intent === "status") {
      return NextResponse.json(await employeeTemplateService.status(data.reviewId, scope), { headers });
    }

    let workspaceAuthorization;
    if (workspaceApply) {
      const config = await requireAgentOsOpenClawPreflight(request, {
        operation, method: "config.patch", targetKind: "employee-template", securityClass: "privileged-mutation",
        executionPath: "gateway-native", productPermission: "workspace.manage"
      });
      if ("response" in config) return config.response;
      workspaceAuthorization = { create: access.commandOptions, config: config.commandOptions };
      if (employeeTemplateService.workspaceNeedsSchedule(data.reviewId, scope)) {
        const schedule = await requireAgentOsOpenClawPreflight(request, {
          operation, method: "cron.add", targetKind: "employee-template", securityClass: "privileged-mutation",
          executionPath: "gateway-native", productPermission: "automations.manage"
        });
        if ("response" in schedule) return schedule.response;
        workspaceAuthorization = { ...workspaceAuthorization, schedule: schedule.commandOptions };
      }
    }
    const result = await employeeTemplateService.apply(
      data.reviewId, scope, data.dependencyConsent, access.commandOptions,
      data.intent === "apply" ? data.verifyRoutines ?? data.activateRoutines : false, workspaceAuthorization
    );
    await recordAgentOsAuditEvent({
      actor: access.actor, operation, targetKind: "agent", targetId: result.agentId,
      result: result.state === "complete" ? "succeeded" : result.state === "installing" ? "started"
        : result.state === "partial" ? "partial" : result.state === "uncertain" ? "unknown" : "failed"
    }).catch(() => {});
    return NextResponse.json(result, { headers, status: result.state === "installing" ? 202 : 200 });
  } catch (error) {
    if (error instanceof EmployeeTemplateError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers });
    }
    return NextResponse.json({
      error: "OpenClaw could not review this template. Check that Templates is enabled and this Gateway supports the selected source."
    }, { status: 503, headers });
  }
}

async function readTemplateRequest(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > MAX_EMPLOYEE_TEMPLATE_REQUEST_BYTES) {
        await reader.cancel();
        throw new EmployeeTemplateError("The template request is too large.", 413);
      }
      chunks.push(chunk.value);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    } catch {
      return null;
    }
  } finally {
    reader.releaseLock();
  }
}
