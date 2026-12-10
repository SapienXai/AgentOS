import { openClawRuntimePromotionBlocker } from "@/lib/openclaw/upstream/runtime-eligibility";
import { NextResponse } from "next/server";
import path from "node:path";
import { z } from "zod";

import { clearMissionControlCaches, getMissionControlSnapshot } from "@/lib/agentos/control-plane";
import {
  createDefaultOpenClawBinarySelection,
  readOpenClawBinarySelection,
  resolveGlobalOpenClawBinaryPath,
  writeOpenClawBinarySelection
} from "@/lib/openclaw/binary-selection";
import { getOpenClawLocalPrefixBinPath } from "@/lib/openclaw/install";
import { resetOpenClawBinCache } from "@/lib/openclaw/cli";
import { redactErrorMessage, redactSecrets } from "@/lib/security/redaction";
import { requireAgentOsProductPermission } from "@/lib/security/agentos-product-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const openClawBinarySelectionSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("auto")
  }),
  z.object({
    mode: z.literal("local-prefix")
  }),
  z.object({
    mode: z.literal("global-path")
  }),
  z.object({
    mode: z.literal("custom"),
    path: z.string().trim().min(1).max(2048)
  })
]);

export async function GET() {
  const selection = await readOpenClawBinarySelection();

  return NextResponse.json({
    selection
  });
}

export async function PATCH(request: Request) {
  const permission = await requireAgentOsProductPermission(request, "gateway.manage");
  if ("response" in permission) return permission.response;
  try {
    const input = openClawBinarySelectionSchema.parse(await request.json());
    const nextSelection = await resolveSelection(input);

    const currentSelection = await readOpenClawBinarySelection();
    if (currentSelection.mode !== nextSelection.mode || currentSelection.path !== nextSelection.path) {
      // A local executable path does not identify a certified package or deployment artifact.
      const error = openClawRuntimePromotionBlocker({ version: "" });
      if (error) return NextResponse.json({ error }, { status: 409 });
      await writeOpenClawBinarySelection(nextSelection);
    }
    resetOpenClawBinCache();
    clearMissionControlCaches();

    const snapshot = await getMissionControlSnapshot({ force: true });

    return NextResponse.json({
      snapshot: redactSecrets(snapshot),
      selection: nextSelection
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: redactErrorMessage(error, "Unable to update the OpenClaw binary selection.")
      },
      { status: 400 }
    );
  }
}

async function resolveSelection(
  input: z.infer<typeof openClawBinarySelectionSchema>
) {
  if (input.mode === "auto") {
    return createDefaultOpenClawBinarySelection();
  }

  if (input.mode === "local-prefix") {
    const binPath = getOpenClawLocalPrefixBinPath();

    return {
      mode: "local-prefix" as const,
      path: binPath,
      resolvedPath: binPath,
      label: "Local prefix",
      detail: binPath
    };
  }

  if (input.mode === "global-path") {
    const binPath = await resolveGlobalOpenClawBinaryPath();

    return {
      mode: "global-path" as const,
      path: binPath,
      resolvedPath: binPath,
      label: "Global PATH",
      detail: binPath
    };
  }

  const binPath = normalizeCustomPath(input.path);

  return {
    mode: "custom" as const,
    path: binPath,
    resolvedPath: binPath,
    label: "Custom path",
    detail: binPath
  };
}

function normalizeCustomPath(value: string) {
  const trimmed = value.trim();

  if (!path.isAbsolute(trimmed)) {
    throw new Error("Custom OpenClaw binary path must be absolute.");
  }

  return trimmed;
}
