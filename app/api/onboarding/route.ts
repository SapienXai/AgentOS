import { claimNativeUpdateRunAdmission } from "@/lib/openclaw/application/native-doctor-service";
import { resolveGatewayRuntimeIdentity } from "@/lib/openclaw/lifecycle/runtime-discovery";
import { getOwnerRuntimeReview, isLocalOpenClawService, withReviewedOpenClawPackage } from "@/lib/openclaw/application/owner-runtime-review";
import { isOwnerRuntimeVersion } from "@/lib/openclaw/upstream/release-discovery";
import { listOwnerNpmReleases, readLatestOwnerNpmRelease, verifyOwnerNpmRelease } from "@/lib/openclaw/upstream/owner-npm-release";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { NextResponse } from "next/server";
import { z } from "zod";

import { formatOpenClawCommand, parseOpenClawVersion, resetOpenClawBinCache, resolveOpenClawBin } from "@/lib/openclaw/cli";
import { createDefaultOpenClawBinarySelection, writeOpenClawBinarySelection } from "@/lib/openclaw/binary-selection";
import {
  probeLocalGatewayConfiguration,
  probeLocalGatewayRegistration,
  probeLocalGatewayStatus,
  resolveLocalGatewayConfigPath
} from "@/lib/openclaw/client/local-gateway-probe";
import { resolveLatestPendingDeviceRequestId } from "@/lib/openclaw/client/native-ws-gateway-protocol";
import { settleAgentConfigFromStateFile } from "@/lib/openclaw/state/agent-config-payload";
import { openClawStateRootPath } from "@/lib/openclaw/state/paths";
import { inspectOpenClawRuntimeState } from "@/lib/openclaw/state/runtime-state";
import { isOpenClawSystemReady } from "@/lib/openclaw/readiness";
import {
  OPENCLAW_INSTALL_DOCS_URL,
  buildOpenClawSpawnEnv,
  buildVerifiedOpenClawNpmEnv,
  buildOpenClawPathSetupSummary,
  ensureOpenClawLocalBinOnPath,
  getOpenClawInstallCommand,
  getOpenClawLocalPrefixBinPath,
  repairOpenClawWindowsNpmShims,
  resolveOpenClawSpawnInvocation
} from "@/lib/openclaw/install";
import {
  buildOpenClawDowngradeConfigBlockerManualCommand,
  isOpenClawDowngradeConfigBlocker,
  resolveOpenClawDowngradeBlockerRestoreVersion
} from "@/lib/openclaw/update-recovery";
import {
  clearMissionControlCaches,
  getMissionControlSnapshot,
  touchOpenClawRuntimeStateAccess
} from "@/lib/agentos/control-plane";
import {
  type GatewayAuthSetupIssueKind,
  repairGatewayAuthForModelSetupSnapshot,
  resolveGatewayAuthSetupIssueFromGatewayStatus,
  resolveGatewayAuthSetupIssueFromSnapshot
} from "@/lib/openclaw/model-setup-recovery";
import {
  repairGatewayNativeDeviceAccess,
  saveGatewayNativeAuthCredential
} from "@/lib/openclaw/application/settings-service";
import { redactErrorMessage, redactSecrets } from "@/lib/security/redaction";
import { isRailwayManagedRuntime } from "@/lib/openclaw/deployment-runtime";
import { getOpenClawLifecycleService } from "@/lib/openclaw/lifecycle/service";
import type {
  MissionControlSnapshot,
  OpenClawOnboardingPhase,
  OpenClawOnboardingStreamEvent
} from "@/lib/agentos/contracts";
import { requireAgentOsProductPermission, requireOwnerProductPermission } from "@/lib/security/agentos-product-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const onboardingSchema = z.object({
  intent: z.enum(["auto", "install", "prepare", "start"]),
  installConfirmation: z.string().uuid().optional(),
  installVersion: z.string().refine(isOwnerRuntimeVersion).optional(),
  installRiskAccepted: z.literal(true).optional()
});

const docsUrl = OPENCLAW_INSTALL_DOCS_URL;
const commandTimeoutMs = 10 * 60 * 1000;
const cliPostInstallResolveTimeoutMs = 30_000;
const cliPostInstallResolveIntervalMs = 500;
const gatewayStatusTimeoutMs = 3_000;
const fastStartReadyTimeoutMs = 240_000;
const initialGatewayStartSettleTimeoutMs = 45_000;
const readyTimeoutMs = 180_000;
const postAuthRepairReadyTimeoutMs = 180_000;
const readyPollIntervalMs = 250;
const readySnapshotIntervalMs = 2_000;
const readyStatusIntervalMs = 5_000;

type CommandResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  errorMessage?: string;
};

const installConfirmations = new Map<string, { id: string; version: string; fingerprint: string; expires: number }>();
const defaultOnboardingVersion = "2026.12.8";

