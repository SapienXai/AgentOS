import "server-only";

import { randomBytes } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  AGENTOS_GATEWAY_AUTH_STATE_FILE,
  AGENTOS_RUNTIME_DIR_ENV,
  isAgentOsPackageRuntime,
  readAgentOsGatewayAuthCredential,
  resolveAgentOsGatewayAuthStatePath,
  saveAgentOsGatewayAuthCredential
} from "@/lib/agentos/runtime-auth";
import { getOpenClawAdapter, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import {
  clearMissionControlRuntimeHistoryCache,
  getMissionControlSnapshot,
  invalidateMissionControlSnapshotCache
} from "@/lib/openclaw/application/mission-control-service";
import {
  normalizeGatewayRemoteUrl,
  normalizeWorkspaceRoot,
  readMissionControlSettings,
  writeMissionControlSettings
} from "@/lib/openclaw/domains/control-plane-settings";
import {
  isCliGatewayClientForcedByEnv
} from "@/lib/openclaw/client/native-ws-gateway-policy";
import { readOpenClawChangedPaths } from "@/lib/openclaw/client/native-ws-gateway-config";
import {
  createOpenClawGatewayClient,
  resetOpenClawGatewayClient
} from "@/lib/openclaw/client/gateway-client-factory";
import { getOpenClawLifecycleService } from "@/lib/openclaw/lifecycle/service";
import { isOpenClawInvalidConfigError } from "@/lib/openclaw/command-failure";
import { DEFAULT_OPERATOR_SCOPES } from "@/lib/openclaw/client/native-ws-gateway-types";
import { openClawScopesAllow, type OpenClawOperatorIdentity } from "@/lib/openclaw/identity/types";
import type { OpenClawDeviceApprovePayload } from "@/lib/openclaw/client/gateway-client";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";
import type {
  GatewayAuthSecretState,
  GatewayNativeAuthCredentialKind,
  GatewayNativeDeviceAccessRepairResult,
  GatewayNativeAuthIssueKind,
  GatewayNativeAuthStatus
} from "@/lib/openclaw/gateway-auth";
import { OPENCLAW_DEFAULT_GATEWAY_BIND_MODE } from "@/lib/openclaw/gateway-defaults";
import { redactErrorMessage } from "@/lib/security/redaction";
import {
  OPENCLAW_SESSION_SECURITY_CONFIG_PATHS,
  normalizeAgentToAgentAllow,
  readAgentOsSessionSecurityPosture,
  type AgentOsSessionSecurityPosture,
  type OpenClawSessionToolsVisibility
} from "@/lib/openclaw/domains/session-security-policy";

const GATEWAY_REMOTE_URL_CONFIG_KEY = "gateway.remote.url";
const GATEWAY_BIND_CONFIG_KEY = "gateway.bind";
const REDACTED_OPENCLAW_SECRET = "__OPENCLAW_REDACTED__";
const GATEWAY_NATIVE_AUTH_CHECK_TIMEOUT_MS = 2_500;
const GATEWAY_AUTH_CONFIG_MUTATION_TIMEOUT_MS = 30_000;
const GATEWAY_AUTH_ENV_FILE_NAME = ".env.local";
const GATEWAY_AUTH_TOKEN_ENV_NAME = "AGENTOS_OPENCLAW_GATEWAY_TOKEN";
const GATEWAY_AUTH_PASSWORD_ENV_NAME = "AGENTOS_OPENCLAW_GATEWAY_PASSWORD";
const GATEWAY_AUTH_MODE_CONFIG_KEY = "gateway.auth.mode";
const GATEWAY_AUTH_TOKEN_CONFIG_KEY = "gateway.auth.token";
const GATEWAY_AUTH_RESTART_SETTLE_MS = 1_250;
const GATEWAY_AUTH_RESTART_VERIFY_DELAYS_MS = [0, 500, 1_000, 1_500, 2_500, 3_500];
const GATEWAY_DEVICE_ACCESS_REPAIR_TIMEOUT_MS = 10_000;
const SESSION_TOOLS_VISIBILITY_CONFIG_KEY = OPENCLAW_SESSION_SECURITY_CONFIG_PATHS.sessionsVisibility;
const AGENT_TO_AGENT_ENABLED_CONFIG_KEY = OPENCLAW_SESSION_SECURITY_CONFIG_PATHS.agentToAgentEnabled;
const AGENT_TO_AGENT_ALLOW_CONFIG_KEY = OPENCLAW_SESSION_SECURITY_CONFIG_PATHS.agentToAgentAllow;
type GatewayNativeAuthStatusOptions = {
  env?: Record<string, string | undefined>;
  now?: () => Date;
  nativeProbe?: () => Promise<unknown>;
  isNativeDisabled?: () => boolean;
  cwd?: string;
};

export async function getGatewayBindMode(
  adapter: OpenClawAdapter = getOpenClawAdapter()
): Promise<string> {
  const value = await adapter.getConfig<unknown>(GATEWAY_BIND_CONFIG_KEY, {
    timeoutMs: GATEWAY_NATIVE_AUTH_CHECK_TIMEOUT_MS
  });

  return typeof value === "string" && value.trim() ? value.trim() : OPENCLAW_DEFAULT_GATEWAY_BIND_MODE;
}

type GatewayNativeDeviceAccessRepairOptions = {
  nativeProbe?: () => Promise<OpenClawOperatorIdentity>;
  gatewayOptions?: OpenClawCommandOptions;
  localSetup?: {
    list: () => Promise<unknown>;
    approve: (requestId: string) => Promise<unknown>;
  };
};

type GatewayAuthConfigSnapshot = {
  config: Record<string, unknown>;
  resolved: Record<string, unknown>;
};

type GatewayAuthConfigSnapshotResult = {
  snapshot: GatewayAuthConfigSnapshot | null;
  invalidConfig: boolean;
};

export type GatewayConfigCommandResult = {
  stdout?: string;
  metadata?: Record<string, unknown>;
};

export type CrossAgentMessageSettings = {
  enabled: boolean;
  sessionsVisibility: OpenClawSessionToolsVisibility;
  agentToAgentEnabled: boolean;
  allow: string[];
  source: "openclaw-config";
  securityPosture: AgentOsSessionSecurityPosture;
};

type CrossAgentMessageSettingsUpdateInput = {
  enabled: boolean;
  targetAgentId?: string | null;
  knownTargetAgentIds?: string[];
};

function invalidateSettingsSnapshot() {
  invalidateMissionControlSnapshotCache();
  clearMissionControlRuntimeHistoryCache();
}

export async function updateGatewayRemoteUrl(
  input: { gatewayUrl?: string | null },
  options: OpenClawCommandOptions = {}
) {
  const gatewayUrl = normalizeGatewayRemoteUrl(input.gatewayUrl);

  if (gatewayUrl) {
    await getOpenClawAdapter().setConfig(GATEWAY_REMOTE_URL_CONFIG_KEY, gatewayUrl, options);
  } else if (await getOpenClawAdapter().hasConfig(GATEWAY_REMOTE_URL_CONFIG_KEY)) {
    await getOpenClawAdapter().unsetConfig(GATEWAY_REMOTE_URL_CONFIG_KEY, options);
  }

  invalidateSettingsSnapshot();

  return getMissionControlSnapshot({ force: true });
}

export async function updateWorkspaceRoot(input: { workspaceRoot?: string | null }) {
  const workspaceRoot = normalizeWorkspaceRoot(input.workspaceRoot);
  const settings = await readMissionControlSettings();
  const nextSettings = {
    ...settings,
    ...(workspaceRoot ? { workspaceRoot } : {})
  };

  if (!workspaceRoot) {
    delete nextSettings.workspaceRoot;
  }

  await writeMissionControlSettings(nextSettings);

  invalidateSettingsSnapshot();

  return getMissionControlSnapshot({ force: true });
}

export async function getCrossAgentMessageSettings(): Promise<CrossAgentMessageSettings> {
  const adapter = getOpenClawAdapter();
  const securityPosture = await readAgentOsSessionSecurityPosture({
    adapter,
    commandOptions: { timeoutMs: 5_000 }
  });
  const normalizedVisibility = securityPosture.sessionsVisibility ?? "tree";
  const normalizedAgentToAgentEnabled = securityPosture.agentToAgentEnabled === true;
  const normalizedAllow = securityPosture.allow;

  return {
    enabled: securityPosture.crossAgentAccess === "explicit-allowlist" || securityPosture.crossAgentAccess === "broad-allow",
    sessionsVisibility: normalizedVisibility,
    agentToAgentEnabled: normalizedAgentToAgentEnabled,
    allow: normalizedAllow,
    source: "openclaw-config",
    securityPosture
  };
}

export async function updateCrossAgentMessageSettings(input: CrossAgentMessageSettingsUpdateInput): Promise<CrossAgentMessageSettings> {
  const adapter = getOpenClawAdapter();
  const targetAgentId = readOptionalString(input.targetAgentId);

  if (targetAgentId) {
    const current = await getCrossAgentMessageSettings();
    const knownTargetAgentIds = normalizeAgentToAgentAllow(input.knownTargetAgentIds).filter((agentId) => agentId !== "*");
    const nextAllow = resolveTargetAgentAllowList({
      allow: current.allow,
      enabled: input.enabled,
      knownTargetAgentIds,
      targetAgentId,
      wildcardActive: false
    });

    if (nextAllow.length > 0) {
      await adapter.setConfig(SESSION_TOOLS_VISIBILITY_CONFIG_KEY, "all", { timeoutMs: 10_000 });
      await adapter.setConfig(AGENT_TO_AGENT_ALLOW_CONFIG_KEY, nextAllow, { strictJson: true, timeoutMs: 10_000 });
      await adapter.setConfig(AGENT_TO_AGENT_ENABLED_CONFIG_KEY, true, { strictJson: true, timeoutMs: 10_000 });
    } else {
      await adapter.setConfig(AGENT_TO_AGENT_ENABLED_CONFIG_KEY, false, { strictJson: true, timeoutMs: 10_000 });
      await adapter.setConfig(AGENT_TO_AGENT_ALLOW_CONFIG_KEY, [], { strictJson: true, timeoutMs: 10_000 });
      await adapter.setConfig(SESSION_TOOLS_VISIBILITY_CONFIG_KEY, "tree", { timeoutMs: 10_000 });
    }

    invalidateSettingsSnapshot();

    return getCrossAgentMessageSettings();
  }

  if (input.enabled) {
    throw new Error("An explicit target agent is required before enabling cross-agent messaging.");
  } else {
    await adapter.setConfig(AGENT_TO_AGENT_ENABLED_CONFIG_KEY, false, { strictJson: true, timeoutMs: 10_000 });
    await adapter.setConfig(AGENT_TO_AGENT_ALLOW_CONFIG_KEY, [], { strictJson: true, timeoutMs: 10_000 });
    await adapter.setConfig(SESSION_TOOLS_VISIBILITY_CONFIG_KEY, "tree", { timeoutMs: 10_000 });
  }

  invalidateSettingsSnapshot();

  return getCrossAgentMessageSettings();
}

export async function getGatewayNativeAuthStatus(
  options: GatewayNativeAuthStatusOptions = {}
): Promise<GatewayNativeAuthStatus> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const checkedAt = (options.now ?? (() => new Date()))().toISOString();
  const adapter = getOpenClawAdapter();
  const configSnapshotResult = await readGatewayAuthConfigSnapshot(adapter);
  const configSnapshot = configSnapshotResult.snapshot;
  const [
    mode,
    authToken,
    authPassword,
    remoteToken,
    remotePassword
  ] = configSnapshot
    ? [
        readConfigStringFromSnapshot(configSnapshot, "gateway.auth.mode"),
        classifyGatewaySecret(readConfigValueFromSnapshot(configSnapshot, "gateway.auth.token")),
        classifyGatewaySecret(readConfigValueFromSnapshot(configSnapshot, "gateway.auth.password")),
        classifyGatewaySecret(readConfigValueFromSnapshot(configSnapshot, "gateway.remote.token")),
        classifyGatewaySecret(readConfigValueFromSnapshot(configSnapshot, "gateway.remote.password"))
      ]
    : configSnapshotResult.invalidConfig
      ? [
          null,
          "unknown" as GatewayAuthSecretState,
          "unknown" as GatewayAuthSecretState,
          "unknown" as GatewayAuthSecretState,
          "unknown" as GatewayAuthSecretState
        ]
    : await Promise.all([
        readConfigString("gateway.auth.mode"),
        readConfigSecretState("gateway.auth.token"),
        readConfigSecretState("gateway.auth.password"),
        readConfigSecretState("gateway.remote.token"),
        readConfigSecretState("gateway.remote.password")
      ]);
  const disabledByEnv = (options.isNativeDisabled ?? isCliGatewayClientForcedByEnv)();
  const envToken = Boolean(
    env.AGENTOS_OPENCLAW_GATEWAY_TOKEN?.trim() || env.OPENCLAW_GATEWAY_TOKEN?.trim()
  );
  const envPassword = Boolean(
    env.AGENTOS_OPENCLAW_GATEWAY_PASSWORD?.trim() || env.OPENCLAW_GATEWAY_PASSWORD?.trim()
  );
  const config = {
    authToken,
    authPassword,
    remoteToken,
    remotePassword
  };
  const envFile = await readGatewayAuthEnvFileState(cwd);

  if (disabledByEnv) {
    return {
      mode,
      env: {
        token: envToken,
        password: envPassword
      },
      config,
      native: {
        ok: false,
        checkedAt,
        kind: "disabled",
        issue: "Native OpenClaw Gateway WS is disabled by environment configuration.",
        disabledByEnv: true
      },
      envFile,
      recommendation:
        "Unset AGENTOS_OPENCLAW_GATEWAY_CLIENT/OPENCLAW_GATEWAY_CLIENT=cli or AGENTOS_OPENCLAW_NATIVE_WS=0, then restart AgentOS."
    };
  }

  try {
    if (options.nativeProbe) {
      await options.nativeProbe();
    } else {
      const client = createOpenClawGatewayClient();
      try {
        await client.callNative("status", {}, {
          timeoutMs: GATEWAY_NATIVE_AUTH_CHECK_TIMEOUT_MS
        });
      } finally {
        client.close("gateway auth status probe completed");
      }
    }

    return {
      mode,
      env: {
        token: envToken,
        password: envPassword
      },
      config,
      native: {
        ok: true,
        checkedAt,
        kind: null,
        issue: null,
        disabledByEnv: false
      },
      envFile,
      recommendation: "Native OpenClaw Gateway WS auth is ready."
    };
  } catch (error) {
    const issue = redactErrorMessage(error, "Native Gateway auth check failed.");
    const kind = readGatewayIssueKind(error, issue);

    return {
      mode,
      env: {
        token: envToken,
        password: envPassword
      },
      config,
      native: {
        ok: false,
        checkedAt,
        kind,
        issue,
        disabledByEnv: false
      },
      envFile,
      recommendation: buildGatewayNativeAuthRecommendation({
        kind,
        envToken,
        envPassword,
        config
      })
    };
  }

  async function readConfigString(path: string) {
    try {
      const value = await adapter.getConfig<unknown>(path, {
        timeoutMs: GATEWAY_NATIVE_AUTH_CHECK_TIMEOUT_MS
      });
      return typeof value === "string" && value.trim() ? value.trim() : null;
    } catch {
      return null;
    }
  }

  async function readConfigSecretState(path: string): Promise<GatewayAuthSecretState> {
    try {
      const value = await adapter.getConfig<unknown>(path, {
        timeoutMs: GATEWAY_NATIVE_AUTH_CHECK_TIMEOUT_MS
      });
      return classifyGatewaySecret(value);
    } catch {
      return "unknown";
    }
  }
}

