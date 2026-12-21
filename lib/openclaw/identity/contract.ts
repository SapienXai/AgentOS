import type { OpenClawCapability } from "@/lib/openclaw/identity/types";
import runtimeTarget from "@/lib/openclaw/runtime-target.json";

export const OPENCLAW_IDENTITY_CONTRACT_SCHEMA_VERSION = 1;
export const OPENCLAW_IDENTITY_CONTRACT_VERSION = runtimeTarget.targetVersion;
export const OPENCLAW_IDENTITY_CONTRACT_TAG = `v${runtimeTarget.targetVersion}`;
export const OPENCLAW_IDENTITY_CONTRACT_TAG_OBJECT = runtimeTarget.tagObject;
export const OPENCLAW_IDENTITY_CONTRACT_SOURCE_COMMIT = runtimeTarget.sourceCommit;
export const OPENCLAW_IDENTITY_CONTRACT_BUILD = runtimeTarget.buildId;
export const OPENCLAW_IDENTITY_CONTRACT_PACKAGE_INTEGRITY = runtimeTarget.packageIntegrity;
export const OPENCLAW_IDENTITY_CONTRACT_GATEWAY_CLIENT_INTEGRITY = runtimeTarget.gatewayClientIntegrity;
export const OPENCLAW_IDENTITY_CONTRACT_GATEWAY_PROTOCOL_INTEGRITY = runtimeTarget.gatewayProtocolIntegrity;
export const OPENCLAW_IDENTITY_CONTRACT_GATEWAY_PROTOCOL = runtimeTarget.gatewayProtocol;
export const OPENCLAW_IDENTITY_CONTRACT_STATE_SCHEMA = runtimeTarget.stateSchema;
export const OPENCLAW_IDENTITY_CONTRACT_AGENT_SCHEMA = runtimeTarget.agentSchema;

export const OPENCLAW_OPERATOR_ROLES = ["operator", "node"] as const;

export const OPENCLAW_OPERATOR_SCOPES = [
  "operator.admin",
  "operator.read",
  "operator.write",
  "operator.approvals",
  "operator.questions",
  "operator.pairing",
  "operator.talk",
  "operator.talk.secrets"
] as const;

export type OpenClawIdentityInventoryEntry = {
  classification: string;
  methodOrField: string;
  payloadShape: string;
  responseShape: string;
  requiredStaticScopes: string[];
  dynamicAuthorization: boolean;
  targetDependent: boolean;
  connectionLocal: boolean;
  deviceIdentityInvolved: boolean;
  currentAgentOsUse: "used" | "not-used" | "future";
  sourceNote: string;
};

