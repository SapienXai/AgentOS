import { NextResponse } from "next/server";
import { z } from "zod";

import {
  listOpenClawBrowserProfiles,
  openLoginUrlInOpenClawBrowserProfile,
  runOpenClawChromeSetup,
  startOpenClawBrowserProfile
} from "@/lib/openclaw/application/browser-profile-service";
import { resolveAgentOsDeploymentCapabilities } from "@/lib/agentos/deployment-capabilities";
import { readChromeConnectionStatus } from "@/lib/openclaw/browser-profile-types";
import { resolveGatewayUrl } from "@/lib/openclaw/client/native-ws-gateway-policy";
import { browserAccountResponseHeaders, requireBrowserAccountActor } from "@/lib/security/browser-account-route";
import { redactErrorMessage, redactSecrets } from "@/lib/security/redaction";
import { isLocalAccessRequest } from "@/lib/security/instance-protection-route";
import { requireAgentOsProductPermission } from "@/lib/security/agentos-product-authorization";
import { isLoopbackHost } from "@/lib/security/local-operator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const browserProfileMutationSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare-chrome-extension") }).strict(),
  z.object({
    action: z.literal("start-profile"),
    profileName: z.string().min(1)
  }),
  z.object({
    action: z.literal("open-login"),
    profileName: z.string().min(1),
    loginUrl: z.string().min(1),
    label: z.string().optional()
  })
]);

function supportsLocalChromeSetup() {
  return resolveAgentOsDeploymentCapabilities().interactiveBrowserLogin === "supported" &&
    isLoopbackHost(new URL(resolveGatewayUrl()).host);
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const inspectExtension = params.get("view") === "chrome-extension";
  const chromeStatus = params.get("view") === "chrome-status";
  const authorization = await requireBrowserAccountActor(request, inspectExtension || chromeStatus ? "gateway.manage" : "runtime.use");
  if ("response" in authorization) return authorization.response;

  try {
    if (chromeStatus) {
      const { profiles } = await listOpenClawBrowserProfiles();
      return NextResponse.json(readChromeConnectionStatus(profiles), { headers: browserAccountResponseHeaders() });
    }
    if (inspectExtension) {
      const canUseHost = supportsLocalChromeSetup();
      const [browser, extension] = await Promise.all([
        listOpenClawBrowserProfiles(),
        canUseHost
          ? runOpenClawChromeSetup(params.get("verify") === "1" ? "verify" : "inspect").catch(() => null)
          : null
      ]);
      const profiles = browser.profiles.map(({ name, driver, driverLabel, running, tabCount, isRemote, missingFromConfig }) =>
        ({ name, driver, driverLabel, running, tabCount, isRemote, missingFromConfig }));
      return NextResponse.json(redactSecrets({ profiles, extension, canPrepareOnHost: canUseHost && isLocalAccessRequest(request) }), {
        headers: browserAccountResponseHeaders()
      });
    }
    return NextResponse.json(redactSecrets(await listOpenClawBrowserProfiles()), {
      headers: browserAccountResponseHeaders()
    });
  } catch (error) {
    return NextResponse.json(
      redactSecrets({
        ok: false,
        generatedAt: new Date().toISOString(),
        source: "openclaw.browser.request",
        profiles: [],
        error: redactErrorMessage(error, "Unable to read OpenClaw browser profiles.")
      }),
      { status: 503, headers: browserAccountResponseHeaders() }
    );
  }
}

export async function POST(request: Request) {
  const authorization = await requireBrowserAccountActor(request);
  if ("response" in authorization) return authorization.response;

  try {
    const input = browserProfileMutationSchema.parse(await request.json());

    if (input.action === "prepare-chrome-extension") {
      const workspaceOperator = await requireAgentOsProductPermission(request, "gateway.manage");
      if ("response" in workspaceOperator) return workspaceOperator.response;
      if (!isLocalAccessRequest(request) || !supportsLocalChromeSetup()) {
        return NextResponse.json({ ok: false, error: "Open AgentOS locally on the OpenClaw host to prepare Chrome." }, { status: 403, headers: browserAccountResponseHeaders() });
      }
      return NextResponse.json(redactSecrets({ ok: true, extension: await runOpenClawChromeSetup("install") }), { headers: browserAccountResponseHeaders() });
    }

    if (input.action === "start-profile") {
      return NextResponse.json(redactSecrets(await startOpenClawBrowserProfile({
        profileName: input.profileName
      })), { headers: browserAccountResponseHeaders() });
    }

    if (resolveAgentOsDeploymentCapabilities().interactiveBrowserLogin === "unavailable") {
      return NextResponse.json(
        {
          ok: false,
          generatedAt: new Date().toISOString(),
          source: "openclaw.browser.request",
          error: "Interactive browser login is unavailable in Railway. The managed Chromium browser is headless and cannot collect operator login or two-factor input."
        },
        { status: 409, headers: browserAccountResponseHeaders() }
      );
    }

    return NextResponse.json(redactSecrets(await openLoginUrlInOpenClawBrowserProfile({
      profileName: input.profileName,
      loginUrl: input.loginUrl,
      label: input.label
    })), { headers: browserAccountResponseHeaders() });
  } catch (error) {
    return NextResponse.json(
      redactSecrets({
        ok: false,
        generatedAt: new Date().toISOString(),
        source: "openclaw.browser.request",
        error: redactErrorMessage(error, "Unable to update OpenClaw browser profile.")
      }),
      { status: 400, headers: browserAccountResponseHeaders() }
    );
  }
}
