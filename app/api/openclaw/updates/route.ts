import { NextResponse } from "next/server";

import { listOwnerNpmReleases } from "@/lib/openclaw/upstream/owner-npm-release";
import { getOpenClawStabilitySnapshot } from "@/lib/openclaw/stability";
import { redactSecrets } from "@/lib/security/redaction";
import { requireAgentOsProductPermission } from "@/lib/security/agentos-product-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // This route is advisory release intelligence only. Native OpenClaw
  // update.status remains the authority for installed/update/channel truth.
  const permission = await requireAgentOsProductPermission(request, "runtime.use");
  if ("response" in permission) return permission.response;
  const query = new URL(request.url).searchParams;
  if (query.get("official") === "1") {
    const versions = await listOwnerNpmReleases(query.get("beta") === "1").catch(() => null);
    if (!versions) return NextResponse.json({ error: "OpenClaw releases are temporarily unavailable." }, { status: 503 });
    return NextResponse.json({ versions }, { headers: { "Cache-Control": "no-store" } });
  }
  const stability = await getOpenClawStabilitySnapshot();

  return NextResponse.json(redactSecrets({ stability }), {
    headers: {
      "Cache-Control": "no-store"
    }
  });
}