export async function saveGatewayNativeAuthCredential(input: {
  kind: GatewayNativeAuthCredentialKind;
  value: string;
  cwd?: string;
}) {
  const value = input.value.trim();
  if (!value) {
    throw new Error("Gateway token/password is required.");
  }

  if (value.length > 4096) {
    throw new Error("Gateway token/password is too long.");
  }

  let savedCredentialPath = AGENTOS_GATEWAY_AUTH_STATE_FILE;

  if (shouldPersistGatewayAuthStateFile()) {
    await saveAgentOsGatewayAuthCredential({
      kind: input.kind,
      value
    });
  } else {
    savedCredentialPath = GATEWAY_AUTH_ENV_FILE_NAME;
  }

  if (!isAgentOsPackageRuntime()) {
    const envFilePath = join(input.cwd ?? process.cwd(), GATEWAY_AUTH_ENV_FILE_NAME);
    const existing = await readOptionalText(envFilePath);
    const next = updateEnvFileCredential(existing, input.kind, value);

    await writeFile(envFilePath, next, {
      encoding: "utf8",
      mode: 0o600
    });
    await chmod(envFilePath, 0o600);
    savedCredentialPath = GATEWAY_AUTH_ENV_FILE_NAME;
  }

  if (input.kind === "token") {
    process.env[GATEWAY_AUTH_TOKEN_ENV_NAME] = value;
    delete process.env[GATEWAY_AUTH_PASSWORD_ENV_NAME];
  } else {
    process.env[GATEWAY_AUTH_PASSWORD_ENV_NAME] = value;
    delete process.env[GATEWAY_AUTH_TOKEN_ENV_NAME];
  }

  resetOpenClawGatewayClient("gateway auth credential updated");

  return {
    envFile: savedCredentialPath,
    activeEnvName: input.kind === "token" ? GATEWAY_AUTH_TOKEN_ENV_NAME : GATEWAY_AUTH_PASSWORD_ENV_NAME,
    restartRecommended: true
  };
}

