import assert from "node:assert/strict";
import { test } from "node:test";

import {
  formatAutomaticUpdateState,
  formatNativeChannel,
  resolveNativeUpdateActionBlockReason,
  guardNormalOpenClawUpdate,
  resolveOpenClawProductUpdateState,
  resolveNativeUpdateUserState,
  resolveNormalOpenClawUpdatePolicy
} from "@/lib/openclaw/update-presentation";
import { isStableOpenClawVersion } from "@/lib/openclaw/domains/normal-update-policy";
import type { NativeDoctorSnapshot } from "@/lib/openclaw/application/native-doctor-service";

function update(overrides: Partial<NativeDoctorSnapshot["update"]> = {}): NativeDoctorSnapshot["update"] {
  return {
    readStatus: "available",
    status: "current",
    updateAvailable: false,
    currentVersion: "2026.11.5",
    latestVersion: null,
    effectiveChannel: "stable",
    schedule: null,
    explanation: "OpenClaw reports no update is currently available.",
    ...overrides
  };
}

test("native current status is presented as up to date", () => {
  assert.equal(
    resolveNativeUpdateUserState({
      update: update()
    }),
    "up-to-date"
  );
});

test("disabled native update explains the actual permission, policy, or confirmation blocker", () => {
  assert.equal(resolveNativeUpdateActionBlockReason({
    canManageUpdates: false,
    policyCanRunNormalUpdate: false,
    policyReason: "OpenClaw operator admin authorization is unavailable.",
    hasBoundConfirmation: false,
    checking: false
  }), "Your AgentOS account cannot manage updates.");
  assert.equal(resolveNativeUpdateActionBlockReason({
    canManageUpdates: true,
    policyCanRunNormalUpdate: false,
    policyReason: "OpenClaw configuration is not applied.",
    hasBoundConfirmation: true,
    checking: false
  }), "OpenClaw configuration is not applied.");
  assert.equal(resolveNativeUpdateActionBlockReason({
    canManageUpdates: true,
    policyCanRunNormalUpdate: true,
    policyReason: null,
    hasBoundConfirmation: false,
    checking: false
  }), "Refresh native update status to bind confirmation to the current Gateway.");
  assert.equal(resolveNativeUpdateActionBlockReason({
    canManageUpdates: true,
    policyCanRunNormalUpdate: true,
    policyReason: null,
    hasBoundConfirmation: true,
    checking: false
  }), null);
  assert.equal(resolveNativeUpdateActionBlockReason({
    canManageUpdates: false,
    policyCanRunNormalUpdate: null,
    policyReason: null,
    hasBoundConfirmation: false,
    checking: true
  }), null);
});

test("native available target with an exact certified decision is eligible for normal update", () => {
  assert.equal(
    resolveNativeUpdateUserState({
      update: update({
        status: "available",
        updateAvailable: true,
        latestVersion: "2026.11.6"
      }),
      agentOsDecision: {
        version: "2026.11.6",
        status: "certified",
        allowed: true,
        defaultVisible: true,
        requiresExplicitOptIn: false,
        requiresAgentOsUpdate: false,
        minRequiredAgentOsVersion: null,
        reason: "Certified",
        notes: null
      }
    }),
    "available-certified"
  );
});

test("durable active native run wins over a temporary unavailable availability probe", () => {
  const state = resolveNativeUpdateUserState({
    update: {
      ...update({ currentVersion: "2026.11.5" }),
      readStatus: "unknown",
      status: "unknown",
      updateAvailable: null,
      activeRun: {
        runId: "run-1",
        createdAtMs: 1,
        updatedAtMs: 2,
        trigger: "control-ui",
        phase: "restarting",
        status: "running",
        reason: null,
        targetVersion: "2026.11.6",
        beforeVersion: "2026.11.5",
        afterVersion: null,
        steps: [],
        verification: null,
        repair: [],
        confirmedAtMs: null,
        finishedAtMs: null,
        downtimeMs: null
      }
    }
  });

  assert.equal(state, "running");
});

test("native available target remains explicitly uncertified without an exact decision", () => {
  assert.equal(
    resolveNativeUpdateUserState({
      update: update({
        status: "available",
        updateAvailable: true,
        latestVersion: "2026.11.7"
      }),
      agentOsDecision: {
        version: "2026.11.7",
        status: "unknown",
        allowed: false,
        defaultVisible: false,
        requiresExplicitOptIn: true,
        requiresAgentOsUpdate: false,
        minRequiredAgentOsVersion: null,
        reason: "Unknown",
        notes: null
      }
    }),
    "available-uncertified"
  );
});

test("AgentOS certification never invents an update when native OpenClaw says current", () => {
  assert.equal(
    resolveNativeUpdateUserState({
      update: update({ currentVersion: "2026.11.5" }),
      agentOsDecision: {
        version: "2026.11.6",
        status: "certified",
        allowed: true,
        defaultVisible: true,
        requiresExplicitOptIn: false,
        requiresAgentOsUpdate: false,
        minRequiredAgentOsVersion: null,
        reason: "Certified",
        notes: null
      }
    }),
    "up-to-date"
  );
});

