import { NextResponse } from "next/server";
import { z } from "zod";

import { continueChannelSetupWizard, startChannelSetupWizard } from "@/lib/openclaw/application/channel-setup-wizard-service";
import { NativeGatewayError, OpenClawGatewayClientError } from "@/lib/openclaw/client/native-ws-gateway-errors";
import { requireAgentOsOpenClawPreflight } from "@/lib/security/agentos-openclaw-request";
import { requireSameOriginMutation } from "@/lib/security/instance-protection-route";
import { redactErrorMessage } from "@/lib/security/redaction";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const sessionId = z.string().uuid();
const inputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), provider: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/) }),
  z.object({ action: z.literal("next"), sessionId, answer: z.object({
    stepId: z.string().min(1).max(128),
    value: z.unknown().optional()
  }).optional() }),
  z.object({ action: z.literal("cancel"), sessionId })
]);

export async function POST(request: Request) {
  try {
    const body = await request.text();
    if (Buffer.byteLength(body) > 262_144) {
      return NextResponse.json({ error: "The channel setup request is too large." }, { status: 413, headers });
    }
    const input = inputSchema.parse(JSON.parse(body));
    const target = input.action === "start" ? input.provider : input.sessionId;
    const authorization = await requireAgentOsOpenClawPreflight(request, {
      operation: `channel.setup.${input.action}`,
      method: `wizard.${input.action}`,
      targetKind: "openclaw-channel-setup",
      targetId: target,
      securityClass: "privileged-mutation",
      executionPath: "gateway-native",
      productPermission: "gateway.manage"
    });
    if ("response" in authorization) return authorization.response;
    const origin = await requireSameOriginMutation(request);
    if (origin) return origin;
    const actorId = authorization.actor.actorId;
    if (input.action === "start") {
      const started = await startChannelSetupWizard(input.provider, actorId, authorization.commandOptions, request.signal);
      return NextResponse.json(started, { headers });
    }
    const result = await continueChannelSetupWizard(
      input.sessionId, actorId, input.action, authorization.commandOptions, input.action === "next" ? input.answer : undefined
    );
    return NextResponse.json({ result }, { headers });
  } catch (error) {
    const message = error instanceof z.ZodError || error instanceof SyntaxError
      ? "The channel setup request or Gateway response is invalid."
      : redactErrorMessage(error, "OpenClaw could not continue channel setup.");
    const unavailable = (error instanceof OpenClawGatewayClientError || error instanceof NativeGatewayError) &&
      (error.kind === "unsupported" || /unexpected property ['"]?(flow|channel)\b/i.test(message));
    return NextResponse.json({ error: message, ...(unavailable ? { code: "native-setup-unavailable" } : {}) }, {
      status: unavailable ? 501 : 400, headers
    });
  }
}