function shouldPersistGatewayAuthStateFile() {
  return isAgentOsPackageRuntime() || Boolean(process.env[AGENTOS_RUNTIME_DIR_ENV]?.trim());
}

export async function generateGatewayNativeAuthToken(input: {
  cwd?: string;
  verifyNativeAuth?: (token: string) => Promise<unknown>;
  verifyDelaysMs?: readonly number[];
} = {}) {
  const token = randomBytes(32).toString("base64url");

  const modeMutation = await getOpenClawAdapter().setConfig(GATEWAY_AUTH_MODE_CONFIG_KEY, "token", {
    timeoutMs: GATEWAY_AUTH_CONFIG_MUTATION_TIMEOUT_MS,
    allowGatewayAuthRepairFallback: true
  });
  const tokenMutation = await getOpenClawAdapter().setConfig(GATEWAY_AUTH_TOKEN_CONFIG_KEY, token, {
    timeoutMs: GATEWAY_AUTH_CONFIG_MUTATION_TIMEOUT_MS,
    allowGatewayAuthRepairFallback: true
  });

  let restarted = false;
  let restartIssue: string | null = null;
  let verified = false;
  let verificationIssue: string | null = null;
  const restartRequired = shouldRestartAfterGatewayConfigMutations([
    [GATEWAY_AUTH_MODE_CONFIG_KEY, modeMutation],
    [GATEWAY_AUTH_TOKEN_CONFIG_KEY, tokenMutation]
  ]);

  if (restartRequired) {
    const restartResult = await restartGatewayAfterAuthTokenRotation();
    restarted = restartResult.restarted;
    restartIssue = restartResult.issue;
  }

  verificationIssue = await waitForGeneratedGatewayTokenAuth(token, input.verifyNativeAuth, input.verifyDelaysMs);

  if (verificationIssue && restartRequired) {
    const cycleResult = await cycleGatewayAfterAuthTokenRotation();
    restarted = restarted || cycleResult.restarted;
    restartIssue = appendGatewayAuthIssue(restartIssue, cycleResult.issue);

    if (cycleResult.restarted) {
      verificationIssue = await waitForGeneratedGatewayTokenAuth(token, input.verifyNativeAuth, input.verifyDelaysMs);
    }
  }

  verified = !verificationIssue;
  // Persist only after the Gateway has restarted and accepted the new token.
  // In local Next.js development, changing .env.local reloads the server and
  // would otherwise interrupt this request before the lifecycle repair runs.
  const saved = await saveGatewayNativeAuthCredential({
    kind: "token",
    value: token,
    cwd: input.cwd
  });
  invalidateSettingsSnapshot();

  return {
    envFile: saved.envFile,
    activeEnvName: saved.activeEnvName,
    restartRequired,
    restarted,
    restartIssue,
    verified,
    verificationIssue
  };
}

