"use client";

import {
  siAlibabacloud, siAnthropic, siClaude, siCloudflare, siGithubcopilot,
  siGooglecloud, siGooglegemini, siHuggingface, siMeta, siMinimax,
  siMistralai, siNvidia, siOllama, siOpenrouter, siPerplexity, siVercel
} from "simple-icons";
import { Boxes } from "lucide-react";

import { cn } from "@/lib/utils";

type ProviderLogoConfig =
  | { kind: "asset"; src: string }
  | { kind: "simple"; icon: { hex: string; path: string } };

const providerLogoConfig: Record<string, ProviderLogoConfig> = {
  openai: { kind: "asset", src: "/assets/provider-logos/openai.svg" },
  anthropic: { kind: "simple", icon: siAnthropic },
  claude: { kind: "simple", icon: siClaude },
  google: { kind: "simple", icon: siGooglegemini },
  gemini: { kind: "simple", icon: siGooglegemini },
  "google-vertex": { kind: "simple", icon: siGooglecloud },
  "google-gemini-cli": { kind: "simple", icon: siGooglegemini },
  deepseek: { kind: "asset", src: "/assets/provider-logos/deepseek.svg" },
  mistral: { kind: "simple", icon: siMistralai },
  openrouter: { kind: "simple", icon: siOpenrouter },
  ollama: { kind: "simple", icon: siOllama },
  "ollama-cloud": { kind: "simple", icon: siOllama },
  xai: { kind: "asset", src: "/assets/provider-logos/xai.svg" },
  "github-copilot": { kind: "simple", icon: siGithubcopilot },
  huggingface: { kind: "simple", icon: siHuggingface },
  minimax: { kind: "simple", icon: siMinimax },
  "minimax-portal": { kind: "simple", icon: siMinimax },
  nvidia: { kind: "simple", icon: siNvidia },
  cloudflare: { kind: "simple", icon: siCloudflare },
  "cloudflare-ai-gateway": { kind: "simple", icon: siCloudflare },
  "vercel-ai-gateway": { kind: "simple", icon: siVercel },
  perplexity: { kind: "simple", icon: siPerplexity },
  dashscope: { kind: "simple", icon: siAlibabacloud },
  "alibaba-cloud": { kind: "simple", icon: siAlibabacloud },
  qwen: { kind: "simple", icon: siAlibabacloud },
  meta: { kind: "simple", icon: siMeta },
  "meta-llama": { kind: "simple", icon: siMeta }
};

const modelBrands: Array<[RegExp, string]> = [
  [/^(?:gpt-|o[1-4](?:-|$)|codex)/i, "openai"],
  [/^claude/i, "claude"],
  [/^(?:gemini|gemma)/i, "gemini"],
  [/^deepseek/i, "deepseek"],
  [/^(?:mistral|mixtral|codestral|devstral|magistral)/i, "mistral"],
  [/^grok/i, "xai"],
  [/^minimax/i, "minimax"],
  [/^qwen/i, "qwen"],
  [/^llama/i, "meta"]
];

export function modelLogoProvider(modelId: string, provider: string) {
  const [, ...segments] = modelId.split("/");
  const modelName = segments.pop() ?? modelId;
  return modelBrands.find(([pattern]) => pattern.test(modelName))?.[1] ??
    (segments.find((segment) => Object.hasOwn(providerLogoConfig, segment.toLowerCase())) || provider);
}

export function ProviderLogo({
  provider,
  className,
  fallback = false
}: {
  provider: string;
  className?: string;
  fallback?: boolean;
}) {
  const key = provider.trim().toLowerCase();
  const config = Object.hasOwn(providerLogoConfig, key) ? providerLogoConfig[key] : undefined;

  if (!config && !fallback) {
    return null;
  }

  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-[16px] border border-black/5 bg-white/95 text-slate-900 shadow-[0_1px_1px_rgba(0,0,0,0.04)]",
        className
      )}
      aria-hidden="true"
    >
      {!config ? <Boxes className="h-1/2 w-1/2 text-slate-500" /> : config.kind === "asset" ? (
        <span
          className="h-[72%] w-[72%] select-none bg-contain bg-center bg-no-repeat"
          style={{ backgroundImage: `url(${config.src})` }}
        />
      ) : (
        <svg viewBox="0 0 24 24" className="h-[72%] w-[72%] select-none" fill={`#${config.icon.hex}`}>
          <path d={config.icon.path} />
        </svg>
      )}
    </div>
  );
}
