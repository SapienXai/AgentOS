import { NextResponse } from "next/server";
import { z } from "zod";

import {
  createManagedSurfaceAccount,
  disconnectWorkspaceChannel,
  deleteWorkspaceChannelEverywhere,
  upsertWorkspaceChannel
} from "@/lib/agentos/control-plane";
import { hydrateMissionControlChannels } from "@/lib/openclaw/application/mission-control/channel-hydration";
import type {
  MissionControlSurfaceProvider,
  WorkspaceChannelGroupAssignment
} from "@/lib/agentos/contracts";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";
import {
  formatGatewayConfigRateLimitMessage,
  isGatewayConfigRateLimitMessage
} from "@/lib/openclaw/gateway-config-errors";
import { createTimingCollector, formatTimingSummary, measureTiming } from "@/lib/openclaw/timing";
import { redactErrorMessage, redactSecrets } from "@/lib/security/redaction";
import { requireAgentOsOpenClawPreflight } from "@/lib/security/agentos-openclaw-request";
import { requireAgentOsProductPermission } from "@/lib/security/agentos-product-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const groupAssignmentSchema = z.object({
  chatId: z.string().min(1),
  agentId: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  enabled: z.boolean().optional()
});

const createChannelSchema = z.object({
  channelId: z.string().optional(),
  type: z.string().min(1),
  name: z.string().min(1),
  workspacePath: z.string().min(1),
  config: z.record(z.string(), z.any()).optional(),
  token: z.string().optional(),
  botToken: z.string().optional(),
  appToken: z.string().optional(),
  webhookUrl: z.string().optional(),
  primaryAgentId: z.string().nullable().optional(),
  agentId: z.string().nullable().optional(),
  groupAssignments: z.array(groupAssignmentSchema).optional()
});

const deleteChannelSchema = z.object({
  channelId: z.string().min(1),
  scope: z.enum(["workspace", "global"]).optional()
});

export async function GET(_request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const permission = await requireAgentOsProductPermission(_request, "runtime.use");
  if ("response" in permission) return permission.response;

  const { workspaceId } = await context.params;
  const {
    channelRegistry: registry,
    channelAccounts,
    surfaceRuntime,
    surfaceDrift
  } = await hydrateMissionControlChannels("refresh", { workspaceId });
  const channels = registry.channels.filter((channel) =>
    channel.workspaces.some((binding) => binding.workspaceId === workspaceId)
  );

  return NextResponse.json(redactSecrets({
    workspaceId,
    channels,
    channelAccounts,
    surfaceRuntime,
    surfaceDrift
  }));
}

export async function POST(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const permission = await requireAgentOsProductPermission(request, "gateway.manage");
  if ("response" in permission) return permission.response;

  const timings = createTimingCollector("workspace-surface-provision");

  try {
    const { workspaceId } = await context.params;
    const input = await measureTiming(timings, "request.parse", async () =>
      createChannelSchema.parse(await request.json())
    );
    const channelId = input.channelId?.trim();
    const primaryAgentId = input.primaryAgentId?.trim() || null;
    const workspacePath = input.workspacePath.trim();
    const agentIds = input.agentId ? [input.agentId.trim()] : [];
    const groupAssignments = normalizeGroupAssignments(input.groupAssignments ?? []);

    if (!channelId) {
      let commandOptions: OpenClawCommandOptions | undefined;
      if (isNativeManagedChatProvider(input.type)) {
        const authorization = await resolveNativeChannelProvisionOptions(request, workspaceId, input.type);
        if ("response" in authorization) return authorization.response;
        commandOptions = authorization.commandOptions;
      }
      const created = await measureTiming(timings, "channel.account.create", () =>
        createManagedSurfaceAccount(
          {
            provider: input.type as MissionControlSurfaceProvider,
            name: input.name,
            config: input.config,
            token: input.token,
            botToken: input.botToken,
            appToken: input.appToken,
            webhookUrl: input.webhookUrl,
            commandOptions
          },
          timings
        )
      );

      const registry = await measureTiming(timings, "channel.registry.upsert", () =>
        upsertWorkspaceChannel(
          {
            workspaceId,
            workspacePath,
            channelId: created.id,
            type: input.type,
            name: input.name,
            primaryAgentId,
            agentIds,
            groupAssignments
          },
          timings
        )
      );

      const summary = timings.summary();
      console.info(formatTimingSummary(summary));

      return NextResponse.json(redactSecrets({
        account: created,
        registry,
        timings: summary
      }));
    }

    const registry = await measureTiming(timings, "channel.registry.upsert", () =>
      upsertWorkspaceChannel(
        {
          workspaceId,
          workspacePath,
          channelId,
          type: input.type,
          name: input.name,
          primaryAgentId,
          agentIds,
          groupAssignments
        },
        timings
      )
    );

    const summary = timings.summary();
    console.info(formatTimingSummary(summary));

    return NextResponse.json(redactSecrets({
      registry,
      timings: summary
    }));
  } catch (error) {
    const summary = timings.summary();
    console.info(formatTimingSummary(summary));

    return NextResponse.json(
      {
        error: formatChannelMutationError(error, "Unable to create channel.", "integration provisioning"),
        timings: summary
      },
      { status: 400 }
    );
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const permission = await requireAgentOsProductPermission(request, "gateway.manage");
  if ("response" in permission) return permission.response;

  const timings = createTimingCollector("workspace-surface-delete");

  try {
    const { workspaceId } = await context.params;
    const input = await measureTiming(timings, "request.parse", async () =>
      deleteChannelSchema.parse(await request.json())
    );
    const registry = await measureTiming(timings, "channel.delete", () =>
      input.scope === "global"
        ? deleteWorkspaceChannelEverywhere(
            {
              channelId: input.channelId
            },
            timings
          )
        : disconnectWorkspaceChannel(
            {
              workspaceId,
              channelId: input.channelId
            },
            timings
          )
    );

    const summary = timings.summary();
    console.info(formatTimingSummary(summary));

    return NextResponse.json(redactSecrets({
      registry,
      timings: summary
    }));
  } catch (error) {
    const summary = timings.summary();
    console.info(formatTimingSummary(summary));

    return NextResponse.json(
      {
        error: formatChannelMutationError(error, "Unable to delete channel.", "integration deletion"),
        timings: summary
      },
      { status: 400 }
    );
  }
}

function normalizeGroupAssignments(assignments: Array<z.infer<typeof groupAssignmentSchema>>): WorkspaceChannelGroupAssignment[] {
  return assignments.map((assignment) => ({
    chatId: assignment.chatId,
    agentId: assignment.agentId ?? null,
    title: assignment.title ?? null,
    enabled: assignment.enabled !== false
  }));
}

function formatChannelMutationError(error: unknown, fallback: string, actionLabel: string) {
  const message = redactErrorMessage(error, fallback);
  return isGatewayConfigRateLimitMessage(message)
    ? formatGatewayConfigRateLimitMessage(message, actionLabel)
    : message;
}

function isNativeManagedChatProvider(provider: string): provider is "telegram" | "discord" | "slack" | "googlechat" {
  return provider === "telegram" || provider === "discord" || provider === "slack" || provider === "googlechat";
}

async function resolveNativeChannelProvisionOptions(request: Request, workspaceId: string, provider: string) {
  return requireAgentOsOpenClawPreflight(request, {
    operation: "workspace-surface-provision",
    method: "channels.add",
    params: { provider, workspaceId },
    targetKind: "workspace-channel",
    targetId: `${workspaceId}:${provider}`,
    securityClass: "privileged-mutation",
    executionPath: "gateway-or-verified-cli",
    productPermission: "gateway.manage"
  });
}
