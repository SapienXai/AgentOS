import type { ModelSetupWizardStep } from "./domains/model-setup-wizard";

// Only replay a choice the operator already made against a matching native prompt.
export function chatGptAccountAnswer(step: ModelSetupWizardStep, profileId?: string) {
  if (step.type !== "select" || step.executor === "gateway" ||
      !step.message?.startsWith("Reconnect a ChatGPT account")) return undefined;
  const matches = step.options?.filter(option => profileId
    ? option.value === profileId
    : option.label === "Connect a different ChatGPT account or workspace");
  if (matches?.length !== 1 || typeof matches[0].value !== "string" || !matches[0].value) return undefined;
  return { stepId: step.id, value: matches[0].value };
}

export type SiwcOnboardingState =
  | { phase: "checking" | "preparing" | "verifying" | "restarting" }
  | { phase: "authorize"; flowId: string; browserRedirected?: boolean }
  | { phase: "choose-account"; options: string[] }
  | { phase: "saved"; recoveryFailed?: true }
  | { phase: "ready"; model: string; reused: boolean; thinking?: SiwcModelThinking }
  | { phase: "failed"; reason: SiwcFailure }
  | { phase: "cancelled" };

export type SiwcFailure =
  | "owner" | "local-required" | "gateway" | "version" | "unsupported"
  | "busy" | "declined" | "timeout" | "callback" | "sharing"
  | "policy" | "quota" | "no-models" | "unavailable" | "verification" | "restart";

export const SIWC_ENDPOINT = "/api/onboarding/siwc";
export const SIWC_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "adaptive", "ultra"] as const;
export type SiwcModelThinking = typeof SIWC_THINKING_LEVELS[number];

export type SiwcModelOption = {
  id: string;
  name: string;
  thinkingLevels: SiwcModelThinking[];
};

export type SiwcModelCatalog = {
  models: SiwcModelOption[];
  scope: "chatgpt" | "gateway";
};

export type SiwcModelApplyResult =
  | { ok: true; model: string; thinking?: SiwcModelThinking }
  | { ok: false; reason: "unavailable" | "level" | "verification" | "thinking-save" | "restart" | "busy"; model?: string };

export function validateOpenClawSiwcAuthorizationUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.origin !== "https://auth.openai.com" || url.pathname !== "/api/accounts/authorize" ||
        url.username || url.password || url.hash) return null;
    const param = (key: string) => {
      const values = url.searchParams.getAll(key);
      return values.length === 1 ? values[0] : undefined;
    };
    if (param("response_type") !== "code" || param("code_challenge_method") !== "S256" ||
        !param("state") || !param("nonce") || !param("client_id") || !param("code_challenge")) return null;
    const redirect = new URL(param("redirect_uri") ?? "");
    if (redirect.protocol !== "http:" || redirect.hostname !== "localhost" || !redirect.port ||
        redirect.pathname !== "/auth/callback" || redirect.username || redirect.password ||
        redirect.search || redirect.hash) return null;
    return url.href;
  } catch {
    return null;
  }
}

// This is only a handoff check. OpenClaw still owns PKCE, token exchange and activation.
export function matchesChatGptCallback(authorization: string, value: string) {
  const validated = validateOpenClawSiwcAuthorizationUrl(authorization);
  if (!validated || !value || value.length > 16384 || /[\s#]/.test(value)) return false;
  const params = new URL(validated).searchParams;
  const redirect = params.get("redirect_uri");
  if (!redirect || !value.startsWith(redirect + "?")) return false;
  const query = new URL(value).searchParams;
  return query.getAll("state").length === 1 && query.get("state") === params.get("state") &&
    query.getAll("code").length === 1 && Boolean(query.get("code")?.trim()) && !query.has("error");
}