export async function GET(request: Request) {
  const permission = await requireAgentOsProductPermission(request, "lifecycle.manage");
  if ("response" in permission) return permission.response;
  if (!requireOwnerProductPermission(permission.actor, "lifecycle.manage") || !isLocalOpenClawService(resolveGatewayRuntimeIdentity())) {
    return NextResponse.json({ error: "The local installation owner can install OpenClaw." }, { status: 403 });
  }
  const query = new URL(request.url).searchParams;
  const selected = query.get("target");
  if (selected !== null && !isOwnerRuntimeVersion(selected)) {
    return NextResponse.json({ error: "Choose an exact official OpenClaw npm version." }, { status: 400 });
  }
  if (query.get("discover") === "versions" && selected === null) {
    const [latest, recent] = await Promise.all([
      readLatestOwnerNpmRelease().catch(() => null),
      listOwnerNpmReleases(false).catch((): string[] => [])
    ]);
    if (!latest) return NextResponse.json({ error: "An official stable OpenClaw package could not be verified." }, { status: 503 });
    const defaultAvailable = latest === defaultOnboardingVersion || recent.includes(defaultOnboardingVersion) ||
      Boolean(await verifyOwnerNpmRelease(defaultOnboardingVersion).catch(() => null));
    const defaultVersion = defaultAvailable ? defaultOnboardingVersion : latest;
    const versions = [...new Set([defaultVersion, latest, ...recent])];
    return NextResponse.json({ version: latest, defaultVersion, versions }, { headers: { "Cache-Control": "no-store" } });
  }
  const version = selected ?? await readLatestOwnerNpmRelease().catch(() => null);
  if (!version) return NextResponse.json({ error: "An official stable OpenClaw package could not be verified." }, { status: 503 });
  if (query.get("discover") === "1") {
    return NextResponse.json({ version }, { headers: { "Cache-Control": "no-store" } });
  }
  const review = await getOwnerRuntimeReview(version, query.get("probe") === "1");
  let confirmation: string | null = null;
  let expiresAt: number | null = null;
  if (review.fingerprint) {
    for (const [actor, entry] of installConfirmations) {
      if (entry.expires <= Date.now() || installConfirmations.size >= 32) installConfirmations.delete(actor);
    }
    confirmation = randomUUID();
    expiresAt = Date.now() + 2 * 60_000;
    installConfirmations.set(permission.actor.actorId, {
      id: confirmation, version, fingerprint: review.fingerprint, expires: expiresAt
    });
  }
  return NextResponse.json({ version, review, confirmation, expiresAt }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const permission = await requireAgentOsProductPermission(request, "lifecycle.manage");
  if ("response" in permission) return permission.response;
  let parsed: z.infer<typeof onboardingSchema>;
  try {
    parsed = onboardingSchema.parse(await request.json());
  } catch (error) {
    return NextResponse.json(
      {
        error: redactErrorMessage(error, "Onboarding intent is required.")
      },
      { status: 400 }
    );
  }

  const { intent, installConfirmation, installRiskAccepted, installVersion } = parsed;
  const stream = new TransformStream();
  const writer = stream.writable.getWriter();
  const encoder = new TextEncoder();
  let writeChain = Promise.resolve();
  let streamClosed = false;

  const send = (event: OpenClawOnboardingStreamEvent) => {
    const safeEvent = redactSecrets(event);
    if (streamClosed) {
      return Promise.resolve();
    }

    writeChain = writeChain
      .then(() => {
        if (streamClosed) {
          return;
        }

        return writer.write(encoder.encode(`${JSON.stringify(safeEvent)}\n`));
      })
      .catch(() => {});

    return writeChain;
  };

  const closeWriter = async () => {
    if (streamClosed) {
      return;
    }

    streamClosed = true;

    try {
      await writeChain;
    } catch {
      // Ignore late stream errors during shutdown.
    }

    try {
      await writer.close();
    } catch {
      // Ignore duplicate close attempts or a closed writer.
    }
  };

  void (async () => {
    let aggregatedStdout = "";
    let aggregatedStderr = "";
    let snapshot: MissionControlSnapshot | null = null;

    const appendOutput = (result: CommandResult) => {
      aggregatedStdout += result.stdout;
      aggregatedStderr += result.stderr;

      if (result.errorMessage) {
        aggregatedStderr = aggregatedStderr
          ? `${aggregatedStderr}\n${result.errorMessage}`
          : result.errorMessage;
      }
    };

    const fail = async (
      phase: OpenClawOnboardingPhase,
      message: string,
      options: {
        exitCode?: number | null;
        snapshot?: MissionControlSnapshot;
        manualCommand?: string;
        docsUrl?: string;
      } = {}
    ) => {
      await send({
        type: "done",
        ok: false,
        phase,
        message,
        exitCode: options.exitCode ?? null,
        stdout: aggregatedStdout,
        stderr: aggregatedStderr,
        snapshot: options.snapshot,
        manualCommand: options.manualCommand,
        docsUrl: options.docsUrl
      });
      await closeWriter();
    };

    const failGatewayCommand = async (
      phase: Extract<OpenClawOnboardingPhase, "installing-gateway" | "starting-gateway">,
      fallbackMessage: string,
      openClawBin: string,
      result: CommandResult,
      manualCommand: string
    ) => {
      const output = collectCommandOutput(result);

      if (!isOpenClawDowngradeConfigBlocker(output)) {
        await fail(phase, fallbackMessage, {
          exitCode: result.code,
          manualCommand
        });
        return;
      }

      const restoreVersion = resolveOpenClawDowngradeBlockerRestoreVersion(output);
      await fail(
        phase,
        restoreVersion
          ? `OpenClaw Gateway is blocked because the active CLI is older than config written by v${restoreVersion}. Restore v${restoreVersion} or reset/migrate the OpenClaw config before retrying setup.`
          : "OpenClaw Gateway is blocked because the active CLI is older than the installed Gateway config. Restore the newer OpenClaw version or reset/migrate the OpenClaw config before retrying setup.",
        {
          exitCode: result.code,
          manualCommand: buildOpenClawDowngradeConfigBlockerManualCommand(
            formatOpenClawCommand(openClawBin, []),
            restoreVersion
          )
        }
      );
    };

    const loadSnapshot = async (force = false): Promise<MissionControlSnapshot> => {
      if (force || !snapshot) {
        snapshot = force
          ? await getMissionControlSnapshot({ force: true, loadProfile: "system" })
          : await getMissionControlSnapshot();
      }

      return snapshot as MissionControlSnapshot;
    };

    try {
      if (isRailwayManagedRuntime()) {
        const managedSnapshot = await loadSnapshot(true);

        if (!isOpenClawReady(managedSnapshot)) {
          await fail(
            "verifying",
            "OpenClaw Gateway is managed by this Railway deployment and is not ready yet. AgentOS did not run gateway install, start, or restart. Wait for the deployment health check to recover, then retry.",
            { snapshot: managedSnapshot }
          );
          return;
        }

        await send({
          type: "done",
          ok: true,
          phase: "ready",
          message: "OpenClaw Gateway is ready and managed by Railway. Continue to model setup.",
          exitCode: 0,
          stdout: "AgentOS verified the Railway-managed OpenClaw Gateway without changing its process lifecycle.\n",
          stderr: "",
          snapshot: managedSnapshot
        });
        await closeWriter();
        return;
      }

      await send({
        type: "status",
        phase: intent === "install"
          ? "detecting"
          : intent === "prepare"
            ? "installing-gateway"
            : intent === "start"
              ? "starting-gateway"
              : "detecting",
        message: intent === "install"
          ? "Checking OpenClaw CLI..."
          : intent === "prepare"
            ? "Checking Gateway registration and configuration..."
            : intent === "start"
              ? "Checking Gateway runtime..."
              : "Checking OpenClaw system status..."
      });

      let resolveErrorMessage: string | null = null;
      let openClawBin = await resolveOpenClawBin().catch((error) => {
        resolveErrorMessage = redactErrorMessage(error, "OpenClaw CLI could not be resolved.");
        return null;
      });

      if (!openClawBin && process.platform === "win32") {
        const repairedBin = await repairOpenClawWindowsNpmShims().catch(() => null);
        if (repairedBin) {
          resetOpenClawBinCache();
          openClawBin = await resolveOpenClawBin().catch(() => null);
          if (openClawBin) {
            await send({
              type: "log",
              stream: "stdout",
              text: "Recovered the installed OpenClaw Windows command shim.\n"
            });
          }
        }
      }

      if (openClawBin && intent === "install") {
        await fail("installing-cli", "OpenClaw is already installed. Continue with the existing installation.", { snapshot: await loadSnapshot(true) });
        return;
      }

      if (!openClawBin) {
        const approval = installConfirmations.get(permission.actor.actorId);
        if (intent !== "install" || installRiskAccepted !== true || !requireOwnerProductPermission(permission.actor, "lifecycle.manage") ||
            !approval || approval.id !== installConfirmation || approval.version !== installVersion || approval.expires <= Date.now()) {
          await fail("installing-cli", "Review and confirm the exact OpenClaw release before installing.", { snapshot: await loadSnapshot(), docsUrl });
          return;
        }
        const releaseAdmission = claimNativeUpdateRunAdmission();
        if (!releaseAdmission || !isLocalOpenClawService(resolveGatewayRuntimeIdentity())) {
          releaseAdmission?.();
          await fail("installing-cli", "OpenClaw is managed elsewhere or a lifecycle operation is already running.", { docsUrl });
          return;
        }
        installConfirmations.delete(permission.actor.actorId);
        await send({
          type: "status",
          phase: "installing-cli",
          message: `Verifying the OpenClaw v${approval.version} download…`
        });
        const installedOpenClawBin = await withReviewedOpenClawPackage(approval.version, approval.fingerprint, async (npmConfig, archiveSpec) => {
          const owner = await requireAgentOsProductPermission(request, "lifecycle.manage");
          if ("response" in owner || owner.actor.actorId !== permission.actor.actorId ||
              !requireOwnerProductPermission(owner.actor, "lifecycle.manage") ||
              !isLocalOpenClawService(resolveGatewayRuntimeIdentity())) {
            throw new Error("The installation owner must still be signed in when installation starts.");
          }
          resetOpenClawBinCache();
          if (await resolveOpenClawBin().catch(() => null)) throw new Error("OpenClaw was installed during the review. Check its current status before proceeding.");
          return installOpenClawCli(send, appendOutput, getOpenClawInstallCommand(approval.version, archiveSpec), approval.version, npmConfig);
        }).catch(async (error) => {
          await fail("installing-cli", redactErrorMessage(error, "The OpenClaw install could not be verified. Refresh the release and try again."), { docsUrl });
          return null;
        }).finally(releaseAdmission);
        if (streamClosed) return;
        if (!installedOpenClawBin) {
          const currentSnapshot = await loadSnapshot();

          aggregatedStderr = resolveErrorMessage
            ? aggregatedStderr
              ? `${resolveErrorMessage}\n${aggregatedStderr}`
              : resolveErrorMessage
            : aggregatedStderr;

          await fail("installing-cli", "OpenClaw CLI installation failed.", {
            snapshot: currentSnapshot,
            docsUrl
          });
          return;
        }

        openClawBin = installedOpenClawBin;
      }

      if (intent === "install") {
        await send({
          type: "done",
          ok: true,
          phase: "installing-cli",
          message: `OpenClaw v${installVersion} is installed. Preparing the Gateway next.`,
          installedVersion: installVersion,
          exitCode: 0,
          stdout: aggregatedStdout,
          stderr: aggregatedStderr
        });
        await closeWriter();
        return;
      }

      const runtimeState = await inspectOpenClawRuntimeState(openClawStateRootPath, [], { touch: true });
      if (!runtimeState.stateWritable) {
        const detail = runtimeState.issues[0] || `OpenClaw state root is not writable: ${openClawStateRootPath}`;
        aggregatedStderr = appendLine(aggregatedStderr, detail);
        await fail(
          "verifying",
          "OpenClaw is installed, but AgentOS cannot write to its runtime state. Start AgentOS outside the sandbox or grant this process write access to ~/.openclaw, then retry System Setup. OpenClaw does not need to be reinstalled."
        );
        return;
      }

      if (intent === "start") {
        if (await needsWindowsGatewayHiddenLauncherMigration(send)) {
          await send({
            type: "status",
            phase: "starting-gateway",
            message: "Preparing the Windows Gateway launcher..."
          });
          const migrationResult = await runCommand(
            openClawBin,
            ["gateway", "install", "--force", "--json"],
            send
          );
          appendOutput(migrationResult);
          if (migrationResult.errorMessage || migrationResult.timedOut || migrationResult.code !== 0) {
            await failGatewayCommand(
              "starting-gateway",
              "Gateway launcher preparation failed.",
              openClawBin,
              migrationResult,
              formatOpenClawCommand(openClawBin, ["gateway", "install", "--force", "--json"])
            );
            return;
          }
        }

        await send({
          type: "status",
          phase: "verifying",
          message: "Waiting for the Gateway service to finish starting..."
        });

        let localGatewayStatus = await probeLocalGatewayStatus().catch(() => null);
        const initialGatewayStatus = localGatewayStatus?.rpc?.ok
          ? null
          : await readGatewayStatus(openClawBin).catch(() => null);

        if (localGatewayStatus?.rpc?.ok !== true && !isGatewayServiceStopped(initialGatewayStatus)) {
          localGatewayStatus = await waitForLocalGatewayReady(initialGatewayStartSettleTimeoutMs);
        }

        if (localGatewayStatus?.rpc?.ok !== true) {
          await send({
            type: "status",
            phase: "starting-gateway",
            message: "Applying Gateway configuration and restarting the service..."
          });

          const restartResult = await restartGatewayForOnboarding(openClawBin, send, {
            timeoutMs: 30_000
          });
          appendOutput(restartResult);

          if (restartResult.errorMessage || restartResult.timedOut || restartResult.code !== 0) {
            await failGatewayCommand(
              "starting-gateway",
              "Gateway failed to start.",
              openClawBin,
              restartResult,
              formatOpenClawCommand(openClawBin, ["gateway", "restart", "--force", "--json"])
            );
            return;
          }

          await send({
            type: "status",
            phase: "verifying",
            message: "Waiting for Gateway readiness..."
          });
          localGatewayStatus = await waitForLocalGatewayReady();
        }

        if (localGatewayStatus?.rpc?.ok !== true) {
          const authoritativeStatus = await readGatewayStatus(openClawBin).catch(() => null);
          if (authoritativeStatus?.rpc?.ok) {
            localGatewayStatus = authoritativeStatus;
          }
        }

        const readyRuntimeState = await inspectOpenClawRuntimeState(openClawStateRootPath, [], { touch: true });
        if (!localGatewayStatus?.rpc?.ok || !readyRuntimeState.stateWritable) {
          await fail("verifying", "OpenClaw Gateway did not become ready in time.", {
            manualCommand: formatOpenClawCommand(openClawBin, ["gateway", "status", "--json"])
          });
          return;
        }

        await send({
          type: "done",
          ok: true,
          phase: "ready",
          message: "OpenClaw Gateway is ready. Continue to model setup.",
          exitCode: 0,
          stdout: aggregatedStdout,
          stderr: aggregatedStderr
        });
        await closeWriter();
        return;
      }

      if (intent === "prepare") {
        const [registrationProbe, configReady] = await Promise.all([
          probeLocalGatewayRegistration().catch(() => false),
          probeLocalGatewayConfiguration()
        ]);
        let gatewayRegistered = registrationProbe === true;

        if (!gatewayRegistered) {
          const registrationStatus = await readGatewayStatus(openClawBin).catch(() => null);
          gatewayRegistered = registrationStatus?.service?.loaded === true;
        }

        if (!configReady) {
          try {
            const tokenSyncResult = await syncGatewayAuthTokenBeforeFirstStart(openClawBin, send);
            appendGatewayAuthSyncOutput(tokenSyncResult, appendOutput);
          } catch (error) {
            const message = redactErrorMessage(error, "Gateway configuration failed.");
            aggregatedStderr = appendLine(aggregatedStderr, message);
            await fail("installing-gateway", message, {
              manualCommand: formatOpenClawCommand(openClawBin, ["gateway", "status", "--json"])
            });
            return;
          }
        }

        if (!gatewayRegistered) {
          await send({
            type: "status",
            phase: "installing-gateway",
            message: "Registering the local Gateway service..."
          });
          const gatewayInstallResult = await runCommand(
            openClawBin,
            ["gateway", "install", "--json"],
            send
          );
          appendOutput(gatewayInstallResult);
          if (gatewayInstallResult.errorMessage || gatewayInstallResult.timedOut || gatewayInstallResult.code !== 0) {
            const statusAfterInstall = await readGatewayStatus(openClawBin).catch(() => null);
            if (statusAfterInstall?.service?.loaded !== true) {
              await failGatewayCommand(
                "installing-gateway",
                "Gateway installation failed.",
                openClawBin,
                gatewayInstallResult,
                formatOpenClawCommand(openClawBin, ["gateway", "install", "--json"])
              );
              return;
            }
          }
        }

        await send({
          type: "done",
          ok: true,
          phase: "installing-gateway",
          message: "Local Gateway is registered and configured. Start OpenClaw to bring it online.",
          exitCode: 0,
          stdout: aggregatedStdout,
          stderr: aggregatedStderr
        });
        await closeWriter();
        return;
      }

      let gatewayStatus = await readGatewayStatus(openClawBin);

      if (await needsWindowsGatewayHiddenLauncherMigration(send)) {
        await send({
          type: "status",
          phase: "installing-gateway",
          message: "Updating the Windows gateway task to run without console windows..."
        });

        const gatewayInstallResult = await runCommand(
          openClawBin,
          ["gateway", "install", "--force", "--json"],
          send
        );
        appendOutput(gatewayInstallResult);

        if (gatewayInstallResult.errorMessage || gatewayInstallResult.timedOut || gatewayInstallResult.code !== 0) {
          await failGatewayCommand(
            "installing-gateway",
            "Gateway installation failed.",
            openClawBin,
            gatewayInstallResult,
            formatOpenClawCommand(openClawBin, ["gateway", "install", "--force", "--json"])
          );
          return;
        }

        gatewayStatus = await readGatewayStatus(openClawBin).catch(() => gatewayStatus);
      }

      if (!gatewayStatus?.rpc?.ok && gatewayStatus && (await needsGatewayRegistrationRepair(gatewayStatus))) {
        await send({
          type: "status",
          phase: "installing-gateway",
          message: "Repairing the gateway registration..."
        });

        const gatewayInstallResult = await runCommand(
          openClawBin,
          ["gateway", "install", "--force", "--json"],
          send
        );
        appendOutput(gatewayInstallResult);

        if (gatewayInstallResult.errorMessage || gatewayInstallResult.timedOut || gatewayInstallResult.code !== 0) {
          await failGatewayCommand(
            "installing-gateway",
            "Gateway installation failed.",
            openClawBin,
            gatewayInstallResult,
            formatOpenClawCommand(openClawBin, ["gateway", "install", "--force", "--json"])
          );
          return;
        }
      }

      if (!gatewayStatus?.rpc?.ok) {
        if (needsGatewayBootstrapConfigRepair(gatewayStatus)) {
          try {
            const tokenSyncResult = await syncGatewayAuthTokenBeforeFirstStart(openClawBin, send);
            appendGatewayAuthSyncOutput(tokenSyncResult, appendOutput);
            aggregatedStdout = appendLine(
              aggregatedStdout,
              "AgentOS prepared Gateway local mode and token auth before first Gateway start."
            );
            gatewayStatus = await readGatewayStatus(openClawBin).catch(() => gatewayStatus);
          } catch (error) {
            const recoveryMessage = redactErrorMessage(
              error,
              "AgentOS could not prepare Gateway local mode and token auth before first Gateway start."
            );
            aggregatedStderr = appendLine(aggregatedStderr, recoveryMessage);
            await fail("starting-gateway", recoveryMessage, {
              snapshot: await loadSnapshot(true).catch(() => undefined),
              manualCommand: `${formatOpenClawCommand(openClawBin, ["config", "set", "gateway.mode", "local"])} && ${formatOpenClawCommand(openClawBin, ["gateway", "restart", "--force", "--json"])}`
            });
            return;
          }
        }

        await send({
          type: "status",
          phase: "starting-gateway",
          message: "Starting the local gateway service..."
        });

        let gatewayStartResult = await startGatewayForOnboarding(openClawBin, send);
        appendOutput(gatewayStartResult);
        const gatewayStartPayload = parseGatewayCommandPayload(gatewayStartResult.stdout);
        const gatewayReportedNotLoaded = gatewayStartPayload?.result === "not-loaded";

        if (
          gatewayStartResult.errorMessage ||
          gatewayStartResult.timedOut ||
          gatewayStartResult.code !== 0 ||
          gatewayReportedNotLoaded
        ) {
          if (!gatewayStatus?.service?.loaded || gatewayReportedNotLoaded) {
            await send({
              type: "status",
              phase: "installing-gateway",
              message: "Gateway service is not loaded. Installing it, then retrying start..."
            });

            const gatewayInstallResult = await runCommand(
              openClawBin,
              ["gateway", "install", "--json"],
              send
            );
            appendOutput(gatewayInstallResult);
            const gatewayInstallPayload = parseGatewayCommandPayload(gatewayInstallResult.stdout);

            if (gatewayInstallResult.errorMessage || gatewayInstallResult.timedOut || gatewayInstallResult.code !== 0) {
              await failGatewayCommand(
                "installing-gateway",
                "Gateway installation failed.",
                openClawBin,
                gatewayInstallResult,
                formatOpenClawCommand(openClawBin, ["gateway", "install", "--json"])
              );
              return;
            }

            if (gatewayInstallNeedsAgentOsTokenSync(gatewayInstallPayload)) {
              try {
                const tokenSyncResult = await syncGatewayAuthTokenBeforeFirstStart(openClawBin, send);
                appendGatewayAuthSyncOutput(tokenSyncResult, appendOutput);
                aggregatedStdout = appendLine(
                  aggregatedStdout,
                  "AgentOS aligned Gateway local mode and token auth before first Gateway start."
                );
              } catch (error) {
                const recoveryMessage = redactErrorMessage(
                  error,
                  "AgentOS could not align Gateway local mode and token auth before first Gateway start."
                );
                aggregatedStderr = appendLine(aggregatedStderr, recoveryMessage);
                await fail("installing-gateway", recoveryMessage, {
                  manualCommand: formatOpenClawCommand(openClawBin, ["gateway", "status", "--json"])
                });
                return;
              }
            }

            await send({
              type: "status",
              phase: "starting-gateway",
              message: "Starting the local gateway service after installation..."
            });

            // gateway install already starts its registered service. Running a
            // second CLI start on Windows can invoke OpenClaw's restart handoff
            // and briefly expose its helper console.
            gatewayStartResult = {
              code: 0,
              stdout: "Gateway service installation requested its initial start.\n",
              stderr: "",
              timedOut: false
            };
            appendOutput(gatewayStartResult);
          }

          if (gatewayStartResult.errorMessage || gatewayStartResult.timedOut || gatewayStartResult.code !== 0) {
            await failGatewayCommand(
              "starting-gateway",
              "Gateway failed to start.",
              openClawBin,
              gatewayStartResult,
              formatOpenClawCommand(openClawBin, ["gateway", "start", "--json"])
            );
            return;
          }
        }

        const postStartGatewayStatus = await readGatewayStatus(openClawBin).catch(() => gatewayStatus);
        gatewayStatus = postStartGatewayStatus;

        if (!gatewayStatus?.rpc?.ok && isGatewayServiceStopped(gatewayStatus)) {
          await send({
            type: "status",
            phase: "starting-gateway",
            message: "Gateway service is registered but stopped. Restarting it before readiness verification..."
          });

          const restartResult = await restartGatewayForOnboarding(openClawBin, send, {
            timeoutMs: 30_000
          });
          appendOutput(restartResult);

          if (restartResult.errorMessage || restartResult.timedOut || restartResult.code !== 0) {
            await fail("starting-gateway", "Gateway service is registered, but the process did not start.", {
              exitCode: restartResult.code,
              manualCommand: formatOpenClawCommand(openClawBin, ["gateway", "restart", "--force", "--json"])
            });
            return;
          }

          gatewayStatus = await readGatewayStatus(openClawBin).catch(() => postStartGatewayStatus);

          if (!gatewayStatus?.rpc?.ok && isGatewayServiceStopped(gatewayStatus)) {
            await fail("starting-gateway", "Gateway service is registered, but the process stayed stopped after restart.", {
              snapshot: await loadSnapshot(true).catch(() => undefined),
              manualCommand: formatOpenClawCommand(openClawBin, ["gateway", "status", "--json"])
            });
            return;
          }
        }

        if (!gatewayStatus?.rpc?.ok && needsGatewayBootstrapConfigRepair(gatewayStatus)) {
          await send({
            type: "status",
            phase: "installing-gateway",
            message: "Gateway service started without usable local config. Preparing Gateway auth, then restarting..."
          });

          try {
            const tokenSyncResult = await syncGatewayAuthTokenBeforeFirstStart(openClawBin, send);
            appendGatewayAuthSyncOutput(tokenSyncResult, appendOutput);
            aggregatedStdout = appendLine(
              aggregatedStdout,
              "AgentOS repaired missing Gateway local config after the first start attempt."
            );
          } catch (error) {
            const recoveryMessage = redactErrorMessage(
              error,
              "AgentOS could not repair missing Gateway local config after the first start attempt."
            );
            aggregatedStderr = appendLine(aggregatedStderr, recoveryMessage);
            await fail("starting-gateway", recoveryMessage, {
              snapshot: await loadSnapshot(true).catch(() => undefined),
              manualCommand: `${formatOpenClawCommand(openClawBin, ["config", "set", "gateway.mode", "local"])} && ${formatOpenClawCommand(openClawBin, ["gateway", "restart", "--force", "--json"])}`
            });
            return;
          }

          await send({
            type: "status",
            phase: "starting-gateway",
            message: "Restarting the local gateway service with AgentOS Gateway auth..."
          });

          const restartResult = await restartGatewayForOnboarding(openClawBin, send, {
            timeoutMs: 30_000
          });
          appendOutput(restartResult);

          if (restartResult.errorMessage || restartResult.timedOut || restartResult.code !== 0) {
            await fail("starting-gateway", "Gateway failed to restart after local config repair.", {
              exitCode: restartResult.code,
              manualCommand: formatOpenClawCommand(openClawBin, ["gateway", "restart", "--force", "--json"])
            });
            return;
          }

          gatewayStatus = await readGatewayStatus(openClawBin).catch(() => gatewayStatus);
        }
      }

      snapshot = await loadSnapshot(true);
      let repairedGatewayAuthKind: "gateway-token" | "device-access" | null = null;

      if (!isOpenClawReady(snapshot)) {
        try {
          const repairedGatewayMode = await repairGatewayModeIfNeeded(openClawBin, send, appendOutput);

          if (repairedGatewayMode) {
            snapshot = await loadSnapshot(true);
          }
        } catch (error) {
          const recoveryMessage = redactErrorMessage(error, "Gateway local mode repair failed during system setup.");
          aggregatedStderr = appendLine(aggregatedStderr, recoveryMessage);
          await fail("verifying", recoveryMessage, {
            snapshot,
            manualCommand: `${formatOpenClawCommand(openClawBin, ["config", "set", "gateway.mode", "local"])} && ${formatOpenClawCommand(openClawBin, ["gateway", "restart", "--force", "--json"])}`
          });
          return;
        }
      }

      if (!isOpenClawReady(snapshot)) {
        try {
          const latestGatewayStatus = await readGatewayStatusForAuthRepair(openClawBin, gatewayStatus);
          const repairedGatewayAuth = await repairGatewayAuthForSystemSetup(
            snapshot,
            send,
            latestGatewayStatus,
            openClawBin
          );

          if (repairedGatewayAuth) {
            repairedGatewayAuthKind = repairedGatewayAuth.kind;
            aggregatedStdout = appendLine(
              aggregatedStdout,
              repairedGatewayAuth.kind === "gateway-token"
                ? "AgentOS repaired local Gateway token auth for system setup."
                : "AgentOS repaired local Gateway device access for system setup."
            );
            clearMissionControlCaches();
            try {
              snapshot = await waitForReadySnapshotAfterGatewayAuthRepair(
                openClawBin,
                repairedGatewayAuth.kind,
                send,
                appendOutput
              );
            } catch (error) {
              aggregatedStderr = appendLine(
                aggregatedStderr,
                redactErrorMessage(error, "Gateway auth repair readiness wait failed.")
              );
              const fallbackSnapshot = await loadSnapshot(true).catch(() => null);
              if (fallbackSnapshot) {
                snapshot = fallbackSnapshot;
              }
            }
          }
        } catch (error) {
          const recoveryMessage = redactErrorMessage(error, "Gateway auth repair failed during system setup.");
          aggregatedStderr = appendLine(aggregatedStderr, recoveryMessage);
          await fail("verifying", recoveryMessage, {
            snapshot,
            manualCommand: formatOpenClawCommand(openClawBin, ["gateway", "status", "--json"])
          });
          return;
        }
      }

      if (!isOpenClawReady(snapshot)) {
        await send({
          type: "status",
          phase: "verifying",
          message: "Waiting for AgentOS to detect a live OpenClaw gateway..."
        });

        try {
          const verificationGatewayStatus = await readGatewayStatus(openClawBin).catch(() => gatewayStatus);
          snapshot = await waitForReadySnapshotWithGatewayAuthDetection(openClawBin, verificationGatewayStatus, {
            initialSnapshot: snapshot,
            onWaiting: async (message) => {
              await send({
                type: "status",
                phase: "verifying",
                message
              });
            }
          });
        } catch (error) {
          const gatewayStatusRetry = isGatewayAuthStatusIssueError(error)
            ? error.gatewayStatus
            : await readGatewayStatus(openClawBin);
          const gatewayModeBlocked = needsGatewayModeLocalRepair(gatewayStatusRetry);
          const latestSnapshot = await loadSnapshot(true).catch(() => snapshot);
          const snapshotGatewayAuthIssue = latestSnapshot
            ? resolveGatewayAuthSetupIssueFromSnapshot(latestSnapshot)
            : null;
          const gatewayAuthIssue =
            snapshotGatewayAuthIssue ?? resolveGatewayAuthSetupIssueFromGatewayStatus(gatewayStatusRetry);
          aggregatedStderr = appendLine(
            aggregatedStderr,
            redactErrorMessage(error, "Gateway verification failed.")
          );

          if (gatewayStatusRetry?.rpc?.error) {
            aggregatedStderr = appendLine(aggregatedStderr, gatewayStatusRetry.rpc.error);
          }

          if (!gatewayModeBlocked && gatewayAuthIssue && !repairedGatewayAuthKind && latestSnapshot) {
            try {
              const repairedGatewayAuth = await repairGatewayAuthForSystemSetup(
                latestSnapshot,
                send,
                gatewayStatusRetry,
                openClawBin
              );

              if (repairedGatewayAuth) {
                repairedGatewayAuthKind = repairedGatewayAuth.kind;
                aggregatedStdout = appendLine(
                  aggregatedStdout,
                  repairedGatewayAuth.kind === "gateway-token"
                    ? "AgentOS repaired local Gateway token auth during system setup verification."
                    : "AgentOS repaired local Gateway device access during system setup verification."
                );
                clearMissionControlCaches();
                snapshot = await waitForReadySnapshotAfterGatewayAuthRepair(
                  openClawBin,
                  repairedGatewayAuth.kind,
                  send,
                  appendOutput
                );
              }
            } catch (repairError) {
              aggregatedStderr = appendLine(
                aggregatedStderr,
                redactErrorMessage(repairError, "Gateway auth repair failed during system setup verification.")
              );
            }
          }

          if (!snapshot || !isOpenClawReady(snapshot)) {
            await fail(
              "verifying",
              gatewayModeBlocked
                ? "OpenClaw gateway needs local mode enabled before AgentOS can connect."
                : gatewayAuthIssue && repairedGatewayAuthKind
                  ? buildGatewayAuthRepairStillPendingMessage(repairedGatewayAuthKind, "system setup")
                  : gatewayAuthIssue
                    ? "OpenClaw Gateway auth changed while AgentOS was verifying system setup. AgentOS attempted automatic repair but OpenClaw did not become ready in time."
                    : "OpenClaw did not become ready in time.",
              {
                snapshot: latestSnapshot ?? snapshot ?? undefined,
                manualCommand: gatewayModeBlocked
                  ? `${formatOpenClawCommand(openClawBin, ["config", "set", "gateway.mode", "local"])} && ${formatOpenClawCommand(openClawBin, ["gateway", "restart", "--force", "--json"])}`
                  : formatOpenClawCommand(openClawBin, ["gateway", "status", "--json"])
              }
            );
            return;
          }
        }
      }

      try {
        await send({
          type: "status",
          phase: "verifying",
          message: "Verifying runtime state access..."
        });

        const runtimeAgentId = await resolveRuntimeAgentIdFromState();
        await touchOpenClawRuntimeStateAccess({
          agentId: runtimeAgentId
        });

        snapshot = await loadSnapshot();
      } catch (error) {
        aggregatedStderr = aggregatedStderr
          ? `${aggregatedStderr}\n${redactErrorMessage(error, "Runtime state verification failed.")}`
          : redactErrorMessage(error, "Runtime state verification failed.");

        await fail(
          "verifying",
          "OpenClaw is online, but AgentOS cannot write to the OpenClaw runtime state yet.",
          {
            snapshot: snapshot ?? (await loadSnapshot(true))
          }
        );
        return;
      }

      await send({
        type: "done",
        ok: true,
        phase: "ready",
        message: "OpenClaw system setup is ready. Continue to model setup.",
        exitCode: 0,
        stdout: aggregatedStdout,
        stderr: aggregatedStderr,
        snapshot
      });
      await closeWriter();
    } catch (error) {
      aggregatedStderr = aggregatedStderr
        ? `${aggregatedStderr}\n${redactErrorMessage(error, "Unexpected onboarding failure.")}`
        : redactErrorMessage(error, "Unexpected onboarding failure.");

      await fail("detecting", "OpenClaw onboarding failed unexpectedly.");
    }
  })();

  return new Response(stream.readable, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

async function runCommand(
  command: string,
  args: string[],
  send: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>,
  options: {
    timeoutMs?: number;
    streamOutput?: boolean;
    verifiedNpmConfig?: string;
  } = {}
): Promise<CommandResult> {
  const invocation = resolveOpenClawSpawnInvocation(command, args);
  const child = spawn(invocation.command, invocation.args, {
    cwd: process.cwd(),
    env: options.verifiedNpmConfig ? buildVerifiedOpenClawNpmEnv(options.verifiedNpmConfig, buildOpenClawSpawnEnv()) : buildOpenClawSpawnEnv(),
    windowsHide: true
  });

  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let resolved = false;

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, options.timeoutMs ?? commandTimeoutMs);

    const finish = (result: CommandResult) => {
      if (resolved) {
        return;
      }

      resolved = true;
      clearTimeout(timer);
      resolve(result);
    };

    child.stdout.on("data", (chunk: Buffer | string) => {
      const text = chunk.toString();
      stdout += text;
      if (options.streamOutput === false) {
        return;
      }
      void send({
        type: "log",
        stream: "stdout",
        text
      });
    });

    child.stderr.on("data", (chunk: Buffer | string) => {
      const text = chunk.toString();
      stderr += text;
      if (options.streamOutput === false) {
        return;
      }
      void send({
        type: "log",
        stream: "stderr",
        text
      });
    });

    child.on("error", (error) => {
      finish({
        code: null,
        stdout,
        stderr,
        timedOut,
        errorMessage: error.message
      });
    });

    child.on("close", (code) => {
      finish({
        code,
        stdout,
        stderr,
        timedOut,
        errorMessage: timedOut
          ? `Command exceeded ${Math.round((options.timeoutMs ?? commandTimeoutMs) / 1000)} seconds.`
          : undefined
      });
    });
  });
}