async function restartGatewayAfterAuthTokenRotation() {
  try {
    await getOpenClawLifecycleService().restartForRecovery();
    resetOpenClawGatewayClient("gateway auth token rotated");
    await delay(GATEWAY_AUTH_RESTART_SETTLE_MS);

    return {
      restarted: true,
      issue: null
    };
  } catch (error) {
    return {
      restarted: false,
      issue: redactErrorMessage(error, "Gateway forced restart failed.")
    };
  }
}

async function cycleGatewayAfterAuthTokenRotation() {
  let issue: string | null = null;

  try {
    await getOpenClawLifecycleService().stop();
    await delay(750);
  } catch (error) {
    issue = redactErrorMessage(error, "Gateway stop after token rotation failed.");
  }

  try {
    await getOpenClawLifecycleService().startForRecovery();
    resetOpenClawGatewayClient("gateway auth token rotation stop/start completed");
    await delay(GATEWAY_AUTH_RESTART_SETTLE_MS);

    return {
      restarted: true,
      issue
    };
  } catch (error) {
    return {
      restarted: false,
      issue: appendGatewayAuthIssue(
        issue,
        redactErrorMessage(error, "Gateway start after token rotation failed.")
      )
    };
  }
}

function appendGatewayAuthIssue(base: string | null, next: string | null) {
  if (!next?.trim()) {
    return base;
  }

  return base ? `${base}\n${next}` : next;
}

