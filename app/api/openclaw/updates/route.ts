import { NextResponse } from "next/server";

import { discoverOfficialOpenClawReleases } from "@/lib/openclaw/upstream/release-discovery";
import { OPENCLAW_SUPPORTED_BASELINE_VERSION } from "@/lib/openclaw/versions";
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
    const includePrerelease = query.get("beta") === "1";
    const result = await discoverOfficialOpenClawReleases({
      currentRecommendedVersion: OPENCLAW_SUPPORTED_BASELINE_VERSION,
      maxReleases: 24,
      includePrerelease
    });
    if (result.status !== "ok") return NextResponse.json({ error: "OpenClaw releases are temporarily unavailable." }, { status: 503 });
    const releases = result.releases.filter((release) => release.source === "both" &&
      (!release.prerelease || (includePrerelease && /-beta(?:\.\d+)?$/.test(release.version))));
    return NextResponse.json({ versions: releases.slice(-8).reverse().map(({ version }) => version) }, {
      headers: { "Cache-Control": "no-store" }
    });
  }
  const stability = await getOpenClawStabilitySnapshot();

  return NextResponse.json(redactSecrets({ stability }), {
    headers: {
      "Cache-Control": "no-store"
    }
  });
}
