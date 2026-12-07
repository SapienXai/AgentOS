import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { getOpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import {
  parseAgentIdentityMarkdown,
  renderAgentIdentityMarkdown as renderAgentIdentityMarkdownTemplate
} from "@/lib/openclaw/agent-bootstrap-files";
import { formatAgentDisplayName } from "@/lib/openclaw/presenters";
import { isWorkspaceManager } from "@/lib/openclaw/domains/workspace-manager";
import { measureTiming, type TimingCollector } from "@/lib/openclaw/timing";
import { normalizeClientError } from "@/lib/openclaw/client/native-ws-gateway-errors";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";
import type {
  AgentBootstrapFileInput,
  AgentHeartbeatInput,
  AgentMemorySearchConfig,
  AgentMemorySearchInput,
  AgentSandboxConfig,
  AgentSandboxInput,
  AgentToolAssignmentUpdate,
  AgentToolPolicyConfig,
  AgentToolPolicyInput,
  MissionControlSnapshot,
  OpenClawAgent
} from "@/lib/openclaw/types";

export type MutableAgentToolsConfig = Omit<AgentToolPolicyConfig, "fs"> & {
  fs?: ({
    workspaceOnly?: boolean;
  } & Record<string, unknown>);
} & Record<string, unknown>;

export type MutableAgentSandboxConfig = AgentSandboxConfig & Record<string, unknown>;

export type MutableAgentConfigEntry = {
  id: string;
  workspace: string;
  agentDir?: string;
  name?: string;
  description?: string;
  model?: string;
  heartbeat?: {
    every?: string;
  };
  skills?: string[];
  tools?: MutableAgentToolsConfig;
  subagents?: { allowAgents?: string[] } & Record<string, unknown>;
  sandbox?: MutableAgentSandboxConfig;
  memorySearch?: AgentMemorySearchConfig;
  identity?: {
    name?: string;
    emoji?: string;
    theme?: string;
    avatar?: string;
  };
  default?: boolean;
} & Record<string, unknown>;

const OPENCLAW_AGENT_CONFIG_PATH = "agents.entries";
const LEGACY_OPENCLAW_AGENT_CONFIG_PATH = "agents.list";

function normalizeOptionalValue(value: string | null | undefined) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function uniqueStrings(values: string[]) {
  return Array.from(new Set(values.filter(Boolean)));
}

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function extractErrorMessage(error: unknown) {
  if (!error) {
    return "";
  }

  if (error instanceof Error) {
    const parts = [error.message];
    if ("stderr" in error && typeof error.stderr === "string") {
      parts.push(error.stderr);
    }
    if ("stdout" in error && typeof error.stdout === "string") {
      parts.push(error.stdout);
    }
    return parts.filter(Boolean).join("\n");
  }

  if (typeof error === "string") {
    return error;
  }

  return "";
}

export function buildWorkspaceAgentStatePath(workspacePath: string, agentId: string) {
  return path.join(workspacePath, ".openclaw", "agents", agentId, "agent");
}

export function mapAgentHeartbeatToInput(heartbeat: OpenClawAgent["heartbeat"]): AgentHeartbeatInput {
  return {
    enabled: heartbeat.enabled,
    every: heartbeat.every ?? undefined
  };
}

export function buildAgentPolicySkillId(agentId: string) {
  return `agent-policy-${slugify(agentId) || "agent"}`;
}

export function isAgentPolicySkillId(skillId: string | undefined) {
  return Boolean(skillId && /^agent-policy-/.test(skillId));
}

export function filterAgentPolicySkills(skills: string[]) {
  return skills.filter((skillId) => !isAgentPolicySkillId(skillId));
}

export function normalizeDeclaredAgentSkills(skillIds: string[]) {
  return uniqueStrings(
    filterAgentPolicySkills(skillIds)
      .filter((skillId) => typeof skillId === "string")
      .map((skillId) => skillId.trim())
      .filter(Boolean)
  );
}

export function normalizeDeclaredAgentTools(toolIds: string[]) {
  return uniqueStrings(
    toolIds
      .filter((toolId) => typeof toolId === "string")
      .map((toolId) => toolId.trim())
      .filter((toolId) => Boolean(toolId) && toolId !== "fs.workspaceOnly")
  );
}

export async function readAgentConfigList(
  snapshot?: MissionControlSnapshot,
  options: OpenClawCommandOptions = {}
) {
  let modernConfigError: unknown;

  try {
    const config = await getOpenClawAdapter().getConfig<unknown>(OPENCLAW_AGENT_CONFIG_PATH, options);
    const normalizedConfig = normalizeAgentConfigList(config);

    if (normalizedConfig) {
      return normalizedConfig;
    }
  } catch (error) {
    modernConfigError = error;
  }

  try {
    const legacyConfig = await getOpenClawAdapter().getConfig<unknown>(LEGACY_OPENCLAW_AGENT_CONFIG_PATH, options);
    const normalizedLegacyConfig = normalizeAgentConfigList(legacyConfig);

    if (normalizedLegacyConfig) {
      return normalizedLegacyConfig;
    }
  } catch (error) {
    if (!isMissingAgentConfigPathError(error, LEGACY_OPENCLAW_AGENT_CONFIG_PATH)) {
      throw error;
    }
  }

  if (modernConfigError && !isMissingAgentConfigPathError(modernConfigError, OPENCLAW_AGENT_CONFIG_PATH)) {
    throw modernConfigError;
  }

  return snapshot ? buildAgentConfigListFromSnapshot(snapshot) : [];
}

export async function writeAgentConfigList(
  configList: MutableAgentConfigEntry[],
  options: OpenClawCommandOptions = {}
) {
  const projected = configList.map((entry) => projectWorkspaceManagerDelegation(entry, configList));
  const entries = Object.fromEntries(
    projected
      .filter((entry) => entry.id.trim().length > 0)
      .map((entry) => [entry.id, serializeAgentConfigEntry(entry)])
  );

  try {
    await getOpenClawAdapter().setConfig(OPENCLAW_AGENT_CONFIG_PATH, entries, { ...options, strictJson: true });
  } catch (error) {
    if (!isMissingAgentConfigPathError(error, OPENCLAW_AGENT_CONFIG_PATH)) {
      throw error;
    }

    await getOpenClawAdapter().setConfig(LEGACY_OPENCLAW_AGENT_CONFIG_PATH, projected, {
      ...options,
      strictJson: true
    });
  }
}

const managedCoordinationTools = ["agents_list", "sessions_send"] as const;

export function projectWorkspaceManagerDelegation(
  manager: MutableAgentConfigEntry,
  roster: readonly MutableAgentConfigEntry[]
): MutableAgentConfigEntry {
  if (!isWorkspaceManager({ id: manager.id, kind: undefined }) || manager.kind === "system" || !path.isAbsolute(manager.workspace ?? "") ||
      !manager.skills?.includes(buildAgentPolicySkillId(manager.id))) return manager;

  const workspace = path.resolve(manager.workspace);
  const allowAgents = uniqueStrings(roster.flatMap((entry) => (
    entry.id !== manager.id && /^[a-z0-9_-]+$/.test(entry.id) && entry.kind !== "system" &&
    path.isAbsolute(entry.workspace ?? "") && path.resolve(entry.workspace) === workspace ? [entry.id] : []
  ))).sort();

  const tools = manager.tools;
  const allowedTools = tools?.allow ?? [];
  // Upgrade managers provisioned with the original empty roster. Later roster
  // changes only sync destinations; the operator still owns the tool policy.
  const legacyManager = manager.subagents?.allowAgents?.length === 0 &&
    allowedTools.includes("sessions_spawn") && allowedTools.includes("subagents") &&
    managedCoordinationTools.every((tool) => !allowedTools.includes(tool));

  return {
    ...manager,
    subagents: { ...manager.subagents, allowAgents },
    ...(legacyManager ? { tools: { ...tools, allow: uniqueStrings([...allowedTools, ...managedCoordinationTools]) } } : {})
  };
}

export async function updateAgentToolAssignments(
  agentId: string,
  assignments: AgentToolAssignmentUpdate,
  options: OpenClawCommandOptions = {}
) {
  const target = await readAgentCapabilityConfig(agentId, options);
  const tools = target.current.tools ?? {};
  const field = Array.isArray(tools.allow) && tools.allow.length > 0 ? "allow" : "alsoAllow";
  const previous = tools[field] ?? [];
  const removed = new Set(assignments.remove.map((id) => id.toLowerCase()));
  const next = uniqueStrings([...previous.filter((id) => !removed.has(id.toLowerCase())), ...assignments.add]);
  const nextTools = { ...tools };
  if (!jsonValuesEqual(previous, next)) {
    nextTools[field] = next;
    if (field === "alsoAllow") delete nextTools.allow;
  }
  if (assignments.profile === null) delete nextTools.profile;
  else if (assignments.profile !== undefined) nextTools.profile = assignments.profile;
  if (assignments.deny !== undefined || assignments.denyAdd?.length || assignments.denyRemove?.length) {
    const cleared = new Set(assignments.denyRemove?.map((id) => id.toLowerCase()));
    const deny = (assignments.deny ?? tools.deny ?? []).filter((id) => !cleared.has(id.toLowerCase()));
    const existingDeny = new Set(deny.map((id) => id.toLowerCase()));
    nextTools.deny = uniqueStrings([...deny, ...(assignments.denyAdd ?? []).filter((id) => !existingDeny.has(id.toLowerCase()))]);
  }
  if (jsonValuesEqual(tools, nextTools)) return { pending: false };

  if (field === "allow" && next.length === 0 && !nextTools.deny?.includes("*")) {
    throw new Error("An empty OpenClaw allowlist would inherit tool access. To block all tools, enter * under Denied tools.");
  }
  const changedArrays = (["allow", "alsoAllow", "deny"] as const)
    .filter((key) => !jsonValuesEqual(tools[key], nextTools[key]));
  return persistAgentCapabilityConfig(target, "tools", nextTools, options, (agent) =>
    [field, "profile", "deny"].every((key) => jsonValuesEqual(agent.tools?.[key], nextTools[key])),
    changedArrays
  );
}

export async function updateAgentSkillAssignments(agentId: string, skills: string[], options: OpenClawCommandOptions = {}) {
  const target = await readAgentCapabilityConfig(agentId, options);
  const existing = target.current.skills ?? [];
  const next = uniqueStrings([...normalizeDeclaredAgentSkills(skills), ...existing.filter(isAgentPolicySkillId)]);
  if (jsonValuesEqual(target.current.skills, next)) return { pending: false };
  return persistAgentCapabilityConfig(target, "skills", next, options, (agent) => jsonValuesEqual(agent.skills, next));
}

async function readAgentCapabilityConfig(agentId: string, options: OpenClawCommandOptions) {
  if (!/^[a-z0-9_-]+$/i.test(agentId)) throw new Error("OpenClaw agent id is invalid.");
  const adapter = getOpenClawAdapter();
  const snapshot = await adapter.getConfigSnapshot?.({ ...options, timeoutMs: 10_000 });
  const baseHash = snapshot?.hash ?? snapshot?.configRevisionHash;
  const agents = snapshot?.config?.agents;
  if (!baseHash || !isObjectRecord(agents)) {
    throw new Error("OpenClaw could not verify the agent configuration. Reopen the editor and retry.");
  }

  const entries = normalizeAgentConfigList(agents.entries ?? agents.list) ?? [];
  const index = entries.findIndex((agent) => agent.id === agentId);
  const current = entries[index];
  if (!current) throw new Error("This agent has no OpenClaw configuration entry.");
  const entryPath = isObjectRecord(agents.entries) ? `agents.entries.${agentId}` : `agents.list[${index}]`;
  return { adapter, baseHash, current, entryPath };
}

async function persistAgentCapabilityConfig(
  target: Awaited<ReturnType<typeof readAgentCapabilityConfig>>,
  field: "skills" | "tools",
  value: string[] | MutableAgentToolsConfig,
  options: OpenClawCommandOptions,
  matches: (agent: MutableAgentConfigEntry) => boolean,
  changedArrays: readonly string[] = []
) {
  const configPath = `${target.entryPath}.${field}`;
  let timeoutError: unknown;
  try {
    const result = await target.adapter.setConfig(configPath, value, {
      ...options, baseHash: target.baseHash,
      replacePaths: [configPath, ...changedArrays.map((key) => `${configPath}.${key}`)],
      strictJson: true, timeoutMs: 15_000
    });
    if (result.metadata?.pending === true) return { pending: true };
  } catch (error) {
    if (normalizeClientError(error).kind !== "timeout") throw error;
    timeoutError = error;
  }

  const persisted = (await readAgentConfigList(undefined, { ...options, timeoutMs: 10_000 }))
    .find((entry) => entry.id === target.current.id);
  if (!persisted || !matches(persisted)) {
    throw timeoutError ?? new Error("OpenClaw did not confirm the saved assignments. Reopen the editor to check the current policy.");
  }
  return { pending: false };
}

export function filterAgentConfigEntriesForWorkspace(
  configList: MutableAgentConfigEntry[],
  workspacePath: string,
  agentIds: ReadonlySet<string>
) {
  return configList.filter((entry) => !isAgentConfigEntryForWorkspace(entry, workspacePath, agentIds));
}

export function isAgentConfigEntryForWorkspace(
  entry: MutableAgentConfigEntry,
  workspacePath: string,
  agentIds: ReadonlySet<string>
) {
  const normalizedWorkspacePath = path.resolve(workspacePath);
  const entryWorkspace = typeof entry.workspace === "string" && entry.workspace.trim().length > 0
    ? path.resolve(entry.workspace)
    : null;

  return entryWorkspace === normalizedWorkspacePath || agentIds.has(entry.id);
}

export async function removeWorkspaceAgentConfigEntries(
  workspacePath: string,
  agentIds: ReadonlySet<string>,
  options: OpenClawCommandOptions = {}
) {
  const adapter = getOpenClawAdapter();
  adapter.invalidateReadCache?.();

  const configList = await readAgentConfigList(undefined, options);
  const nextConfigList = filterAgentConfigEntriesForWorkspace(configList, workspacePath, agentIds);

  if (nextConfigList.length !== configList.length) {
    await writeAgentConfigList(nextConfigList, options);
  }

  adapter.invalidateReadCache?.();
  const verifiedConfigList = await readAgentConfigList(undefined, options);
  const remainingConfigList = verifiedConfigList.filter((entry) =>
    isAgentConfigEntryForWorkspace(entry, workspacePath, agentIds)
  );

  if (remainingConfigList.length > 0) {
    const remainingAgentIds = remainingConfigList
      .map((entry) => entry.id)
      .filter(Boolean)
      .slice(0, 3)
      .join(", ");
    const suffix = remainingConfigList.length > 3 ? "…" : "";

    throw new Error(
      `OpenClaw still reports ${remainingConfigList.length} agent configuration entr${remainingConfigList.length === 1 ? "y" : "ies"} for this workspace${remainingAgentIds ? ` (${remainingAgentIds}${suffix})` : ""}.`
    );
  }

  return {
    removedCount: configList.length - nextConfigList.length
  };
}

export async function upsertAgentConfigEntry(
  agentId: string,
  workspacePath: string,
  updates: {
    agentDir?: string | null;
    name?: string | null;
    description?: string | null;
    model?: string | null;
    heartbeat?: { every?: string } | null;
    skills?: string[];
    tools?: AgentToolPolicyInput | null;
    subagents?: { allowAgents: string[] };
    writeEntryOnly?: boolean;
    sandbox?: AgentSandboxInput | null;
    memorySearch?: AgentMemorySearchInput | null;
    identity?: {
      name?: string | null;
      emoji?: string | null;
      theme?: string | null;
      avatar?: string | null;
    } | null;
  },
  snapshot?: MissionControlSnapshot,
  timings?: TimingCollector,
  options: OpenClawCommandOptions = {}
) {
  const configList = await measureTiming(timings, "agent-config.read", () => readAgentConfigList(snapshot, options));
  const existingIndex = configList.findIndex((entry) => entry.id === agentId);
  const existingEntry = existingIndex >= 0 ? configList[existingIndex] : null;
  let nextEntry: MutableAgentConfigEntry =
    existingEntry
      ? { ...existingEntry }
      : {
          id: agentId,
          workspace: workspacePath
        };

  nextEntry.workspace = workspacePath;

  if (updates.agentDir !== undefined) {
    const nextAgentDir = normalizeOptionalValue(updates.agentDir);
    if (nextAgentDir) {
      nextEntry.agentDir = nextAgentDir;
    } else {
      delete nextEntry.agentDir;
    }
  }

  if (updates.name !== undefined) {
    const nextName = normalizeOptionalValue(updates.name);
    if (nextName) {
      nextEntry.name = nextName;
    } else {
      delete nextEntry.name;
    }
  }

  if (updates.description !== undefined) {
    const nextDescription = normalizeOptionalValue(updates.description);
    if (nextDescription) {
      nextEntry.description = nextDescription;
    } else {
      delete nextEntry.description;
    }
  }

  if (updates.model !== undefined) {
    const nextModel = normalizeOptionalValue(updates.model);
    if (nextModel) {
      nextEntry.model = nextModel;
    } else {
      delete nextEntry.model;
    }
  }

  if (updates.heartbeat?.every) {
    nextEntry.heartbeat = {
      every: updates.heartbeat.every
    };
  } else if (updates.heartbeat === null) {
    delete nextEntry.heartbeat;
  }

  if (Array.isArray(updates.skills) && updates.skills.length > 0) {
    nextEntry.skills = uniqueStrings(updates.skills);
  } else if (Array.isArray(updates.skills)) {
    delete nextEntry.skills;
  }

  if (updates.tools === null) {
    delete nextEntry.tools;
  } else if (updates.tools !== undefined) {
    const nextTools = mergeAgentToolsConfig(nextEntry.tools, updates.tools);

    if (nextTools) {
      nextEntry.tools = nextTools;
    } else {
      delete nextEntry.tools;
    }
  }

  if (updates.subagents) {
    nextEntry.subagents = { ...nextEntry.subagents, allowAgents: updates.subagents.allowAgents };
  }

  if (updates.sandbox === null) {
    delete nextEntry.sandbox;
  } else if (updates.sandbox !== undefined) {
    const nextSandbox = mergeAgentSandboxConfig(nextEntry.sandbox, updates.sandbox);

    if (nextSandbox) {
      nextEntry.sandbox = nextSandbox;
    } else {
      delete nextEntry.sandbox;
    }
  }

  if (updates.memorySearch === null) {
    delete nextEntry.memorySearch;
  } else if (updates.memorySearch !== undefined) {
    const nextMemorySearch = mergeAgentMemorySearchConfig(nextEntry.memorySearch, updates.memorySearch);

    if (nextMemorySearch) {
      nextEntry.memorySearch = nextMemorySearch;
    } else {
      delete nextEntry.memorySearch;
    }
  }

  if (updates.identity !== undefined) {
    if (updates.identity === null) {
      delete nextEntry.identity;
    } else {
      const identity = normalizeAgentIdentity(updates.identity);

      if (Object.keys(identity).length > 0) {
        nextEntry.identity = identity;
      } else {
        delete nextEntry.identity;
      }
    }
  }

  nextEntry = projectWorkspaceManagerDelegation(nextEntry, configList);
  if (existingIndex >= 0) {
    configList[existingIndex] = nextEntry;
  } else {
    configList.push(nextEntry);
  }

  if (existingEntry && jsonValuesEqual(existingEntry, nextEntry)) {
    return nextEntry;
  }

  await measureTiming(timings, "agent-config.write", async () => {
    if (updates.writeEntryOnly) {
      await getOpenClawAdapter().setConfig(
        `${OPENCLAW_AGENT_CONFIG_PATH}.${agentId}`, serializeAgentConfigEntry(nextEntry), { ...options, strictJson: true }
      );
    } else {
      await writeAgentConfigList(configList, options);
    }
  });
  return nextEntry;
}

function normalizeAgentIdentity(identity: {
  name?: string | null;
  emoji?: string | null;
  theme?: string | null;
  avatar?: string | null;
}) {
  const name = normalizeOptionalValue(identity.name);
  const emoji = normalizeOptionalValue(identity.emoji);
  const theme = normalizeOptionalValue(identity.theme);
  const avatar = normalizeOptionalValue(identity.avatar);

  return {
    ...(name ? { name } : {}),
    ...(emoji ? { emoji } : {}),
    ...(theme ? { theme } : {}),
    ...(avatar ? { avatar } : {})
  };
}

function mergeAgentToolsConfig(
  existing: MutableAgentToolsConfig | undefined,
  patch: AgentToolPolicyInput
): MutableAgentToolsConfig | null {
  const next: MutableAgentToolsConfig = existing ? { ...existing } : {};

  if (patch.profile !== undefined) {
    if (patch.profile === null) {
      delete next.profile;
    } else {
      next.profile = patch.profile;
    }
  }

  if (patch.allow !== undefined) {
    if (patch.allow === null) {
      delete next.allow;
    } else {
      next.allow = uniqueStrings(patch.allow.map((entry) => entry.trim()).filter(Boolean));
    }
  }

  if (patch.deny !== undefined) {
    if (patch.deny === null) {
      delete next.deny;
    } else {
      next.deny = uniqueStrings(patch.deny.map((entry) => entry.trim()).filter(Boolean));
    }
  }

  if (patch.openclaw) {
    next.openclaw = { autoApproveChanges: false };
  }

  if (patch.fs !== undefined) {
    if (patch.fs === null) {
      delete next.fs;
    } else {
      const nextFs = next.fs ? { ...next.fs } : {};

      if (patch.fs.workspaceOnly !== undefined) {
        nextFs.workspaceOnly = patch.fs.workspaceOnly;
      }

      if (Object.keys(nextFs).length > 0) {
        next.fs = nextFs;
      } else {
        delete next.fs;
      }
    }
  }

  return Object.keys(next).length > 0 ? next : null;
}

function mergeAgentSandboxConfig(
  existing: MutableAgentSandboxConfig | undefined,
  patch: AgentSandboxInput
): MutableAgentSandboxConfig | null {
  const next: MutableAgentSandboxConfig = existing ? { ...existing } : {};

  if (patch.mode === null) delete next.mode;
  else if (patch.mode !== undefined) next.mode = patch.mode;

  if (patch.scope === null) delete next.scope;
  else if (patch.scope !== undefined) next.scope = patch.scope;

  if (patch.workspaceAccess === null) delete next.workspaceAccess;
  else if (patch.workspaceAccess !== undefined) next.workspaceAccess = patch.workspaceAccess;

  return Object.keys(next).length > 0 ? next : null;
}

function mergeAgentMemorySearchConfig(
  existing: AgentMemorySearchConfig | undefined,
  patch: AgentMemorySearchInput
): AgentMemorySearchConfig | null {
  const next: AgentMemorySearchConfig = existing ? { ...existing } : {};

  if (patch.enabled !== undefined) {
    if (patch.enabled === null) {
      delete next.enabled;
    } else {
      next.enabled = patch.enabled;
    }
  }

  if (patch.sources !== undefined) {
    if (patch.sources === null) {
      delete next.sources;
    } else {
      next.sources = uniqueStrings(
        patch.sources.filter((source): source is "memory" | "sessions" => source === "memory" || source === "sessions")
      ) as Array<"memory" | "sessions">;
    }
  }

  return Object.keys(next).length > 0 ? next : null;
}

export async function applyAgentIdentity(
  agentId: string,
  workspacePath: string,
  identity: {
    name?: string;
    emoji?: string;
    theme?: string;
    avatar?: string;
    content?: string;
  },
  agentDir?: string,
  timings?: TimingCollector
) {
  const resolvedAgentDir = normalizeOptionalValue(agentDir) ?? buildWorkspaceAgentStatePath(workspacePath, agentId);
  const identityFilePath = path.join(resolvedAgentDir, "IDENTITY.md");
  const identityMarkdown =
    normalizeOptionalValue(identity.content) ??
    renderAgentIdentityMarkdownTemplate({
      name: normalizeOptionalValue(identity.name) ?? agentId,
      emoji: normalizeOptionalValue(identity.emoji),
      theme: normalizeOptionalValue(identity.theme),
      avatar: normalizeOptionalValue(identity.avatar)
    });

  await measureTiming(timings, "agent-identity.write-file", async () => {
    await mkdir(path.dirname(identityFilePath), { recursive: true });
    await writeFile(identityFilePath, identityMarkdown, "utf8");
  });
}

export async function writeAgentBootstrapFiles(
  agentId: string,
  workspacePath: string,
  files: AgentBootstrapFileInput[],
  agentDir?: string
) {
  const resolvedAgentDir = normalizeOptionalValue(agentDir) ?? buildWorkspaceAgentStatePath(workspacePath, agentId);

  await mkdir(resolvedAgentDir, { recursive: true });

  for (const file of files) {
    const filePath = path.join(resolvedAgentDir, file.path);

    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, file.content, "utf8");
  }
}