async function waitForGeneratedGatewayTokenAuth(
  token: string,
  verifyNativeAuth: ((token: string) => Promise<unknown>) | undefined,
  verifyDelaysMs: readonly number[] = GATEWAY_AUTH_RESTART_VERIFY_DELAYS_MS
) {
  let issue: string | null = null;
  const verify = verifyNativeAuth ?? (async (value: string) => {
    const client = createOpenClawGatewayClient({
      token: value,
      timeoutMs: GATEWAY_NATIVE_AUTH_CHECK_TIMEOUT_MS
    });
    try {
      return await client.callNative("status", {}, {
        timeoutMs: GATEWAY_NATIVE_AUTH_CHECK_TIMEOUT_MS
      });
    } finally {
      client.close("gateway auth token verification completed");
    }
  });

  for (const delayMs of verifyDelaysMs.length > 0 ? verifyDelaysMs : [0]) {
    if (delayMs > 0) {
      await delay(delayMs);
    }

    try {
      await verify(token);
      return null;
    } catch (error) {
      issue = redactErrorMessage(error, "Gateway auth verification failed.");
    }
  }

  return issue;
}

async function probeDeviceAccess() {
  const client = createOpenClawGatewayClient({
    includeDeviceIdentityWithExplicitAuth: true,
    ensureDeviceIdentity: true,
    scopes: [...DEFAULT_OPERATOR_SCOPES]
  });
  try {
    return await client.getOperatorIdentity({ timeoutMs: GATEWAY_NATIVE_AUTH_CHECK_TIMEOUT_MS });
  } finally {
    client.close("gateway device access probe completed");
  }
}

function hasNativeDeviceAccess(identity: OpenClawOperatorIdentity) {
  return identity.authenticated && identity.source === "native-handshake" && identity.role === "operator" &&
    identity.grantedScopesKnown && openClawScopesAllow(identity.grantedScopes, DEFAULT_OPERATOR_SCOPES);
}

