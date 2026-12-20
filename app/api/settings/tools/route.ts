import { NextResponse } from "next/server";
import { z } from "zod";

import {
  readOpenClawToolSettings,
  updateOpenClawToolSettings
} from "@/lib/openclaw/application/tool-settings-service";
import { redactErrorMessage } from "@/lib/security/redaction";
import { requireAgentOsOpenClawPreflight } from "@/lib/security/agentos-openclaw-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const toolSettingsSchema = z.object({
  browserEnabled: z.boolean(),
  webFetchEnabled: z.boolean(),
  webSearchEnabled: z.boolean()
}).partial().strict().refine(input => Object.keys(input).length > 0);

export async function GET(request: Request) {
  const access = await requireAgentOsOpenClawPreflight(request, {
    operation: "tools.settings.read",
    method: "config.get",
    targetKind: "tool-settings",
    securityClass: "read",
    requireNativeIdentity: true,
    productPermission: "gateway.manage"
  });
  if ("response" in access) return access.response;
  try {
    return NextResponse.json({
      toolSettings: await readOpenClawToolSettings({ signal: request.signal })
    });
  } catch (error) {
    return NextResponse.json(
      { error: redactErrorMessage(error, "Unable to inspect OpenClaw tool settings.") },
      { status: 503 }
    );
  }
}

export async function PATCH(request: Request) {
  const access = await requireAgentOsOpenClawPreflight(request, {
    operation: "tools.settings.update",
    method: "config.patch",
    targetKind: "tool-settings",
    securityClass: "privileged-mutation",
    executionPath: "gateway-native",
    productPermission: "gateway.manage"
  });
  if ("response" in access) return access.response;
  const input = toolSettingsSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "Invalid tool settings." }, { status: 400 });
  try {
    return NextResponse.json({
      toolSettings: await updateOpenClawToolSettings(input.data, { ...access.commandOptions, signal: request.signal })
    });
  } catch (error) {
    return NextResponse.json(
      { error: redactErrorMessage(error, "Unable to update OpenClaw tool settings.") },
      { status: 503 }
    );
  }
}