async function installOpenClawCli(
  send: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>,
  appendOutput: (result: CommandResult) => void,
  installCommand: string,
  version: string,
  verifiedNpmConfig: string
) {
  await send({
    type: "status",
    phase: "installing-cli",
    message: `Installing OpenClaw v${version}…`
  });

  const installResult = process.platform === "win32"
    ? await runCommand(resolveWindowsPowerShellExecutable(), [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        installCommand
      ], send, { verifiedNpmConfig })
    : await runCommand("bash", ["-c", installCommand], send, { verifiedNpmConfig });
  appendOutput(installResult);

  if (installResult.errorMessage || installResult.timedOut || installResult.code !== 0) {
    return null;
  }

  if (process.platform === "win32") {
    await writeOpenClawBinarySelection(createDefaultOpenClawBinarySelection());
  } else {
    await writeOpenClawBinarySelection({
      ...createDefaultOpenClawBinarySelection(),
      mode: "local-prefix",
      path: getOpenClawLocalPrefixBinPath(),
      resolvedPath: getOpenClawLocalPrefixBinPath(),
      label: "Local prefix",
      detail: getOpenClawLocalPrefixBinPath()
    });
  }
  resetOpenClawBinCache();

  if (process.platform === "win32") {
    await repairOpenClawWindowsNpmShims().catch(() => null);
  }

  if (process.platform !== "win32") {
    await send({
      type: "status",
      phase: "installing-cli",
      message: "Adding OpenClaw to the terminal PATH..."
    });

    try {
      const pathSetupResult = await ensureOpenClawLocalBinOnPath();
      const pathSetupSummary = buildOpenClawPathSetupSummary(pathSetupResult);

      appendOutput({
        code: 0,
        stdout: `${pathSetupSummary}\n`,
        stderr: pathSetupResult.warnings.length > 0 ? `${pathSetupResult.warnings.join("\n")}\n` : "",
        timedOut: false
      });

      await send({
        type: "log",
        stream: "stdout",
        text: `${pathSetupSummary}\n`
      });

      for (const warning of pathSetupResult.warnings) {
        await send({
          type: "log",
          stream: "stderr",
          text: `${warning}\n`
        });
      }
    } catch (error) {
      const message = redactErrorMessage(
        error,
        "OpenClaw installed, but AgentOS could not update the terminal PATH automatically."
      );
      appendOutput({ code: 0, stdout: "", stderr: `${message}\n`, timedOut: false });
      await send({ type: "log", stream: "stderr", text: `${message}\n` });
    }
  }

  await send({
    type: "status",
    phase: "installing-cli",
    message: "Finalizing the OpenClaw CLI installation..."
  });

  const binary = await waitForInstalledOpenClawBin();
  if (!binary) return null;
  const installed = await runCommand(binary, ["--version"], send, { timeoutMs: 10_000, streamOutput: false });
  if (installed.code !== 0 || parseOpenClawVersion(installed.stdout || installed.stderr) !== version) {
    throw new Error(`AgentOS could not verify OpenClaw v${version} after installation. Check the installed version before retrying setup.`);
  }
  return binary;
}