function localOperatorRequest(payload: unknown, deviceId: string) {
  const pending = (payload as { pending?: unknown } | null)?.pending;
  if (!Array.isArray(pending)) throw new Error("OpenClaw returned an invalid device request list.");
  const matches = pending.filter(entry => entry?.deviceId === deviceId);
  const request = matches[0];
  const requestId = readOptionalString(request?.requestId);
  if (matches.length !== 1 || !requestId || requestId.startsWith("-") ||
      request.role !== "operator" ||
      (request.roles !== undefined && (!Array.isArray(request.roles) || request.roles.some((role: unknown) => role !== "operator"))) ||
      !Array.isArray(request.scopes) || !request.scopes.length ||
      !request.scopes.every((scope: unknown) => typeof scope === "string" && DEFAULT_OPERATOR_SCOPES.includes(scope))) {
    throw new Error("Cannot identify a single matching operator request. Review pending devices in OpenClaw.");
  }
  return requestId;
}

export async function repairGatewayNativeDeviceAccess(
  options: GatewayNativeDeviceAccessRepairOptions = {}
): Promise<GatewayNativeDeviceAccessRepairResult> {
  if (isCliGatewayClientForcedByEnv()) throw new Error("Device repair requires a native Gateway handshake.");
  const probe = options.nativeProbe ?? probeDeviceAccess;
  const before = await probe();
  const deviceId = before.deviceId;
  if (!deviceId) throw new Error("OpenClaw could not identify the local device. Review pairing in OpenClaw.");

  let requestId: string | null = null;
  let verified = before;
  if (!hasNativeDeviceAccess(before)) {
    const commandOptions = {
      ...options.gatewayOptions, allowCliFallback: false, timeoutMs: GATEWAY_DEVICE_ACCESS_REPAIR_TIMEOUT_MS
    };
    // First installation may lack an authenticated connection. Never switch transports after sending approval.
    const setup = !before.authenticated ? options.localSetup : undefined;
    const list = setup
      ? await setup.list()
      : await getOpenClawAdapter().call("device.pair.list", {}, commandOptions);
    requestId = localOperatorRequest(list, deviceId);
    const payload = setup
      ? await setup.approve(requestId)
      : await getOpenClawAdapter().approveDeviceAccess({ latest: false, requestId }, commandOptions);
    resetOpenClawGatewayClient("gateway device approval submitted");
    invalidateSettingsSnapshot();
    const approval = payload as OpenClawDeviceApprovePayload | null;
    if (approval?.requestId !== requestId || approval.device?.deviceId !== deviceId) {
      throw new Error("OpenClaw did not confirm the matching device approval. Review pairing before retrying.");
    }
    verified = await probe();
    if (verified.deviceId !== deviceId || !hasNativeDeviceAccess(verified)) {
      throw new Error("OpenClaw approved the request but a new Gateway connection could not verify operator access. Check device access in OpenClaw.");
    }
  }

  return {
    approved: true,
    requestId,
    deviceId,
    scopes: verified.grantedScopes,
    envSynced: false,
    activeEnvName: null,
    approvalIssue: null
  };
}

export async function assertGatewayNativeConfigMutationAccess(options: {
  includeDeviceIdentityWithExplicitAuth?: boolean;
  ensureDeviceIdentity?: boolean;
} = {}) {
  const client = createOpenClawGatewayClient({
    includeDeviceIdentityWithExplicitAuth: options.includeDeviceIdentityWithExplicitAuth,
    ensureDeviceIdentity: options.ensureDeviceIdentity
  });

  try {
    return await client.callNative("config.schema.lookup", { path: "agents.entries" }, {
      timeoutMs: GATEWAY_NATIVE_AUTH_CHECK_TIMEOUT_MS
    });
  } finally {
    client.close("gateway config mutation access probe completed");
  }
}

function updateEnvFileCredential(
  content: string,
  kind: GatewayNativeAuthCredentialKind,
  value: string
) {
  const activeName = kind === "token" ? GATEWAY_AUTH_TOKEN_ENV_NAME : GATEWAY_AUTH_PASSWORD_ENV_NAME;
  const inactiveName = kind === "token" ? GATEWAY_AUTH_PASSWORD_ENV_NAME : GATEWAY_AUTH_TOKEN_ENV_NAME;
  const nextLine = `${activeName}=${quoteEnvValue(value)}`;
  const lines = content.split(/\r?\n/);
  const output: string[] = [];
  let wroteActive = false;

  for (const line of lines) {
    if (!line.trim()) {
      output.push(line);
      continue;
    }

    const key = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1];
    if (key === activeName) {
      if (!wroteActive) {
        output.push(nextLine);
        wroteActive = true;
      }
      continue;
    }

    if (key === inactiveName) {
      continue;
    }

    output.push(line);
  }

  if (!wroteActive) {
    const needsSpacer = output.some((line) => line.trim()) && output.at(-1)?.trim();
    if (needsSpacer) {
      output.push("");
    }
    output.push("# OpenClaw Gateway native WebSocket auth for AgentOS");
    output.push(nextLine);
  }

  return `${output.join("\n").replace(/\n+$/, "")}\n`;
}

