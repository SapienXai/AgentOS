import "server-only";

import { spawn } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import type { GatewayStatusPayload } from "@/lib/openclaw/client/gateway-client";
import { resolveGatewayUrl } from "@/lib/openclaw/client/native-ws-gateway-policy";
import { isLoopbackHost } from "@/lib/security/local-operator";

export async function probeLocalGatewayStatus(explicitPort?: number): Promise<GatewayStatusPayload | null> {
  const endpoint = URL.parse(explicitPort === undefined ? resolveGatewayUrl() : `ws://127.0.0.1:${explicitPort}`);
  if (!endpoint || endpoint.protocol !== "ws:" || !isLoopbackHost(endpoint.host) ||
      endpoint.username || endpoint.password || endpoint.pathname !== "/" || endpoint.search || endpoint.hash) return null;
  const port = Number(endpoint.port || 80);
  const hostname = endpoint.hostname.replace(/^\[|\]$/g, "");
  const ready = await probeGatewayReadyEndpoint(new URL("/readyz", `http://${endpoint.host}`), 750);

  if (ready !== null) {
    return {
      service: {
        label: "Local readiness probe",
        loaded: true
      },
      gateway: {
        bindMode: "loopback",
        port,
        probeUrl: endpoint.origin
      },
      rpc: {
        ok: ready,
        capability: ready ? "readyz" : "starting"
      }
    };
  }

  const reachable = await probeTcpPort(hostname, port, 400);

  if (!reachable) {
    return null;
  }

  return {
    service: {
      label: "Local port probe",
      loaded: true
    },
    gateway: {
      bindMode: "loopback",
      port,
      probeUrl: endpoint.origin
    }
  };
}

export async function probeLocalGatewayRegistration(options: {
  platform?: NodeJS.Platform;
  env?: Partial<NodeJS.ProcessEnv>;
  homeDir?: string;
} = {}): Promise<boolean | null> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  if (platform === "darwin") {
    const profile = env.OPENCLAW_PROFILE?.trim();
    const label = env.OPENCLAW_LAUNCHD_LABEL?.trim()
      || (!profile || profile.toLowerCase() === "default" ? "ai.openclaw.gateway" : `ai.openclaw.${profile}`);
    const plistPath = path.join(options.homeDir ?? os.homedir(), "Library", "LaunchAgents", `${label}.plist`);

    try {
      await access(plistPath);
      return true;
    } catch {
      return false;
    }
  }

  if (platform !== "win32") {
    return null;
  }

  const executable = env.SystemRoot
    ? path.join(env.SystemRoot, "System32", "schtasks.exe")
    : "schtasks.exe";
  const taskName = env.OPENCLAW_WINDOWS_TASK_NAME?.trim() || "OpenClaw Gateway";

  return await new Promise<boolean>((resolve) => {
    let child;
    try {
      child = spawn(executable, ["/Query", "/TN", taskName], {
        stdio: "ignore",
        windowsHide: true
      });
    } catch {
      resolve(false);
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, 1_000);
    const finish = (registered: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(registered);
    };

    child.once("error", () => finish(false));
    child.once("exit", (code) => finish(code === 0));
  });
}

export async function probeLocalGatewayConfiguration(options: {
  homeDir?: string;
  env?: Partial<NodeJS.ProcessEnv>;
} = {}) {
  const state = await readLocalGatewayConfiguration(options);
  return state.modeLocal && state.authTokenMode && state.hasToken;
}

function readLocalGatewayConfigText(options: Parameters<typeof resolveLocalGatewayConfigPath>[0]) {
  return readFile(resolveLocalGatewayConfigPath(options), "utf8");
}

export async function readLocalGatewayConfiguration(options: {
  homeDir?: string;
  env?: Partial<NodeJS.ProcessEnv>;
} = {}) {
  try {
    const config = JSON.parse(await readLocalGatewayConfigText(options)) as {
      gateway?: { mode?: unknown; auth?: { mode?: unknown; token?: unknown } };
    };
    return {
      modeLocal: config.gateway?.mode === "local",
      authTokenMode: config.gateway?.auth?.mode === "token",
      hasToken: typeof config.gateway?.auth?.token === "string" && config.gateway.auth.token.trim().length > 0
    };
  } catch {
    return { modeLocal: false, authTokenMode: false, hasToken: false };
  }
}

/** Only supply defaults for absent, directly authored fields during offline installation. */
export async function readMissingBootstrapDefaults() {
  let config: {
    browser?: { enabled?: unknown; defaultProfile?: unknown };
    tools?: { web?: { fetch?: { enabled?: unknown }; search?: { enabled?: unknown } } };
  } = {};
  try {
    const text = await readLocalGatewayConfigText({});
    // Leave includes and JSON5 entirely to the OpenClaw CLI.
    if (text.includes("$include")) return [];
    config = JSON.parse(text);
    if (!config || typeof config !== "object" || Array.isArray(config)) return [];
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) return [];
  }
  return [
    ...(config.browser?.enabled === undefined ? [{ path: "browser.enabled", value: true }] : []),
    ...(config.browser?.defaultProfile === undefined ? [{ path: "browser.defaultProfile", value: "openclaw" }] : []),
    ...(config.tools?.web?.fetch?.enabled === undefined ? [{ path: "tools.web.fetch.enabled", value: false }] : []),
    ...(config.tools?.web?.search?.enabled === undefined ? [{ path: "tools.web.search.enabled", value: false }] : [])
  ];
}

export function resolveLocalGatewayConfigPath(options: {
  homeDir?: string;
  env?: Partial<NodeJS.ProcessEnv>;
} = {}) {
  const env = options.env ?? process.env;
  const stateDirOverride = env.OPENCLAW_STATE_DIR?.trim();
  const stateDir = stateDirOverride
    ? stateDirOverride.startsWith("~")
      ? path.join(options.homeDir ?? os.homedir(), stateDirOverride.slice(1))
      : stateDirOverride
    : path.join(options.homeDir ?? os.homedir(), ".openclaw");
  return env.OPENCLAW_CONFIG_PATH?.trim() || path.join(stateDir, "openclaw.json");
}

async function probeGatewayReadyEndpoint(url: URL, timeoutMs: number): Promise<boolean | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal
    });

    if (response.ok) {
      const payload = await response.json().catch(() => null) as { ready?: boolean } | null;
      return payload?.ready !== false;
    }

    return response.status === 503 ? false : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function probeTcpPort(host: string, port: number, timeoutMs: number) {
  return await new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;

    const finish = (ok: boolean) => {
      if (settled) {
        return;
      }

      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
}