test("blocked native target remains blocked even when a higher certification value exists", () => {
  assert.equal(
    resolveNativeUpdateUserState({
      update: update({
        status: "available",
        updateAvailable: true,
        latestVersion: "2026.11.7"
      }),
      agentOsDecision: {
        version: "2026.11.7",
        status: "blocked",
        allowed: false,
        defaultVisible: false,
        requiresExplicitOptIn: false,
        requiresAgentOsUpdate: false,
        minRequiredAgentOsVersion: null,
        reason: "Blocked",
        notes: null
      }
    }),
    "blocked"
  );
});

test("native campaign hold is shown before normal availability action", () => {
  assert.equal(
    resolveNativeUpdateUserState({
      update: update({
        status: "available",
        updateAvailable: true,
        latestVersion: "2026.11.6",
        schedule: {
          autoEnabled: true,
          campaign: { state: "countdown", holdUntilMs: Date.now() + 60_000 }
        }
      }),
      agentOsDecision: {
        version: "2026.11.6",
        status: "certified",
        allowed: true,
        defaultVisible: true,
        requiresExplicitOptIn: false,
        requiresAgentOsUpdate: false,
        minRequiredAgentOsVersion: null,
        reason: "Certified",
        notes: null
      }
    }),
    "held"
  );
});

test("native forbidden, unavailable, and unknown reads are not reported as up to date", () => {
  assert.equal(
    resolveNativeUpdateUserState({
      update: update({ readStatus: "forbidden", status: "unavailable" }),
      agentOsDecision: null
    }),
    "unavailable"
  );
  assert.equal(
    resolveNativeUpdateUserState({
      update: update({ readStatus: "unavailable", status: "unavailable" }),
      agentOsDecision: null
    }),
    "unavailable"
  );
  assert.equal(
    resolveNativeUpdateUserState({
      update: update({ readStatus: "unknown", status: "unknown" }),
      agentOsDecision: null
    }),
    "unknown"
  );
});

test("product update state separates availability from certification and AgentOS prerequisites", () => {
  const available = resolveOpenClawProductUpdateState({
    nativeState: "available-uncertified",
    currentVersion: "2026.11.7",
    availableVersion: "2026.11.8",
    availabilitySource: "native-gateway",
    agentOsDecision: {
      version: "2026.11.8",
      status: "candidate",
      allowed: false,
      defaultVisible: true,
      requiresExplicitOptIn: true,
      requiresAgentOsUpdate: false,
      minRequiredAgentOsVersion: null,
      reason: "Certification pending",
      notes: null
    }
  });
  const required = resolveOpenClawProductUpdateState({
    nativeState: "available-uncertified",
    currentVersion: "2026.11.7",
    availableVersion: "2026.11.8",
    availabilitySource: "native-gateway",
    agentOsDecision: {
      version: "2026.11.8",
      status: "certified",
      allowed: false,
      defaultVisible: false,
      requiresExplicitOptIn: false,
      requiresAgentOsUpdate: true,
      minRequiredAgentOsVersion: "0.8.0",
      reason: "AgentOS 0.8.0 is required",
      notes: null
    }
  });
  const blocked = resolveOpenClawProductUpdateState({
    nativeState: "blocked",
    currentVersion: "2026.11.7",
    availableVersion: "2026.11.8",
    availabilitySource: "native-gateway",
    agentOsDecision: {
      version: "2026.11.8",
      status: "blocked",
      allowed: false,
      defaultVisible: false,
      requiresExplicitOptIn: false,
      requiresAgentOsUpdate: false,
      minRequiredAgentOsVersion: null,
      reason: "Blocked by policy",
      notes: null
    }
  });

  assert.deepEqual(
    { state: available.state, action: available.action },
    { state: "available-uncertified", action: "advanced" }
  );
  assert.deepEqual(
    { state: required.state, action: required.action },
    { state: "available-agentos-required", action: "update-agentos" }
  );
  assert.deepEqual(
    { state: blocked.state, action: blocked.action },
    { state: "blocked", action: "view-compatibility" }
  );
});

test("native channel and automatic update labels preserve the official payload", () => {
  assert.equal(formatNativeChannel("extended-stable"), "Extended stable");
  assert.equal(formatNativeChannel("beta"), "Beta");
  assert.equal(formatNativeChannel("future-channel"), "future-channel");
  assert.equal(formatAutomaticUpdateState({ autoEnabled: true }), "On");
  assert.equal(formatAutomaticUpdateState({ autoEnabled: false }), "Off");
  assert.equal(formatAutomaticUpdateState(null), "Not reported");
});

function policyUpdate(latestVersion: string) {
  return {
    status: "available" as const,
    readStatus: "available" as const,
    updateAvailable: true,
    currentVersion: "2026.11.5",
    latestVersion,
    effectiveChannel: "stable",
    schedule: null,
    explanation: "available"
  };
}

