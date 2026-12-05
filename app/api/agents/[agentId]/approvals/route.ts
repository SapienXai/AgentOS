import { NextResponse } from "next/server";
import { z } from "zod";

import { listWorkspaceManagerChatApprovals } from "@/lib/openclaw/application/human-control-inbox-service";
import { getMissionControlSnapshot } from "@/lib/openclaw/application/mission-control-service";
import { buildDirectAgentChatSessionKey } from "@/lib/openclaw/domains/agent-chat-sessions";
import { isWorkspaceManager } from "@/lib/openclaw/domains/workspace-manager";
import { requireAgentOsProductPermission, requireOwnerProductPermission } from "@/lib/security/agentos-product-authorization";
import { redactSecrets } from "@/lib/security/redaction";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, context: { params: Promise<{ agentId: string }> }) {
  const permission = await requireAgentOsProductPermission(request, "security.manage");
  if ("response" in permission) return permission.response;
  if (!requireOwnerProductPermission(permission.actor, "security.manage")) {
    return NextResponse.json({ error: "An instance owner must review this change." }, { status: 403, headers });
  }
  const { agentId } = await context.params;
  const conversation = z.string().uuid().transform((value) => value.toLowerCase()).optional()
    .safeParse(new URL(request.url).searchParams.get("conversation") ?? undefined);
  if (!conversation.success) {
    return NextResponse.json({ error: "The conversation id is invalid." }, { status: 400, headers });
  }
  try {
    const snapshot = await getMissionControlSnapshot();
    const manager = snapshot.agents.find((agent) => agent.id === agentId && isWorkspaceManager(agent));
    if (!manager) return NextResponse.json({ items: [] }, { headers });
    const sessionKey = buildDirectAgentChatSessionKey(
      { id: manager.id, workspaceId: manager.workspacePath }, permission.actor.actorId, conversation.data
    );
    const items = await listWorkspaceManagerChatApprovals(manager, sessionKey, permission.actor.actorId);
    return NextResponse.json(redactSecrets({ items }), { headers });
  } catch {
    return NextResponse.json({ error: "OpenClaw approvals are unavailable." }, { status: 503, headers });
  }
}