async function waitForInstalledOpenClawBin() {
  const deadline = Date.now() + cliPostInstallResolveTimeoutMs;

  while (true) {
    // On Windows the official installer can exit just before npm publishes the
    // command shim. Resolve it only after that final file operation completes,
    // rather than handing the next setup step a transient command path.
    resetOpenClawBinCache();

    if (process.platform === "win32") {
      await repairOpenClawWindowsNpmShims().catch(() => null);
    }

    try {
      return await resolveOpenClawBin();
    } catch {
      if (Date.now() >= deadline) {
        return null;
      }
    }

    await delay(cliPostInstallResolveIntervalMs);
  }
}

async function restartGatewayForOnboarding(
  openClawBin: string,
  send: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>,
  options: { timeoutMs?: number } = {}
): Promise<CommandResult> {
  void openClawBin;
  void send;
  void options;
  const result = await getOpenClawLifecycleService().restart();
  return {
    code: 0,
    stdout: `${result.message}\n`,
    stderr: "",
    timedOut: false
  } satisfies CommandResult;
}

async function startGatewayForOnboarding(
  openClawBin: string,
  send: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>
): Promise<CommandResult> {
  void openClawBin;
  void send;
  const result = await getOpenClawLifecycleService().start();
  return {
    code: 0,
    stdout: `${result.message}\n`,
    stderr: "",
    timedOut: false
  } satisfies CommandResult;
}