function policySnapshot(updateValue: NativeDoctorSnapshot["update"]): NativeDoctorSnapshot {
  return {
    generatedAt: "2026-10-01T00:00:00.000Z",
    source: "openclaw-native",
    runtime: { status: "healthy", reachable: true, explanation: "healthy" },
    status: {
      readStatus: "available",
      runtimeVersion: "2026.11.5",
      version: null,
      updateChannel: "stable",
      gatewayReachable: true,
      gatewayMode: "local"
    },
    diagnostics: { status: "available", stability: null },
    config: {
      readStatus: "available",
      valid: true,
      configuredRevisionHash: "revision-1",
      appliedRevisionHash: "revision-1",
      hotReloadStatus: "applied",
      application: "applied",
      explanation: "applied"
    },
    update: updateValue,
    recovery: { status: "healthy", issues: [], actions: ["refresh", "probe"], explanation: "healthy" },
    identity: {
      connectionId: "connection-1",
      deviceId: "device-1",
      connectionGeneration: 4,
      authenticated: true,
      role: "operator",
      grantedScopesKnown: true,
      updateAuthorized: true
    },
    reads: {
      health: "available",
      status: "available",
      "diagnostics.stability": "available",
      "config.get": "available",
      "update.status": "available",
      identity: "available"
    }
  };
}

test("owner update follows the authenticated remote Gateway's stable, beta or extended stable target", () => {
  for (const [channel, target] of [["stable", "2026.12.8"], ["beta", "2026.12.9-beta.3"], ["extended-stable", "2026.10.35"]]) {
    const snapshot = policySnapshot({ ...policyUpdate(target), effectiveChannel: channel, availabilitySource: "native-gateway" });
    const policy = resolveNormalOpenClawUpdatePolicy({
      ...snapshot,
      status: { ...snapshot.status, gatewayMode: "remote", runtimeVersion: "2026.12.5" },
      identity: { ...snapshot.identity, deviceId: null }
    });
    assert.equal(policy.currentVersion, "2026.12.5");
    assert.equal(policy.nativeAvailableVersion, target);
    assert.equal(policy.effectiveChannel, channel);
    assert.equal(policy.productUpdate.action, "update-openclaw");
    assert.equal(policy.requiresInformedConfirmation, true);
    assert.equal(guardNormalOpenClawUpdate({ policy, confirmationMatches: true, unverifiedAcknowledged: true }).allowed, true);
    assert.equal(guardNormalOpenClawUpdate({ policy, confirmationMatches: true }).allowed, false);
    assert.equal(guardNormalOpenClawUpdate({ policy, confirmationMatches: false, unverifiedAcknowledged: true }).allowed, false);
  }
});

test("native authorization, identity and a version on the Gateway channel are required", () => {
  const snapshot = policySnapshot({ ...policyUpdate("2026.12.7"), availabilitySource: "native-gateway" });
  for (const override of [
    { identity: { ...snapshot.identity, updateAuthorized: false } },
    { identity: { ...snapshot.identity, authenticated: false } },
    { identity: { ...snapshot.identity, connectionGeneration: null } },
    { update: { ...snapshot.update, effectiveChannel: null } },
    { update: { ...snapshot.update, latestVersion: null } },
    { update: { ...snapshot.update, availabilitySource: "openclaw-cli-fallback" } as const },
    { update: { ...snapshot.update, status: "current" } as const }
  ]) {
    const policy = resolveNormalOpenClawUpdatePolicy({ ...snapshot, ...override });
    assert.equal(guardNormalOpenClawUpdate({ policy, confirmationMatches: true, unverifiedAcknowledged: true }).allowed, false);
  }
});

test("date-version validation supports future stable releases and rejects invalid progression", () => {
  assert.equal(isStableOpenClawVersion("2027.1.2"), true);
  assert.equal(isStableOpenClawVersion("2026.11.12-beta.1"), false);
  assert.equal(isStableOpenClawVersion("2026.13.1"), false);
  assert.equal(isStableOpenClawVersion("2026.2.30"), false);
});

test("an applying campaign prevents duplicate updates and an automatic hold leaves manual updates available", () => {
  const snapshot = policySnapshot({ ...policyUpdate("2026.12.7"), availabilitySource: "native-gateway" });
  const applying = resolveNormalOpenClawUpdatePolicy({
    ...snapshot, update: { ...snapshot.update, schedule: { campaign: { state: "applying" } } }
  });
  assert.equal(applying.state, "running");
  assert.equal(applying.canRunNormalUpdate, false);

  const holdable = resolveNormalOpenClawUpdatePolicy({
    ...snapshot, update: { ...snapshot.update, schedule: { autoEnabled: true, campaign: { state: "countdown" } } }
  });
  assert.equal(holdable.canHoldUpdate, true);
  const held = resolveNormalOpenClawUpdatePolicy({
    ...snapshot, update: { ...snapshot.update, schedule: { autoEnabled: true, campaign: { state: "countdown", holdUntilMs: Date.now() + 60_000 } } }
  });
  assert.equal(held.state, "held");
  assert.equal(held.canHoldUpdate, false);
  assert.equal(held.canRunNormalUpdate, true);
});