export async function preserveLegacyAgentContextFiles(
  agentId: string,
  workspacePath: string,
  agentDir?: string
) {
  const resolvedAgentDir = normalizeOptionalValue(agentDir) ?? buildWorkspaceAgentStatePath(workspacePath, agentId);
  const legacyFileNames = ["IDENTITY.md", "SOUL.md", "TOOLS.md", "HEARTBEAT.md"];
  const preservedPaths: string[] = [];

  for (const fileName of legacyFileNames) {
    try {
      await access(path.join(resolvedAgentDir, fileName));
      preservedPaths.push(path.join(resolvedAgentDir, fileName));
    } catch {
      // Missing legacy files are expected for newly provisioned agents.
    }
  }

  return preservedPaths;
}

export async function readAgentIdentityOverrides(agentDir?: string) {
  const resolvedAgentDir = normalizeOptionalValue(agentDir);

  if (!resolvedAgentDir) {
    return { name: null, emoji: null, theme: null, avatar: null };
  }

  const identityFilePath = path.join(resolvedAgentDir, "IDENTITY.md");

  try {
    const raw = await readFile(identityFilePath, "utf8");
    const parsed = parseAgentIdentityMarkdown(raw);

    return {
      name: parsed.name,
      emoji: parsed.emoji,
      theme: parsed.theme,
      avatar: parsed.avatar
    };
  } catch {
    return { name: null, emoji: null, theme: null, avatar: null };
  }
}

