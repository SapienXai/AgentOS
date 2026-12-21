import type { MissionControlSnapshot } from "@/lib/openclaw/types";
import {
  buildOpenAiAuthLoginCommand,
  buildOpenAiAuthRepairCommand,
  isOpenAiAuthFailure,
  openAiConnectionIssue,
  isOpenAiProviderPluginMissing,
  resolveOpenAiAuthRecoveryMessage,
  resolveOpenAiProviderPluginRecoveryMessage
} from "@/lib/openclaw/model-auth-errors";

type SmokeTestFailureKind =
  | "model-route"
  | "plugin-runtime"
  | "provider-auth"
  | "provider-rate-limit"
  | "session-store-permission";

type SmokeTestFailureClassification = {
  kind: SmokeTestFailureKind;
  detail: string;
};

export function resolveOpenClawRuntimePreflightError(snapshot: Pick<MissionControlSnapshot, "diagnostics">) {
  const combinedIssues = [
    ...(snapshot.diagnostics.issues ?? []),
    ...(snapshot.diagnostics.runtime.issues ?? [])
  ]
    .filter((issue): issue is string => typeof issue === "string")
    .join("\n");

  if (
    /failed to load bundled channel/i.test(combinedIssues) ||
    /plugin-runtime-deps/i.test(combinedIssues) ||
    /\bENOENT\b/i.test(combinedIssues)
  ) {
    return "OpenClaw runtime is missing bundled channel files after the update. Run `openclaw doctor --fix` and restart the gateway.";
  }

  return null;
}

export function classifyOpenClawRuntimeSmokeTestFailure(
  output: string,
  options: {
    modelId?: string | null;
  } = {}
): SmokeTestFailureClassification | null {
  const normalized = output.trim();

  if (!normalized) {
    return null;
  }

  if (isOpenRouterRateLimitFailure(normalized, options.modelId)) {
    return {
      kind: "provider-rate-limit",
      detail:
        "OpenRouter returned HTTP 429 for the selected model. The API key is connected, but this model or account is currently rate limited or out of available credits. Wait and retry, add OpenRouter credits, or switch the agent to another model route."
    };
  }

  if (
    isOpenAiProviderPluginMissing(normalized)
  ) {
    return {
      kind: "provider-auth",
      detail: resolveOpenAiProviderPluginRecoveryMessage(
        buildOpenAiAuthRepairCommand("openclaw")
      )
    };
  }

  const connectionIssue = openAiConnectionIssue(normalized);
  if (connectionIssue) return { kind: "provider-auth", detail: connectionIssue };

  if (
    isOpenAiAuthFailure(normalized) ||
    isOpenAiAuthRefreshTimeout(normalized, options.modelId)
  ) {
    return {
      kind: "provider-auth",
      detail: resolveOpenAiAuthRecoveryMessage(buildOpenAiAuthLoginCommand("openclaw"))
    };
  }

  if (
    /\bEPERM\b/i.test(normalized) &&
    (/\.openclaw\/agents\/.*\/sessions/i.test(normalized) || /\.fs-safe-replace/i.test(normalized))
  ) {
    return {
      kind: "session-store-permission",
      detail:
        "AgentOS cannot write the OpenClaw agent session store. Start AgentOS outside the sandbox or grant write access to ~/.openclaw, then retry the chat."
    };
  }

  if (
    /Unknown model:\s*openai-codex\/gpt-[^\s.]+(?:[-.][^\s.]*)*/i.test(normalized) ||
    /Do not use `?openai-codex\/gpt-\*`?/i.test(normalized) ||
    /not supported by the OpenAI Codex OAuth route/i.test(normalized)
  ) {
    return {
      kind: "model-route",
      detail:
        "OpenClaw rejected a stale legacy model route. AgentOS accepts canonical `openai/*` model refs and does not migrate OpenClaw state. Run the supported OpenClaw doctor/migration flow, then refresh AgentOS."
    };
  }

  if (
    /failed to load bundled channel/i.test(normalized) ||
    /plugin-runtime-deps/i.test(normalized) ||
    /\bENOENT\b/i.test(normalized)
  ) {
    return {
      kind: "plugin-runtime",
      detail:
        "bundled channel loading failed after the update. Run `openclaw doctor --fix` and restart the gateway."
    };
  }

  return null;
}

export function buildOpenClawRuntimeSmokeTestRecoveryCommand(command: string, output: string) {
  const classification = classifyOpenClawRuntimeSmokeTestFailure(output);

  if (classification?.kind === "model-route") {
    return `${command} doctor --fix && ${command} gateway restart && ${command} gateway status --deep`;
  }

  if (classification?.kind === "provider-auth") {
    return isOpenAiProviderPluginMissing(output)
      ? buildOpenAiAuthRepairCommand(command)
      : buildOpenAiAuthLoginCommand(command);
  }

  if (classification?.kind === "session-store-permission") {
    return `${command} doctor && ${command} status --json`;
  }

  return `${command} doctor --fix && ${command} gateway restart && ${command} gateway status --deep`;
}

export function resolveOpenClawRuntimeFailureMessage(
  output: string,
  options: {
    modelId?: string | null;
  } = {}
) {
  const classification = classifyOpenClawRuntimeSmokeTestFailure(output, options);

  if (!classification) {
    return null;
  }

  return classification.detail;
}

function isOpenRouterRateLimitFailure(output: string, modelId?: string | null) {
  const modelProvider = modelId?.split("/", 1)[0]?.trim().toLowerCase();
  const mentionsOpenRouter = /\bopenrouter\b/i.test(output) || modelProvider === "openrouter";

  if (!mentionsOpenRouter) {
    return false;
  }

  return /\b429\b|too many requests|rate limit(?:ed)?|quota|out of credits|insufficient credits/i.test(output);
}

function isOpenAiAuthRefreshTimeout(output: string, modelId?: string | null) {
  const modelProvider = modelId?.split("/", 1)[0]?.trim().toLowerCase();
  const mentionsCodexProvider = /\b(openai|openai-codex|chatgpt|codex)\b/i.test(output) || modelProvider === "openai";

  return mentionsCodexProvider && /\bauth refresh request timed out\b/i.test(output);
}