async function needsWindowsGatewayHiddenLauncherMigration(
  send: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>
) {
  if (process.platform !== "win32" || !(await probeLocalGatewayRegistration())) {
    return false;
  }

  const executable = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, "System32", "schtasks.exe")
    : "schtasks.exe";
  const taskName = process.env.OPENCLAW_WINDOWS_TASK_NAME?.trim() || "OpenClaw Gateway";
  const result = await runCommand(executable, ["/Query", "/TN", taskName, "/XML"], send, {
    timeoutMs: 5_000,
    streamOutput: false
  });

  if (result.errorMessage || result.timedOut || result.code !== 0) {
    return false;
  }

  return !/<Command>\s*[^<]*\.vbs\s*<\/Command>/i.test(result.stdout);
}

function resolveWindowsPowerShellExecutable() {
  return process.env.SystemRoot
    ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "powershell.exe";
}

async function syncGatewayAuthTokenBeforeFirstStart(
  openClawBin: string,
  send: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>,
  options: {
    phase?: OpenClawOnboardingPhase;
    message?: string;
  } = {}
) {
  await send({
    type: "status",
    phase: options.phase ?? "installing-gateway",
    message: options.message ?? "Preparing Gateway auth for AgentOS before first start..."
  });

  const token = randomBytes(32).toString("base64url");
  const configResult = await writeLocalGatewayBootstrapConfig(token);
  const gatewayModeResult: CommandResult = { code: 0, stdout: `${configResult}\n`, stderr: "", timedOut: false };
  const authModeResult: CommandResult = { code: 0, stdout: "gateway.auth.mode set to token.\n", stderr: "", timedOut: false };
  const tokenResult: CommandResult = { code: 0, stdout: "gateway.auth.token updated.\n", stderr: "", timedOut: false };

  await saveGatewayNativeAuthCredential({
    kind: "token",
    value: token
  });
  clearMissionControlCaches();

  return {
    gatewayModeResult,
    authModeResult,
    tokenResult
  };
}