export const OPENCLAW_8_2_IDENTITY_INVENTORY = [
  {
    classification: "connection-identity",
    methodOrField: "connect.client.id/mode/instanceId",
    payloadShape: "ConnectParams.client",
    responseShape: "HelloOk.server.connId and snapshot.presence",
    requiredStaticScopes: [],
    dynamicAuthorization: false,
    targetDependent: false,
    connectionLocal: true,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "AgentOS sends gateway-client/backend and an instance id when configured."
  },
  {
    classification: "connection-identity",
    methodOrField: "connect.role/scopes",
    payloadShape: "optional role string and scope string array",
    responseShape: "hello-ok.auth.role/scopes when exposed by the authenticated device token",
    requiredStaticScopes: [],
    dynamicAuthorization: false,
    targetDependent: false,
    connectionLocal: true,
    deviceIdentityInvolved: true,
    currentAgentOsUse: "used",
    sourceNote: "Requested values are not proof of granted values."
  },
  {
    classification: "device-identity",
    methodOrField: "connect.device",
    payloadShape: "id, publicKey, signature, signedAt, nonce",
    responseShape: "paired device token and role/scopes in hello-ok.auth when issued",
    requiredStaticScopes: [],
    dynamicAuthorization: false,
    targetDependent: false,
    connectionLocal: false,
    deviceIdentityInvolved: true,
    currentAgentOsUse: "used",
    sourceNote: "Pairing and device-token rotation are Gateway authorities."
  },
  {
    classification: "device-authority",
    methodOrField: "device.pair.setupCode",
    payloadShape: "closed setup-code request",
    responseShape: "setupId, expiresAtMs, setupCode, optional qrDataUrl, gatewayUrl, auth label, urlSource, access",
    requiredStaticScopes: ["operator.admin"],
    dynamicAuthorization: false,
    targetDependent: false,
    connectionLocal: false,
    deviceIdentityInvolved: true,
    currentAgentOsUse: "used",
    sourceNote: "The 9.1 mobile setup-code RPC is admin-only and intentionally omitted from advertised discovery."
  },
  {
    classification: "user-directory",
    methodOrField: "users.list",
    payloadShape: "closed empty params object",
    responseShape: "profiles array of UserProfile records with id, displayName, emails, role",
    requiredStaticScopes: ["operator.read"],
    dynamicAuthorization: false,
    targetDependent: false,
    connectionLocal: false,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "AgentOS uses the native directory lazily for identity presentation and native human target validation; it remains an OpenClaw directory, not an AgentOS user registry."
  },
  {
    classification: "user-directory",
    methodOrField: "users.self",
    payloadShape: "closed empty params object",
    responseShape: "the authenticated UserProfile record",
    requiredStaticScopes: ["operator.read"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: false,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "not-used",
    sourceNote: "The response is tied to the authenticated Gateway profile, not an AgentOS display username."
  },
  {
    classification: "profile-mutation",
    methodOrField: "users.setDisplayName / users.setAvatar",
    payloadShape: "profile-scoped display or avatar payload",
    responseShape: "updated UserProfile",
    requiredStaticScopes: ["operator.write"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: false,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "not-used",
    sourceNote: "OpenClaw profile presentation mutation is separate from role assignment."
  },
  {
    classification: "profile-mutation",
    methodOrField: "users.linkEmail",
    payloadShape: "profile-scoped email-link payload",
    responseShape: "updated UserProfile",
    requiredStaticScopes: ["operator.admin"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: false,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "not-used",
    sourceNote: "Email linkage is a Gateway profile operation and is not used as AgentOS actor identity."
  },
  {
    classification: "role",
    methodOrField: "users.setRole",
    payloadShape: "profileId and nullable role",
    responseShape: "updated UserProfile",
    requiredStaticScopes: ["operator.admin"],
    dynamicAuthorization: false,
    targetDependent: true,
    connectionLocal: false,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "Explicit OpenClaw role administration is separate from the AgentOS owner/member role."
  },
  {
    classification: "approval-authority",
    methodOrField: "exec.approval.*",
    payloadShape: "approval-specific request/resolve payload",
    responseShape: "approval record or resolution result",
    requiredStaticScopes: ["operator.approvals"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: true,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "Approval target/state remains Gateway runtime authority."
  },
  {
    classification: "question-authority",
    methodOrField: "question.request/get/list/waitAnswer/resolve",
    payloadShape: "question-specific payload",
    responseShape: "question record or resolution result",
    requiredStaticScopes: ["operator.questions"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: true,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "Question target and lifecycle are not reduced to a local scope check."
  },
  {
    classification: "talk-authority",
    methodOrField: "talk.client.* / talk.session.* / talk.mode",
    payloadShape: "Talk method-specific payload",
    responseShape: "Talk session/client result or event",
    requiredStaticScopes: ["operator.talk"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: true,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "talk.config with includeSecrets additionally requires operator.talk.secrets and read."
  },
  {
    classification: "session-authority",
    methodOrField: "sessions.create/patch/delete/dispatch",
    payloadShape: "session key/agent/target-specific payload",
    responseShape: "session record or dispatch result",
    requiredStaticScopes: ["operator.write"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: false,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "9.1 also persists createdActor, owner, participants, visibility, and sharingRole where applicable."
  },
  {
    classification: "agent-authority",
    methodOrField: "agents.list/create/update/delete",
    payloadShape: "agent id and agent configuration payload",
    responseShape: "agent list or mutation result",
    requiredStaticScopes: ["operator.admin"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: false,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "Agent access is filtered by Gateway role policy when a profile is authenticated."
  },
  {
    classification: "channel-authority",
    methodOrField: "web.login.start / web.login.wait / channels.logout",
    payloadShape: "provider/account-specific web login or logout payload",
    responseShape: "QR login result, login wait result, or logout result",
    requiredStaticScopes: ["operator.admin"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: true,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "9.1 exposes these channel methods as admin-protected Gateway operations."
  },
  {
    classification: "pairing-authority",
    methodOrField: "channels.pairing.approve",
    payloadShape: "channel/provider/account pairing approval payload",
    responseShape: "pairing approval result",
    requiredStaticScopes: ["operator.pairing"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: true,
    deviceIdentityInvolved: true,
    currentAgentOsUse: "used",
    sourceNote: "The exact pairing target and bootstrap-owner policy remain Gateway runtime checks."
  },
  {
    classification: "device-authority",
    methodOrField: "device.pair.approve",
    payloadShape: "pending device request id, optional approved scopes",
    responseShape: "approved device/token result",
    requiredStaticScopes: ["operator.pairing"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: true,
    deviceIdentityInvolved: true,
    currentAgentOsUse: "used",
    sourceNote: "The pending request, requested scopes, and resulting device authority are Gateway-owned."
  },
  {
    classification: "plugin-authority",
    methodOrField: "plugins.install",
    payloadShape: "official plugin or ClawHub package install payload",
    responseShape: "plugin installation result and Gateway restart requirement",
    requiredStaticScopes: ["operator.admin"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: false,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "Plugin installation is a Gateway control-plane write; AgentOS uses the official CLI fallback only with native proof."
  },
  {
    classification: "node-authority",
    methodOrField: "node.invoke",
    payloadShape: "node id, command, params",
    responseShape: "node invocation result/event",
    requiredStaticScopes: ["operator.write"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: true,
    deviceIdentityInvolved: true,
    currentAgentOsUse: "used",
    sourceNote: "Command allowlists, node availability, and target ownership are runtime checks."
  },
  {
    classification: "config-authority",
    methodOrField: "config.patch/set/apply",
    payloadShape: "config patch plus base hash",
    responseShape: "config mutation/reload result",
    requiredStaticScopes: ["operator.admin"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: false,
    deviceIdentityInvolved: false,
    currentAgentOsUse: "used",
    sourceNote: "Static admin scope does not replace schema, hash, path, and reload validation."
  },
  {
    classification: "admin-authority",
    methodOrField: "gateway role/scope enforcement",
    payloadShape: "connection auth plus method request",
    responseShape: "allowed response or Gateway error",
    requiredStaticScopes: ["operator.admin"],
    dynamicAuthorization: true,
    targetDependent: true,
    connectionLocal: true,
    deviceIdentityInvolved: true,
    currentAgentOsUse: "used",
    sourceNote: "OpenClaw remains the final enforcement point."
  }
] satisfies readonly OpenClawIdentityInventoryEntry[];

export const OPENCLAW_CAPABILITY_SCOPES: Record<OpenClawCapability, readonly string[]> = {
  canRead: ["operator.read"],
  canWrite: ["operator.write"],
  canAdmin: ["operator.admin"],
  canApprove: ["operator.approvals"],
  canAskQuestions: ["operator.questions"],
  canPair: ["operator.pairing"],
  canUseTalk: ["operator.talk"],
  canUseTalkSecrets: ["operator.talk.secrets"]
};

export const OPENCLAW_DYNAMIC_METHODS = [
  "sessions.create",
  "sessions.patch",
  "sessions.delete",
  "sessions.dispatch",
  "sessions.send",
  "sessions.abort",
  "agent",
  "chat.send",
  "chat.inject",
  "chat.abort",
  "chat.steerNow",
  "chat.pendingInputs.dismiss",
  "node.invoke",
  "config.patch",
  "config.apply",
  "config.set",
  "question.resolve",
  "talk.config",
  "talk.mode",
  "device.pair.approve",
  "channels.pairing.approve",
  "web.login.start",
  "web.login.wait",
  "channels.start",
  "channels.stop",
  "channels.logout",
  "plugins.install"
] as const;

export const OPENCLAW_STATIC_METHOD_SCOPES: Record<string, readonly string[]> = {
  "status": ["operator.read"],
  "health": ["operator.read"],
  "diagnostics.stability": ["operator.read"],
  "config.get": ["operator.read"],
  "update.status": ["operator.admin"],
  "update.run": ["operator.admin"],
  "update.hold": ["operator.admin"],
  "update.runs.get": ["operator.admin"],
  "update.runs.list": ["operator.admin"],
  "gateway.restart.preflight": ["operator.read"],
  "gateway.restart.request": ["operator.admin"],
  "gateway.suspend.prepare": ["operator.admin"],
  "gateway.suspend.status": ["operator.read"],
  "gateway.suspend.resume": ["operator.admin"],
  "agents.list": ["operator.read"],
  "chat.history": ["operator.read"],
  "chat.abort": ["operator.write"],
  "chat.steerNow": ["operator.write"],
  "chat.pendingInputs.dismiss": ["operator.write"],
  "sessions.list": ["operator.read"],
  "sessions.messages.subscribe": ["operator.read"],
  "agents.create": ["operator.admin"],
  "agents.update": ["operator.admin"],
  "agents.delete": ["operator.admin"],
  "models.list": ["operator.read"],
  "models.authStatus": ["operator.read"],
  "models.authLogout": ["operator.admin"],
  "models.authOrderSet": ["operator.admin"],
  "models.authOrder.set": ["operator.admin"],
  "models.auth.order.set": ["operator.admin"],
  "models.authRefresh": ["operator.admin"],
  "models.authLogin": ["operator.admin"],
  "models.authSetApiKey": ["operator.admin"],
  "models.probe": ["operator.admin"],
  "exec.approval.resolve": ["operator.approvals"],
  "exec.approval.list": ["operator.approvals"],
  "plugin.approval.list": ["operator.approvals"],
  "plugin.approval.resolve": ["operator.approvals"],
  "openclaw.approval.list": ["operator.approvals"],
  "approval.resolve": ["operator.approvals"],
  "question.list": ["operator.questions"],
  "question.resolve": ["operator.questions"],
  "talk.catalog": ["operator.read"],
  "talk.mode": ["operator.talk"],
  "skills.library.list": ["operator.read"],
  "skills.library.read": ["operator.read"],
  "skills.library.activate": ["operator.write"],
  "memory.search": ["operator.read"],
  "doctor.memory.status": ["operator.read"],
  "doctor.memory.dreamDiary": ["operator.read"],
  "doctor.memory.backfillDreamDiary": ["operator.write"],
  "doctor.memory.resetDreamDiary": ["operator.write"],
  "doctor.memory.resetGroundedShortTerm": ["operator.write"],
  "doctor.memory.repairDreamingArtifacts": ["operator.write"],
  "doctor.memory.dedupeDreamDiary": ["operator.write"],
  "tools.catalog": ["operator.read"],
  "tools.effective": ["operator.read"],
  "templates.catalog.search": ["operator.read"],
  "templates.catalog.detail": ["operator.read"],
  "templates.add.plan": ["operator.read"],
  "templates.add.apply": ["operator.admin"],
  "tools.invoke": ["operator.write"],
  "node.list": ["operator.read"],
  "node.describe": ["operator.read"],
  "environments.list": ["operator.read"],
  "environments.status": ["operator.read"],
  "environments.create": ["operator.admin"],
  "environments.prepare": ["operator.admin"],
  "environments.destroy": ["operator.admin"],
  "sessions.reclaim": ["operator.write"],
  "users.list": ["operator.read"],
  "users.self": ["operator.read"],
  // The pinned Gateway uses a read scope and separately requires the target profile.
  "users.setDisplayName": ["operator.read"],
  "users.setAvatar": ["operator.read"],
  "users.linkEmail": ["operator.admin"],
  "users.setRole": ["operator.admin"],
  "device.pair.list": ["operator.pairing"],
  "device.pair.approve": ["operator.pairing"],
  "device.pair.setupCode": ["operator.admin"],
  "web.login.start": ["operator.admin"],
  "web.login.wait": ["operator.admin"],
  "channels.start": ["operator.admin"],
  "channels.stop": ["operator.admin"],
  "channels.logout": ["operator.admin"],
  "plugins.install": ["operator.admin"],
  "config.patch": ["operator.admin"],
  "taskSuggestions.list": ["operator.read"],
  "taskSuggestions.create": ["operator.write"],
  "taskSuggestions.accept": ["operator.admin"],
  "taskSuggestions.dismiss": ["operator.write"],
  "worktrees.list": ["operator.read"],
  "worktrees.branches": ["operator.write"],
  "worktrees.create": ["operator.write"],
  "worktrees.remove": ["operator.admin"],
  "worktrees.restore": ["operator.admin"],
  "worktrees.gc": ["operator.admin"],
  "session.members.list": ["operator.read"],
  "session.members.listEvidence": ["operator.read"],
  "session.members.add": ["operator.write"],
  "session.members.remove": ["operator.write"],
  "session.visibility.set": ["operator.write"],
  "sessions.assignOwner": ["operator.write"]
};
