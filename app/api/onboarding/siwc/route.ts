import { readLocalCredentialOwner, restartAfterSignIn } from "@/lib/openclaw/application/credential-recovery-service";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  applySiwcModel, cancelSiwcFlow, getSiwcAuthorizationUrl, readSiwcFlow, readSiwcModelCatalog,
  retrySavedSiwcFlow, selectSiwcAccount, startSiwcFlow
} from "@/lib/openclaw/application/siwc-onboarding-service";
import { SIWC_THINKING_LEVELS, type SiwcFailure } from "@/lib/openclaw/siwc-onboarding";
import { requireSameOriginMutation } from "@/lib/security/instance-protection-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff"
};
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), fresh: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("verify-saved") }).strict(),
  z.object({ action: z.literal("cancel") }).strict(),
  z.object({ action: z.literal("select"), index: z.number().int().nonnegative() }).strict(),
  z.object({
    action: z.literal("choose-model"), model: z.string().regex(/^openai\/[\w.-]{1,120}$/),
    thinking: z.enum(SIWC_THINKING_LEVELS).optional()
  }).strict()
]);

async function getOwner(request: Request) {
  const owner = await readLocalCredentialOwner(request);
  if (owner.reason) return { response: failure(owner.reason, owner.reason === "owner" ? 403 : 409) };
  return { key: owner.key, actor: owner.actor };
}

export async function GET(request: Request) {
  const owner = await getOwner(request);
  if (owner.response) return owner.response;
  const query = new URL(request.url).searchParams;
  const authorize = query.get("authorize");
  if (authorize) {
    const desktop = query.get("desktop") === "1";
    const target = getSiwcAuthorizationUrl(owner.key, authorize, !desktop);
    if (!target) return failure("timeout", 410);
    if (desktop) return NextResponse.json({ url: target }, { headers });
    return NextResponse.redirect(target, { status: 303, headers });
  }
  if (query.get("models") === "1") {
    return NextResponse.json({ catalog: await readSiwcModelCatalog(owner.key) }, { headers });
  }
  return NextResponse.json({ state: readSiwcFlow(owner.key) }, { headers });
}

export async function POST(request: Request) {
  const blocked = await requireSameOriginMutation(request);
  if (blocked) return blocked;
  const owner = await getOwner(request);
  if (owner.response) return owner.response;
  const input = actionSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return failure("unsupported", 400);
  const ownerActive = async () => {
    const currentOwner = await getOwner(request);
    return currentOwner.key === owner.key;
  };
  if (input.data.action === "choose-model") {
    const result = await applySiwcModel(owner.key, input.data.model, input.data.thinking, ownerActive);
    return NextResponse.json({ result }, { status: result.ok ? 200 : 409, headers });
  }
  if (input.data.action === "start" || input.data.action === "verify-saved") {
    const restart = (signal: AbortSignal) => restartAfterSignIn(request, owner.key, signal);
    const state = input.data.action === "start"
      ? startSiwcFlow(owner.key, ownerActive, restart, input.data.fresh)
      : retrySavedSiwcFlow(owner.key, ownerActive, restart);
    return NextResponse.json({ state }, { headers });
  }
  if (input.data.action === "cancel") {
    await cancelSiwcFlow(owner.key);
  } else if (!selectSiwcAccount(owner.key, input.data.index)) {
    return failure("verification", 409);
  }
  return NextResponse.json({ state: readSiwcFlow(owner.key) }, { headers });
}

function failure(reason: SiwcFailure, status: number) {
  return NextResponse.json({ state: { phase: "failed", reason } }, { headers, status });
}