function buildAgentConfigListFromSnapshot(snapshot: MissionControlSnapshot) {
  return snapshot.agents.map((agent) => {
    const displayName = formatAgentDisplayName(agent);
    const identity = {
      name: displayName,
      ...(agent.identity.emoji ? { emoji: agent.identity.emoji } : {}),
      ...(agent.identity.theme ? { theme: agent.identity.theme } : {}),
      ...(agent.identity.avatar ? { avatar: agent.identity.avatar } : {})
    };

    const configEntry: MutableAgentConfigEntry = {
      id: agent.id,
      workspace: agent.workspacePath,
      agentDir: agent.agentDir,
      name: displayName
    };

    if (agent.modelId && agent.modelId !== "unassigned") {
      configEntry.model = agent.modelId;
    }

    if (agent.heartbeat.enabled && agent.heartbeat.every) {
      configEntry.heartbeat = {
        every: agent.heartbeat.every
      };
    }

    if (agent.skills.length > 0) {
      configEntry.skills = uniqueStrings(agent.skills);
    }

    if (agent.tools.includes("fs.workspaceOnly")) {
      configEntry.tools = {
        ...(agent.toolPolicy ?? {}),
        fs: {
          ...(agent.toolPolicy?.fs ?? {}),
          workspaceOnly: true
        }
      };
    } else if (agent.toolPolicy) {
      configEntry.tools = agent.toolPolicy;
    }

    if (agent.sandbox) {
      configEntry.sandbox = agent.sandbox;
    }

    if (agent.memorySearch) {
      configEntry.memorySearch = agent.memorySearch;
    }

    if (agent.workerProfile?.employment.mission) {
      configEntry.description = agent.workerProfile.employment.mission;
    }

    if (Object.keys(identity).length > 0) {
      configEntry.identity = identity;
    }

    if (agent.isDefault) {
      configEntry.default = true;
    }

    return configEntry;
  });
}

function normalizeAgentConfigList(value: unknown): MutableAgentConfigEntry[] | null {
  if (Array.isArray(value)) {
    return value as MutableAgentConfigEntry[];
  }

  if (!isObjectRecord(value)) {
    return null;
  }

  return Object.entries(value).flatMap(([id, entry]) => {
    if (!isObjectRecord(entry)) {
      return [];
    }

    return [{ ...entry, id } as MutableAgentConfigEntry];
  });
}

function serializeAgentConfigEntry(entry: MutableAgentConfigEntry) {
  const configEntry = { ...entry } as Record<string, unknown>;
  const memorySearch = configEntry.memorySearch;
  delete configEntry.id;
  delete configEntry.default;
  delete configEntry.memorySearch;
  const existingMemory = isObjectRecord(configEntry.memory) ? configEntry.memory : {};

  return {
    ...configEntry,
    ...(memorySearch
      ? {
          memory: {
            ...existingMemory,
            search: memorySearch
          }
        }
      : {})
  };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isMissingAgentConfigPathError(error: unknown, configPath: string) {
  const message = extractErrorMessage(error);
  return message.toLowerCase().replace(/\s+/g, " ").includes(`config path not found: ${configPath}`.toLowerCase());
}

function jsonValuesEqual(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}
