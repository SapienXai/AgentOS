import { NextResponse } from "next/server";
import { z } from "zod";

import { setOpenClawDefaultAgent } from "@/lib/openclaw/application/default-agent-service";
import { recordAgentOsAuditEvent } from "@/lib/security/agentos-audit";
import { requireAgentOsOpenClawPreflight } from "@/lib/security/agentos-openclaw-request";
import { requireOwnerProductPermission } from "@/lib/security/agentos-product-authorization";
import { redactErrorMessage } from "@/lib/security/redaction";

const inputSchema = z.object({ agentId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/i) }).strict();

export async function PUT(request: Request) {
  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Select a valid OpenClaw agent." }, { status: 400 });
  const { agentId } = parsed.data;
  const operation = "agent.default.set";
  const authorization = await requireAgentOsOpenClawPreflight(request, {
    operation,
    method: "config.patch",
    targetKind: "agent",
    targetId: agentId,
    securityClass: "privileged-mutation",
    executionPath: "gateway-native",
    productPermission: "gateway.manage"
  });
  if ("response" in authorization) return authorization.response;
  if (!requireOwnerProductPermission(authorization.actor, "gateway.manage")) {
    return NextResponse.json({ error: "Only the instance owner can set the OpenClaw default agent." }, { status: 403 });
  }

  const audit = (result: "succeeded" | "failed" | "unknown") => recordAgentOsAuditEvent({
    actor: authorization.actor, operation, targetKind: "agent", targetId: agentId, result
  }).catch(() => {});
  try {
    const updated = await setOpenClawDefaultAgent(agentId, authorization.commandOptions);
    await audit(updated.confirmed ? "succeeded" : "unknown");
    if (!updated.confirmed) {
      return NextResponse.json({ error: "OpenClaw saved the setting but has yet to report the new default. Refresh to check it." }, { status: 409 });
    }
    return NextResponse.json({ defaultAgentId: updated.defaultAgentId });
  } catch (error) {
    await audit("failed");
    return NextResponse.json({ error: redactErrorMessage(error, "OpenClaw could not change the default agent.") }, { status: 409 });
  }
}