function appendGatewayAuthSyncOutput(
  result: Awaited<ReturnType<typeof syncGatewayAuthTokenBeforeFirstStart>>,
  appendOutput: (result: CommandResult) => void
) {
  appendOutput(result.gatewayModeResult);
  appendOutput(result.authModeResult);
  appendOutput(result.tokenResult);
}

async function writeLocalGatewayBootstrapConfig(token: string) {
  const configPath = resolveLocalGatewayConfigPath();
  let config: Record<string, unknown> = {};

  try {
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      config = parsed as Record<string, unknown>;
    }
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? error.code : null;
    if (code !== "ENOENT") {
      throw new Error(`AgentOS could not read OpenClaw config at ${configPath}.`);
    }
  }

  const gateway = asRecord(config.gateway);
  const auth = asRecord(gateway.auth);
  const browser = asRecord(config.browser);
  const tools = asRecord(config.tools);
  const web = asRecord(tools.web);
  const webFetch = asRecord(web.fetch);
  const webSearch = asRecord(web.search);
  config.gateway = {
    ...gateway,
    mode: "local",
    auth: {
      ...auth,
      mode: "token",
      token
    }
  };
  config.browser = {
    ...browser,
    enabled: typeof browser.enabled === "boolean" ? browser.enabled : true,
    defaultProfile: typeof browser.defaultProfile === "string" ? browser.defaultProfile : "openclaw",
    ssrfPolicy: asRecord(browser.ssrfPolicy)
  };
  config.tools = {
    ...tools,
    web: {
      ...web,
      fetch: {
        ...webFetch,
        enabled: false
      },
      search: {
        ...webSearch,
        enabled: false
      }
    }
  };

  await mkdir(path.dirname(configPath), { recursive: true });
  const temporaryPath = `${configPath}.agentos-${randomBytes(8).toString("hex")}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  await rename(temporaryPath, configPath);
  return "Gateway local mode, token auth, and browser and web tool settings saved.";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

async function resolveRuntimeAgentIdFromState() {
  const agentConfig = await settleAgentConfigFromStateFile(openClawStateRootPath);

  if (agentConfig.status !== "fulfilled") {
    return null;
  }

  return agentConfig.value.find((agent) => typeof agent.id === "string" && agent.id.trim())?.id ?? null;
}

async function waitForReadySnapshot(
  gatewayStatus?: GatewayStatusPayload | null,
  options: {
    timeoutMs?: number;
    initialSnapshot?: MissionControlSnapshot | null;
    onWaiting?: (message: string) => Promise<void> | void;
  } = {}
) {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? readyTimeoutMs;
  const gatewayPort = gatewayStatus?.gateway?.port;
  let latestSnapshot: MissionControlSnapshot | null = options.initialSnapshot ?? null;
  let lastSnapshotAt = 0;
  let lastStatusAt = 0;

  const loadReadinessSnapshot = async () => {
    latestSnapshot = await getMissionControlSnapshot({ force: true, loadProfile: "system" });
    lastSnapshotAt = Date.now();

    if (isOpenClawReady(latestSnapshot)) {
      return latestSnapshot;
    }

    return null;
  };

  if ((await probeLocalGatewayStatus(gatewayPort))?.rpc?.ok) {
    if (latestSnapshot) {
      return latestSnapshot;
    }

    const readySnapshot = await loadReadinessSnapshot();

    return readySnapshot ?? latestSnapshot!;
  }

  while (Date.now() - startedAt < timeoutMs) {
    const localProbe = await probeLocalGatewayStatus(gatewayPort);
    if (localProbe?.rpc?.ok && latestSnapshot) {
      return latestSnapshot;
    }
    const gatewayCanServeReadiness =
      localProbe?.rpc?.ok === true ||
      (localProbe?.service?.loaded === true && localProbe.rpc?.ok === undefined);
    const shouldReloadSnapshot =
      gatewayCanServeReadiness &&
      (!latestSnapshot || Date.now() - lastSnapshotAt >= readySnapshotIntervalMs);

    if (shouldReloadSnapshot) {
      const readySnapshot = await loadReadinessSnapshot();

      if (readySnapshot) {
        return readySnapshot;
      }
    }

    if (options.onWaiting && Date.now() - lastStatusAt >= readyStatusIntervalMs) {
      lastStatusAt = Date.now();
      await options.onWaiting(buildReadyWaitStatusMessage(latestSnapshot, localProbe));
    }

    await delay(readyPollIntervalMs);
  }

  throw new Error(`Readiness check exceeded ${Math.round(timeoutMs / 1000)} seconds.`);
}

async function waitForLocalGatewayReady(timeoutMs = fastStartReadyTimeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let latestStatus: GatewayStatusPayload | null = null;

  while (Date.now() < deadline) {
    latestStatus = await probeLocalGatewayStatus().catch(() => latestStatus);
    if (latestStatus?.rpc?.ok) {
      return latestStatus;
    }
    await delay(readyPollIntervalMs);
  }

  return latestStatus;
}

async function waitForReadySnapshotWithGatewayAuthDetection(
  openClawBin: string,
  gatewayStatus: GatewayStatusPayload | null | undefined,
  options: {
    initialSnapshot?: MissionControlSnapshot | null;
    onWaiting?: (message: string) => Promise<void> | void;
  } = {}
) {
  const startedAt = Date.now();
  let latestGatewayStatus = gatewayStatus ?? null;
  let lastError: unknown = null;

  while (Date.now() - startedAt < readyTimeoutMs) {
    const remainingMs = readyTimeoutMs - (Date.now() - startedAt);

    try {
      return await waitForReadySnapshot(latestGatewayStatus, {
        initialSnapshot: options.initialSnapshot,
        timeoutMs: Math.min(Math.max(remainingMs, 1), readyStatusIntervalMs + 1_000),
        onWaiting: options.onWaiting
      });
    } catch (error) {
      lastError = error;
      latestGatewayStatus = await readGatewayStatus(openClawBin).catch(() => latestGatewayStatus);

      if (resolveGatewayAuthSetupIssueFromGatewayStatus(latestGatewayStatus)) {
        throw new GatewayAuthStatusIssueError(latestGatewayStatus, error);
      }
    }
  }

  throw new Error(
    `Readiness check exceeded ${Math.round(readyTimeoutMs / 1000)} seconds.${
      lastError instanceof Error ? ` Last probe: ${lastError.message}` : ""
    }`
  );
}

class GatewayAuthStatusIssueError extends Error {
  readonly gatewayStatus: GatewayStatusPayload | null;
  readonly originalError: unknown;

  constructor(gatewayStatus: GatewayStatusPayload | null, originalError: unknown) {
    super("OpenClaw Gateway auth requires repair before system setup readiness can continue.");
    this.name = "GatewayAuthStatusIssueError";
    this.gatewayStatus = gatewayStatus;
    this.originalError = originalError;
  }
}

function isGatewayAuthStatusIssueError(error: unknown): error is GatewayAuthStatusIssueError {
  return error instanceof GatewayAuthStatusIssueError;
}

function buildReadyWaitStatusMessage(
  snapshot: MissionControlSnapshot | null,
  localProbe: GatewayStatusPayload | null
) {
  if (snapshot?.diagnostics.rpcOk) {
    return "OpenClaw Gateway RPC is live. Verifying runtime state access...";
  }

  if (localProbe?.service?.loaded) {
    return "OpenClaw Gateway port is open. Waiting for authenticated RPC readiness...";
  }

  const transportLabel = snapshot?.diagnostics.transport?.statusLabel;

  if (transportLabel) {
    return `Waiting for OpenClaw Gateway to become ready (${transportLabel})...`;
  }

  return "Waiting for OpenClaw Gateway to become ready...";
}

function isOpenClawReady(snapshot: MissionControlSnapshot) {
  return isOpenClawSystemReady(snapshot);
}

async function repairGatewayModeIfNeeded(
  openClawBin: string,
  send: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>,
  appendOutput: (result: CommandResult) => void
) {
  const gatewayStatus = await readGatewayStatus(openClawBin);

  if (!needsGatewayModeLocalRepair(gatewayStatus)) {
    return false;
  }

  await send({
    type: "status",
    phase: "installing-gateway",
    message: "Configuring OpenClaw gateway for local AgentOS access..."
  });

  const setModeResult = await runCommand(openClawBin, ["config", "set", "gateway.mode", "local"], send);
  appendOutput(setModeResult);

  if (setModeResult.errorMessage || setModeResult.timedOut || setModeResult.code !== 0) {
    throw new Error("AgentOS could not set gateway.mode=local automatically.");
  }

  await send({
    type: "status",
    phase: "installing-gateway",
    message: "Restarting the local gateway service with gateway.mode=local..."
  });

  const restartResult = await restartGatewayForOnboarding(openClawBin, send);
  appendOutput(restartResult);

  if (restartResult.errorMessage || restartResult.timedOut || restartResult.code !== 0) {
    throw new Error("AgentOS updated gateway.mode, but the gateway restart failed.");
  }

  return true;
}

async function repairGatewayAuthForSystemSetup(
  snapshot: MissionControlSnapshot,
  send: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>,
  gatewayStatus?: GatewayStatusPayload | null,
  openClawBin?: string
) {
  const repairedFromSnapshot = await repairGatewayAuthForModelSetupSnapshot(snapshot, {
    operationLabel: "system setup readiness",
    onStatus: async (message) => {
      await send({
        type: "status",
        phase: "verifying",
        message
      });
    },
    repairGatewayAuth: async (kind) => {
      if (kind === "gateway-token") {
        return repairGatewayAuthKindForSystemSetup(kind, openClawBin, send);
      }

      return repairGatewayDeviceAccessForSystemSetup(openClawBin, send, async () => {
        await send({
          type: "status",
          phase: "verifying",
          message: "No pending device approval was available. Rotating the local Gateway token before system setup readiness..."
        });
      });
    }
  });

  if (repairedFromSnapshot) {
    return repairedFromSnapshot;
  }

  const gatewayStatusIssue = resolveGatewayAuthSetupIssueFromGatewayStatus(gatewayStatus);

  if (!gatewayStatusIssue) {
    return null;
  }

  await send({
    type: "status",
    phase: "installing-gateway",
    message: buildSystemSetupGatewayAuthRepairStatus(gatewayStatusIssue.kind)
  });

  await repairGatewayAuthKindForSystemSetup(gatewayStatusIssue.kind, openClawBin, send, async () => {
    await send({
      type: "status",
      phase: "installing-gateway",
      message: "No pending device approval was available. Rotating the local Gateway token before system setup readiness..."
    });
  });

  await send({
    type: "status",
    phase: "installing-gateway",
    message: buildSystemSetupGatewayAuthRetryStatus(gatewayStatusIssue.kind)
  });

  return gatewayStatusIssue;
}

async function repairGatewayAuthKindForSystemSetup(
  kind: GatewayAuthSetupIssueKind,
  openClawBin?: string,
  send?: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>,
  onFallbackToToken?: () => Promise<void> | void
) {
  if (kind === "gateway-token") {
    if (!openClawBin || !send) {
      throw new Error("OpenClaw CLI is required to repair Gateway token auth during system setup.");
    }

    return syncGatewayAuthTokenBeforeFirstStart(openClawBin, send, {
      phase: "installing-gateway",
      message: "Gateway auth changed during setup. Rotating the local Gateway token before system setup readiness..."
    });
  }

  return repairGatewayDeviceAccessForSystemSetup(openClawBin, send, onFallbackToToken);
}

async function repairGatewayDeviceAccessForSystemSetup(
  openClawBin?: string,
  send?: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>,
  onFallbackToToken?: () => Promise<void> | void
) {
  try {
    return await repairGatewayNativeDeviceAccess(
      openClawBin
        ? { approveLatest: () => approveLatestDeviceAccessWithCli(openClawBin) }
        : undefined
    );
  } catch (error) {
    if (!isDeviceAccessApprovalUnavailable(error)) {
      throw error;
    }

    await onFallbackToToken?.();

    if (!openClawBin || !send) {
      throw new Error("OpenClaw CLI is required to rotate Gateway token auth during system setup.");
    }

    return syncGatewayAuthTokenBeforeFirstStart(openClawBin, send, {
      phase: "installing-gateway",
      message: "Rotating the local Gateway token before system setup readiness..."
    });
  }
}

async function approveLatestDeviceAccessWithCli(openClawBin: string) {
  const listResult = await runCommand(openClawBin, ["devices", "list", "--json"], async () => {}, {
    timeoutMs: 30_000
  });

  if (listResult.errorMessage || listResult.timedOut || listResult.code !== 0) {
    throw new Error("OpenClaw device access request list failed.");
  }

  const listPayload = parseOpenClawJsonPayload(listResult.stdout);
  const requestId = listPayload ? resolveLatestPendingDeviceRequestId(listPayload) : null;

  if (!requestId) {
    throw new Error("No pending OpenClaw device access request found.");
  }

  const approveArgs = ["devices", "approve", requestId, "--json"];

  const approveResult = await runCommand(openClawBin, approveArgs, async () => {}, { timeoutMs: 30_000 });

  if (approveResult.errorMessage || approveResult.timedOut || approveResult.code !== 0) {
    throw new Error("OpenClaw device access approval failed.");
  }

  return parseOpenClawJsonPayload(approveResult.stdout) ?? {
    requestId,
    approved: true
  };
}

function isDeviceAccessApprovalUnavailable(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || "");

  return /no pending openclaw device access request found/i.test(message) ||
    /local cli device token was not updated with the required operator scopes/i.test(message);
}

function buildSystemSetupGatewayAuthRepairStatus(kind: GatewayAuthSetupIssueKind) {
  if (kind === "gateway-token") {
    return "Gateway auth changed during setup. Repairing the local Gateway token before system setup readiness...";
  }

  return "Gateway device access needs operator scope. Repairing local device access before system setup readiness...";
}

function buildSystemSetupGatewayAuthRetryStatus(kind: GatewayAuthSetupIssueKind) {
  if (kind === "gateway-token") {
    return "Gateway token repaired. Retrying system setup readiness...";
  }

  return "Gateway device access repaired. Retrying system setup readiness...";
}

async function waitForReadySnapshotAfterGatewayAuthRepair(
  openClawBin: string,
  kind: "gateway-token" | "device-access",
  send: (event: OpenClawOnboardingStreamEvent) => Promise<unknown>,
  appendOutput: (result: CommandResult) => void
) {
  await send({
    type: "status",
    phase: "installing-gateway",
    message: kind === "gateway-token"
      ? "Gateway token repaired. Applying Gateway configuration..."
      : "Gateway device access repaired. Applying Gateway configuration..."
  });

  clearMissionControlCaches();
  await delay(750);

  await send({
    type: "status",
    phase: "installing-gateway",
    message: "Restarting the local Gateway service after auth repair..."
  });

  const restartResult = await restartGatewayForOnboarding(openClawBin, send, {
    timeoutMs: 30_000
  });
  appendOutput(restartResult);

  if (restartResult.errorMessage || restartResult.timedOut || restartResult.code !== 0) {
    await send({
      type: "status",
      phase: "installing-gateway",
      message: "Gateway restart did not complete. Trying to start the local Gateway service..."
    });

    const startResult = await startGatewayForOnboarding(openClawBin, send);
    appendOutput(startResult);
  }

  clearMissionControlCaches();
  await delay(1_000);

  const gatewayStatus = await readGatewayStatus(openClawBin).catch(() => null);
  return waitForReadySnapshot(gatewayStatus, {
    timeoutMs: postAuthRepairReadyTimeoutMs,
    onWaiting: async (message) => {
      await send({
        type: "status",
        phase: "verifying",
        message
      });
    }
  });
}

async function readGatewayStatusForAuthRepair(
  openClawBin: string,
  fallbackStatus?: GatewayStatusPayload | null,
  timeoutMs = 5_000
) {
  const startedAt = Date.now();
  let latestStatus = fallbackStatus ?? null;

  while (Date.now() - startedAt < timeoutMs) {
    const status = await readGatewayStatus(openClawBin).catch(() => null);

    if (status) {
      latestStatus = status;
    }

    if (resolveGatewayAuthSetupIssueFromGatewayStatus(status)) {
      return status;
    }

    if (status?.rpc?.ok) {
      return status;
    }

    await delay(500);
  }

  return latestStatus;
}

function buildGatewayAuthRepairStillPendingMessage(
  kind: "gateway-token" | "device-access" | null,
  operationLabel: string
) {
  if (kind === "device-access") {
    return `AgentOS repaired local device access, but OpenClaw did not accept ${operationLabel} before the readiness timeout. AgentOS restarted the Gateway; run agentos doctor, then retry setup if this remains blocked.`;
  }

  return `AgentOS repaired the local Gateway token and restarted OpenClaw, but OpenClaw did not accept ${operationLabel} before the readiness timeout. Run agentos doctor, then retry setup if this remains blocked.`;
}

function appendLine(base: string, line: string) {
  const cleanLine = redactErrorMessage(line, "Gateway setup diagnostic was unavailable.");

  if (!cleanLine.trim()) {
    return base;
  }

  return base ? `${base}\n${cleanLine}` : cleanLine;
}

function collectCommandOutput(result: CommandResult) {
  return [result.stdout, result.stderr, result.errorMessage].filter(Boolean).join("\n");
}

async function readGatewayStatus(openClawBin: string): Promise<GatewayStatusPayload | null> {
  const localProbe = await probeLocalGatewayStatus();

  if (localProbe?.rpc?.ok) {
    return localProbe as GatewayStatusPayload;
  }

  const result = await runCommand(openClawBin, ["gateway", "status", "--json"], async () => {}, {
    timeoutMs: gatewayStatusTimeoutMs
  });

  if (result.errorMessage || result.timedOut || result.code !== 0) {
    return null;
  }

  return parseGatewayStatusPayload(result.stdout || result.stderr);
}

function needsGatewayModeLocalRepair(payload: GatewayStatusPayload | null) {
  if (!payload || payload.rpc?.ok) {
    return false;
  }

  if (needsGatewayBootstrapConfigRepair(payload)) {
    return true;
  }

  const diagnosticText = [payload.lastError, payload.rpc?.error].filter(Boolean).join("\n");
  return /gateway\.mode=local|current:\s*unset|allow-unconfigured/i.test(diagnosticText);
}

function needsGatewayBootstrapConfigRepair(payload: GatewayStatusPayload | null) {
  if (!payload || payload.rpc?.ok) {
    return false;
  }

  if (payload.config?.cli?.exists === false || payload.config?.daemon?.exists === false) {
    return true;
  }

  const auditIssues = payload.service?.configAudit?.issues
    ?.map((issue) => issue?.message)
    .filter(Boolean) ?? [];
  const diagnosticText = [
    payload.lastError,
    payload.rpc?.error,
    ...auditIssues
  ].filter(Boolean).join("\n");

  return /missing config|gateway\.mode=local|current:\s*unset|allow-unconfigured|no gateway\.mode found|no gateway token found/i.test(diagnosticText);
}

function isGatewayServiceStopped(payload: GatewayStatusPayload | null) {
  const runtimeStatus = payload?.service?.runtime?.status?.toLowerCase();

  return Boolean(
    payload?.service?.loaded &&
    !payload.rpc?.ok &&
    runtimeStatus &&
    /^(stopped|failed|inactive|exited|crashed|dead)$/.test(runtimeStatus)
  );
}

async function needsGatewayRegistrationRepair(payload: GatewayStatusPayload | null) {
  if (!payload?.service?.loaded || payload.rpc?.ok) {
    return false;
  }

  const programArguments = payload.service.command?.programArguments;

  if (!Array.isArray(programArguments) || programArguments.length < 2) {
    return true;
  }

  const pathArguments = programArguments
    .slice(0, 2)
    .filter((value): value is string => typeof value === "string" && value.includes("/"));

  if (pathArguments.length === 0) {
    return false;
  }

  for (const candidate of pathArguments) {
    if (!(await pathExists(candidate))) {
      return true;
    }
  }

  const diagnosticText = [payload.lastError, payload.rpc?.error].filter(Boolean).join("\n");

  return (
    payload.service.runtime?.status !== "running" &&
    /cannot find module|command not found|explicit credentials|no such file or directory/i.test(diagnosticText)
  );
}

async function pathExists(filePath: string) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

type GatewayCommandPayload = {
  result?: string;
  ok?: boolean;
  message?: string;
  warnings?: string[];
};

type GatewayStatusPayload = {
  lastError?: string;
  config?: {
    cli?: {
      exists?: boolean;
    };
    daemon?: {
      exists?: boolean;
    };
  };
  service?: {
    loaded?: boolean;
    configAudit?: {
      issues?: Array<{
        message?: string;
      }>;
    };
    command?: {
      programArguments?: string[];
    };
    runtime?: {
      status?: string;
    };
  };
  gateway?: {
    port?: number;
  };
  rpc?: {
    ok?: boolean;
    error?: string;
    capability?: string;
    auth?: {
      role?: string | null;
      scopes?: string[];
      capability?: string;
    };
  };
};

function parseGatewayCommandPayload(stdout: string): GatewayCommandPayload | null {
  const trimmed = stdout.trim();

  if (!trimmed) {
    return null;
  }

  try {
    return JSON.parse(trimmed) as GatewayCommandPayload;
  } catch {
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");

    if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
      return null;
    }

    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as GatewayCommandPayload;
    } catch {
      return null;
    }
  }
}

function gatewayInstallNeedsAgentOsTokenSync(payload: GatewayCommandPayload | null) {
  if (!payload || payload.result !== "installed") {
    return false;
  }

  const text = [
    payload.message,
    ...(Array.isArray(payload.warnings) ? payload.warnings : [])
  ].filter(Boolean).join("\n");

  return /No gateway token found|Auto-generated one and saving to config/i.test(text);
}

function parseGatewayStatusPayload(stdout: string): GatewayStatusPayload | null {
  return parseOpenClawJsonPayload(stdout) as GatewayStatusPayload | null;
}

function parseOpenClawJsonPayload(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim();

  if (!trimmed) {
    return null;
  }

  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");

    if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
      return null;
    }

    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}