function quoteEnvValue(value: string) {
  return JSON.stringify(value);
}

async function readGatewayAuthConfigSnapshot(adapter: OpenClawAdapter): Promise<GatewayAuthConfigSnapshotResult> {
  try {
    const payload = await adapter.call<unknown>("config.get", {}, {
      timeoutMs: GATEWAY_NATIVE_AUTH_CHECK_TIMEOUT_MS
    });

    return {
      snapshot: normalizeGatewayConfigGetPayload(payload),
      invalidConfig: false
    };
  } catch (error) {
    return {
      snapshot: null,
      invalidConfig: isOpenClawInvalidConfigError(error)
    };
  }
}

function normalizeGatewayConfigGetPayload(payload: unknown): GatewayAuthConfigSnapshot | null {
  if (!isObjectRecord(payload)) {
    return null;
  }

  const config = isObjectRecord(payload.config) ? payload.config : null;
  const resolved = isObjectRecord(payload.resolved) ? payload.resolved : null;

  if (!config && !resolved) {
    return null;
  }

  return {
    config: config ?? {},
    resolved: resolved ?? {}
  };
}

function readConfigStringFromSnapshot(snapshot: GatewayAuthConfigSnapshot, path: string) {
  const value = readConfigValueFromSnapshot(snapshot, path);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readConfigValueFromSnapshot(snapshot: GatewayAuthConfigSnapshot, path: string) {
  const value = readConfigPath(snapshot.config, path) ?? readConfigPath(snapshot.resolved, path);
  return value === undefined ? null : value;
}

function readConfigPath(record: Record<string, unknown>, path: string) {
  if (Object.hasOwn(record, path)) {
    return record[path];
  }

  let current: unknown = record;
  for (const segment of path.split(".")) {
    if (!isObjectRecord(current) || !Object.hasOwn(current, segment)) {
      return undefined;
    }

    current = current[segment];
  }

  return current;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function readGatewayAuthEnvFileState(cwd: string): Promise<GatewayNativeAuthStatus["envFile"]> {
  if (isAgentOsPackageRuntime()) {
    const credential = await readAgentOsGatewayAuthCredential();

    return {
      path: resolveAgentOsGatewayAuthStatePath(),
      token: credential?.kind === "token",
      password: credential?.kind === "password",
      gitignored: true
    };
  }

  const envFilePath = join(cwd, GATEWAY_AUTH_ENV_FILE_NAME);
  const content = await readOptionalText(envFilePath);
  const gitignore = await readOptionalText(join(cwd, ".gitignore"));

  return {
    path: GATEWAY_AUTH_ENV_FILE_NAME,
    token: hasEnvFileKey(content, GATEWAY_AUTH_TOKEN_ENV_NAME),
    password: hasEnvFileKey(content, GATEWAY_AUTH_PASSWORD_ENV_NAME),
    gitignored: /^\.env\*?\.local$/m.test(gitignore) || /^\.env\.local$/m.test(gitignore)
  };
}

async function readOptionalText(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

function hasEnvFileKey(content: string, key: string) {
  return new RegExp(`^\\s*${key}\\s*=`, "m").test(content);
}

function classifyGatewaySecret(value: unknown): GatewayAuthSecretState {
  if (value === null || value === undefined) {
    return "missing";
  }

  if (typeof value !== "string") {
    return "present";
  }

  const normalized = value.trim();
  if (!normalized) {
    return "missing";
  }

  return normalized === REDACTED_OPENCLAW_SECRET ? "redacted" : "present";
}

function readGatewayIssueKind(error: unknown, issue: string): GatewayNativeAuthIssueKind {
  const kind = (error as { kind?: unknown } | null)?.kind;
  if (
    kind === "auth" ||
    kind === "malformed-response" ||
    kind === "rate-limited" ||
    kind === "scope-limited" ||
    kind === "timeout" ||
    kind === "unreachable" ||
    kind === "unknown"
  ) {
    return kind;
  }

  if (/auth|token|password|unauthorized|forbidden/i.test(issue)) {
    return "auth";
  }

  if (/scope|permission|not allowed/i.test(issue)) {
    return "scope-limited";
  }

  if (/(^|[^a-z])rate limit(?:ed)?\b|retry after|too many requests/i.test(issue)) {
    return "rate-limited";
  }

  if (/invalid json|malformed|schema|payload/i.test(issue)) {
    return "malformed-response";
  }

  if (/timed out|timeout/i.test(issue)) {
    return "timeout";
  }

  if (/connect|closed|unreachable|websocket/i.test(issue)) {
    return "unreachable";
  }

  return "unknown";
}

function buildGatewayNativeAuthRecommendation(input: {
  kind: GatewayNativeAuthIssueKind;
  envToken: boolean;
  envPassword: boolean;
  config: GatewayNativeAuthStatus["config"];
}) {
  const hasRedactedSecret = Object.values(input.config).includes("redacted");
  const hasEnvSecret = input.envToken || input.envPassword;

  if (input.kind === "auth" && hasRedactedSecret && !hasEnvSecret) {
    return "Set AGENTOS_OPENCLAW_GATEWAY_TOKEN/PASSWORD or OPENCLAW_GATEWAY_TOKEN/PASSWORD in the AgentOS process environment, then restart AgentOS.";
  }

  if (input.kind === "auth") {
    return "Verify the Gateway token/password exported to the AgentOS process, then restart AgentOS.";
  }

  if (input.kind === "unreachable" || input.kind === "timeout") {
    return "Start or restart the OpenClaw Gateway, then test native auth again.";
  }

  if (input.kind === "rate-limited") {
    return "Wait for the Gateway cooldown to expire, then test native auth again.";
  }

  if (input.kind === "scope-limited") {
    return "Repair the local AgentOS device access request so native Gateway WS can use operator scopes. No manual secret entry is required.";
  }

  if (input.kind === "malformed-response") {
    return "Update OpenClaw or continue using CLI fallback until the Gateway contract matches AgentOS.";
  }

  return "Review Gateway diagnostics and continue using CLI fallback until native WS can authenticate.";
}

export function shouldRestartAfterGatewayConfigMutations(mutations: Array<[string, GatewayConfigCommandResult]>) {
  let restartRequired = false;

  for (const [path, result] of mutations) {
    const changedPaths = readGatewayConfigChangedPaths(result);
    if (changedPaths?.length === 0) {
      continue;
    }

    const effectivePaths = changedPaths ?? [path];
    if (effectivePaths.some((effectivePath) => gatewayConfigPathMustRestart(effectivePath))) {
      return true;
    }

    const reloadKind = readGatewayConfigReloadKind(result);

    if (reloadKind === "restart") {
      return true;
    }

    if (reloadKind === "unknown" && effectivePaths.some((effectivePath) => gatewayConfigPathUsuallyRequiresRestart(effectivePath))) {
      restartRequired = true;
    }
  }

  return restartRequired;
}

function readGatewayConfigChangedPaths(result: GatewayConfigCommandResult) {
  const metadata = result.metadata?.openClawConfig;
  const fromMetadata = readOpenClawChangedPaths(metadata);
  if (fromMetadata) {
    return fromMetadata;
  }

  try {
    const parsed = JSON.parse(result.stdout || "{}");
    return readOpenClawChangedPaths(parsed?.configMutation);
  } catch {
    return undefined;
  }
}

function gatewayConfigPathMustRestart(path: string) {
  return path === GATEWAY_AUTH_MODE_CONFIG_KEY || path === GATEWAY_AUTH_TOKEN_CONFIG_KEY;
}

function readGatewayConfigReloadKind(result: GatewayConfigCommandResult): "restart" | "hot" | "none" | "unknown" {
  const metadata = result.metadata?.openClawConfig;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const reloadKind = (metadata as Record<string, unknown>).reloadKind;
    if (reloadKind === "restart" || reloadKind === "hot" || reloadKind === "none") {
      return reloadKind;
    }
  }

  try {
    const parsed = JSON.parse(result.stdout || "{}") as { configMutation?: { reloadKind?: unknown } };
    const reloadKind = parsed.configMutation?.reloadKind;
    if (reloadKind === "restart" || reloadKind === "hot" || reloadKind === "none") {
      return reloadKind;
    }
  } catch {
    return "unknown";
  }

  return "unknown";
}

function gatewayConfigPathUsuallyRequiresRestart(path: string) {
  return path === "gateway.mode" || (/^gateway\./.test(path) && !/^gateway\.remote\./.test(path));
}

function readOptionalString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolveTargetAgentAllowList(input: {
  allow: string[];
  enabled: boolean;
  knownTargetAgentIds: string[];
  targetAgentId: string;
  wildcardActive: boolean;
}) {
  const knownTargetAgentIds = Array.from(new Set(input.knownTargetAgentIds.filter((agentId) => agentId !== input.targetAgentId)));
  const explicitAllow = input.allow.filter((agentId) => agentId !== "*");

  if (input.enabled) {
    if (input.wildcardActive && input.allow.includes("*")) {
      return ["*"];
    }

    return Array.from(new Set([...explicitAllow, input.targetAgentId])).sort();
  }

  if (input.wildcardActive && input.allow.includes("*")) {
    return knownTargetAgentIds.sort();
  }

  return explicitAllow.filter((agentId) => agentId !== input.targetAgentId).sort();
}
