import "server-only";

import { z } from "zod";
import { getOpenClawAdapter, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import { isGatewayConfigConflictError } from "@/lib/openclaw/client/native-ws-gateway-errors";
import { isCliGatewayClientForcedByEnv } from "@/lib/openclaw/client/native-ws-gateway-policy";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";

export type OpenClawToolSettings = {
  browserEnabled: boolean;
  webFetchEnabled: boolean;
  webSearchEnabled: boolean;
};

const flag = z.object({ enabled: z.boolean().optional() }).optional();
const snapshotSchema = z.object({
  valid: z.literal(true),
  hash: z.string().trim().min(1),
  config: z.object({
    browser: flag,
    tools: z.object({
      web: z.object({ fetch: flag, search: flag }).optional()
    }).optional()
  })
});

async function inspectTools(adapter: OpenClawAdapter, options: OpenClawCommandOptions) {
  if (isCliGatewayClientForcedByEnv()) throw new Error("Tool settings require a native OpenClaw Gateway connection.");
  const snapshot = snapshotSchema.safeParse(
    await adapter.call("config.get", {}, { ...options, allowCliFallback: false }).catch(() => null)
  );
  if (!snapshot.success) throw new Error("Unable to verify the OpenClaw configuration. Check Gateway access and refresh.");
  const { config, hash } = snapshot.data;
  const web = config.tools?.web;
  return {
    hash,
    browserEnabled: config.browser?.enabled,
    webFetchEnabled: web?.fetch?.enabled,
    webSearchEnabled: web?.search?.enabled
  };
}

function projectTools(flags: Awaited<ReturnType<typeof inspectTools>>): OpenClawToolSettings {
  return {
    browserEnabled: flags.browserEnabled === true,
    webFetchEnabled: flags.webFetchEnabled === true,
    webSearchEnabled: flags.webSearchEnabled === true
  };
}

export async function readOpenClawToolSettings(options: OpenClawCommandOptions = {}): Promise<OpenClawToolSettings> {
  return projectTools(await inspectTools(getOpenClawAdapter(), options));
}

export async function updateOpenClawToolSettings(
  input: Partial<OpenClawToolSettings>,
  options: OpenClawCommandOptions = {}
): Promise<OpenClawToolSettings> {
  const adapter = getOpenClawAdapter();
  const before = await inspectTools(adapter, options);
  const web = {
    ...(input.webFetchEnabled !== undefined && before.webFetchEnabled !== input.webFetchEnabled && { fetch: { enabled: input.webFetchEnabled } }),
    ...(input.webSearchEnabled !== undefined && before.webSearchEnabled !== input.webSearchEnabled && { search: { enabled: input.webSearchEnabled } })
  };
  const patch = {
    ...(input.browserEnabled !== undefined && before.browserEnabled !== input.browserEnabled && { browser: { enabled: input.browserEnabled } }),
    ...(Object.keys(web).length && { tools: { web } })
  };
  if (!Object.keys(patch).length) return projectTools(before);

  try {
    const result = await adapter.call<{ ok?: boolean }>("config.patch", {
      raw: JSON.stringify(patch), baseHash: before.hash
    }, { ...options, allowCliFallback: false });
    if (result?.ok === true) {
      const after = await inspectTools(adapter, options);
      const keys = Object.keys(input) as (keyof OpenClawToolSettings)[];
      if (keys.every(key => after[key] === input[key])) return projectTools(after);
    }
  } catch (error) {
    if (isGatewayConfigConflictError(error)) throw new Error("OpenClaw configuration changed. Refresh before editing.");
  }
  throw new Error("OpenClaw could not confirm the tool settings. Refresh before retrying.");
}
