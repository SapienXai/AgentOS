import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { setOpenClawAdapterForTesting, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import {
  buildWorkspaceAgentStatePath,
  preserveLegacyAgentContextFiles,
  projectWorkspaceManagerDelegation,
  updateAgentSkillAssignments,
  updateAgentToolAssignments,
  upsertAgentConfigEntry,
  writeAgentConfigList,
  type MutableAgentConfigEntry
} from "@/lib/openclaw/domains/agent-config";

const tempRoots: string[] = [];

afterEach(async () => {
  setOpenClawAdapterForTesting(null);
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("workspace manager delegation tracks exact teammates and preserves unrelated permissions", () => {
  const manager: MutableAgentConfigEntry = {
    id: "project-workspace-manager",
    workspace: "/projects/one",
    skills: ["agent-policy-project-workspace-manager"],
    tools: { allow: ["sessions_spawn", "subagents", "browser"], deny: ["exec"], fs: { workspaceOnly: true } },
    subagents: { allowAgents: [], maxConcurrent: 2 }
  };
  const builder = { id: "builder", workspace: "/projects/one" };
  const otherProject = { id: "other", workspace: "/projects/two" };
  const system = { id: "system-agent", kind: "system", workspace: "/projects/one" };
  const migrated = projectWorkspaceManagerDelegation(manager, [manager, builder, otherProject, system]);
  assert.deepEqual(migrated.subagents, { allowAgents: ["builder"], maxConcurrent: 2 });
  assert.deepEqual(migrated.tools, {
    allow: ["sessions_spawn", "subagents", "browser", "agents_list", "sessions_send"], deny: ["exec"], fs: { workspaceOnly: true }
  });
  const moved = projectWorkspaceManagerDelegation(migrated, [migrated, { ...builder, workspace: "/projects/two" }]);
  assert.deepEqual(moved.subagents?.allowAgents, []);
  assert.deepEqual(moved.tools, migrated.tools);
  assert.equal(projectWorkspaceManagerDelegation(builder, [manager, builder]), builder);
  const unmanaged = { ...manager, skills: [] };
  assert.equal(projectWorkspaceManagerDelegation(unmanaged, [unmanaged, builder]), unmanaged);
});

test("writing the native roster enrolls a new teammate and removes a deleted teammate", async () => {
  let entries: Record<string, Omit<MutableAgentConfigEntry, "id">> = {
    "one-workspace-manager": {
      workspace: "/projects/one", skills: ["agent-policy-one-workspace-manager"],
      tools: { allow: ["agents_list", "sessions_send", "sessions_spawn"] }, subagents: { allowAgents: [] }
    },
    "other-worker": { workspace: "/projects/other" }
  };
  setOpenClawAdapterForTesting({
    async getConfig() { return entries; },
    async setConfig(pathName: string, value: typeof entries) {
      assert.equal(pathName, "agents.entries");
      entries = value;
      return { stdout: "", stderr: "" };
    }
  } as unknown as OpenClawAdapter);

  await upsertAgentConfigEntry("one-builder", "/projects/one", { name: "Builder" });
  assert.deepEqual(entries["one-workspace-manager"]?.subagents, { allowAgents: ["one-builder"] });
  await writeAgentConfigList(Object.entries(entries).flatMap(([id, entry]) => id === "one-builder"
    ? [] : [{ ...entry, id } as MutableAgentConfigEntry]));
  assert.deepEqual(entries["one-workspace-manager"]?.subagents, { allowAgents: [] });
});

test("tool editor updates the native grant without replacing unrelated restrictions", async () => {
  const agent = {
    workspace: "/workspace",
    tools: { allow: ["read", "write"], deny: ["exec"], fs: { workspaceOnly: true }, openclaw: { autoApproveChanges: false } }
  };
  const otherAgent = { workspace: "/workspace", tools: { allow: ["browser"], deny: ["write"] } };
  const entries = { "agent-1": agent, "agent-2": otherAgent };
  setOpenClawAdapterForTesting({
    async getConfigSnapshot() { return { hash: "config-1", config: { agents: { entries } } }; },
    async getConfig() { return entries; },
    async setConfig(pathName: string, value: typeof agent.tools, options: { baseHash?: string; replacePaths?: string[] }) {
      assert.equal(pathName, "agents.entries.agent-1.tools");
      assert.equal(options.baseHash, "config-1");
      if (agent.tools.deny.some((tool) => !value.deny.includes(tool))) {
        assert.ok(options.replacePaths?.includes("agents.entries.agent-1.tools.deny"));
      }
      agent.tools = value;
      return { stdout: "", stderr: "" };
    }
  } as unknown as OpenClawAdapter);

  await updateAgentToolAssignments("agent-1", { add: ["browser"], remove: ["write"] });
  assert.deepEqual(agent.tools, { allow: ["read", "browser"], deny: ["exec"], fs: { workspaceOnly: true }, openclaw: { autoApproveChanges: false } });
  await updateAgentToolAssignments("agent-1", { add: [], remove: [], denyAdd: ["browser", "docs__*"] });
  await updateAgentToolAssignments("agent-1", { add: [], remove: [], denyAdd: ["browser"] });
  assert.deepEqual(agent.tools.deny, ["exec", "browser", "docs__*"]);
  await updateAgentToolAssignments("agent-1", { add: [], remove: [], denyRemove: ["browser", "docs__*"] });
  assert.deepEqual(agent.tools.deny, ["exec"]);
  assert.deepEqual(otherAgent.tools, { allow: ["browser"], deny: ["write"] });
  await assert.rejects(updateAgentToolAssignments("agent-1", { add: [], remove: ["read", "browser"] }), /inherit tool access/);
  await updateAgentToolAssignments("agent-1", { add: [], remove: ["read", "browser"], profile: "coding", deny: ["*"] });
  assert.deepEqual(agent.tools, { allow: [], profile: "coding", deny: ["*"], fs: { workspaceOnly: true }, openclaw: { autoApproveChanges: false } });
});

test("tool editor adds and revokes supplemental grants without replacing the inherited profile", async () => {
  const agent = { workspace: "/workspace", tools: { profile: "coding", alsoAllow: ["web_fetch"] } };
  const entries = { "agent-1": agent };
  setOpenClawAdapterForTesting({
    async getConfigSnapshot() { return { hash: "config-2", config: { agents: { entries } } }; },
    async getConfig() { return entries; },
    async setConfig(_pathName: string, value: typeof agent.tools) {
      agent.tools = value;
      return { stdout: "", stderr: "" };
    }
  } as unknown as OpenClawAdapter);

  await updateAgentToolAssignments("agent-1", { add: ["browser"], remove: [] });
  assert.deepEqual(agent.tools, { profile: "coding", alsoAllow: ["web_fetch", "browser"] });
  await updateAgentToolAssignments("agent-1", { add: [], remove: ["browser"] });
  assert.deepEqual(agent.tools, { profile: "coding", alsoAllow: ["web_fetch"] });
});

test("skill editor confirms the native assignment after a late Gateway response", async () => {
  const agent = { workspace: "/workspace", skills: ["old-skill", "agent-policy-agent-1"], tools: { allow: ["read"] } };
  const entries = { "agent-1": agent };
  setOpenClawAdapterForTesting({
    async getConfigSnapshot() { return { hash: "config-3", config: { agents: { entries } } }; },
    async getConfig() { return entries; },
    async setConfig(pathName: string, value: string[]) {
      assert.equal(pathName, "agents.entries.agent-1.skills");
      agent.skills = value;
      throw new Error("OpenClaw Gateway request config.patch timed out");
    }
  } as unknown as OpenClawAdapter);

  assert.deepEqual(await updateAgentSkillAssignments("agent-1", ["new-skill"]), { pending: false });
  assert.deepEqual(agent.skills, ["new-skill", "agent-policy-agent-1"]);
  assert.deepEqual(agent.tools, { allow: ["read"] });
});

test("agent provisioning preserves existing legacy agent context files", async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "agentos-agent-config-"));
  tempRoots.push(tempRoot);
  const workspacePath = path.join(tempRoot, "workspace");
  const agentDir = buildWorkspaceAgentStatePath(workspacePath, "agent-1");
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, "TOOLS.md"), "# Custom tool notes\n");
  await writeFile(path.join(agentDir, "HEARTBEAT.md"), "# Custom watch notes\n");

  const preserved = await preserveLegacyAgentContextFiles("agent-1", workspacePath, agentDir);

  assert.deepEqual(preserved.sort(), [
    path.join(agentDir, "HEARTBEAT.md"),
    path.join(agentDir, "TOOLS.md")
  ]);
  assert.equal(await readFile(path.join(agentDir, "TOOLS.md"), "utf8"), "# Custom tool notes\n");
  await access(path.join(agentDir, "HEARTBEAT.md"));
});

test("agent config upsert preserves omitted fields while updating identity and model", async () => {
  let config: Record<string, Omit<MutableAgentConfigEntry, "id">> = {
    "agent-1": {
      workspace: "/workspace",
      agentDir: "/workspace/.openclaw/agents/agent-1/agent",
      name: "Agent One",
      model: "openai/old",
      identity: {
        name: "Agent One",
        emoji: "A"
      }
    }
  };

  setOpenClawAdapterForTesting({
    async getConfig(pathName: string) {
      assert.equal(pathName, "agents.entries");
      return config;
    },
    async setConfig(pathName: string, value: unknown) {
      assert.equal(pathName, "agents.entries");
      config = value as Record<string, Omit<MutableAgentConfigEntry, "id">>;
      return { stdout: "", stderr: "" };
    }
  } as unknown as OpenClawAdapter);

  await upsertAgentConfigEntry("agent-1", "/workspace", {
    model: "openai/new"
  });

  assert.deepEqual(config["agent-1"], {
    workspace: "/workspace",
    agentDir: "/workspace/.openclaw/agents/agent-1/agent",
    name: "Agent One",
    model: "openai/new",
    identity: {
      name: "Agent One",
      emoji: "A"
    }
  });

  await upsertAgentConfigEntry("agent-1", "/workspace", {
    identity: {
      name: "Agent Prime",
      theme: "violet"
    }
  });

  assert.equal(config["agent-1"]?.name, "Agent One");
  assert.deepEqual(config["agent-1"]?.identity, {
    name: "Agent Prime",
    theme: "violet"
  });
});

test("agent config maps only supported Worker Profile runtime fields and preserves unknown tool settings", async () => {
  let config: Record<string, Omit<MutableAgentConfigEntry, "id">> = {
    "agent-1": {
      workspace: "/workspace",
      tools: {
        alsoAllow: ["web_fetch"],
        fs: {
          workspaceOnly: false
        }
      },
      sandbox: {
        backend: "docker"
      }
    }
  };

  setOpenClawAdapterForTesting({
    async getConfig<TPayload>() {
      return config as TPayload;
    },
    async setConfig(_pathName: string, value: unknown) {
      config = value as Record<string, Omit<MutableAgentConfigEntry, "id">>;
      return { stdout: "", stderr: "" };
    }
  } as unknown as OpenClawAdapter);

  await upsertAgentConfigEntry("agent-1", "/workspace", {
    description: "Deliver a concise daily brief.",
    tools: {
      profile: "coding",
      allow: ["read", "write", "read"],
      deny: ["browser"],
      fs: { workspaceOnly: true }
    },
    sandbox: {
      mode: "all",
      scope: "agent",
      workspaceAccess: "ro"
    },
    memorySearch: {
      enabled: true,
      sources: ["memory", "sessions", "memory"]
    }
  });

  assert.deepEqual(config["agent-1"]?.tools, {
    alsoAllow: ["web_fetch"],
    profile: "coding",
    allow: ["read", "write"],
    deny: ["browser"],
    fs: {
      workspaceOnly: true
    }
  });
  assert.deepEqual(config["agent-1"]?.sandbox, {
    backend: "docker",
    mode: "all",
    scope: "agent",
    workspaceAccess: "ro"
  });
  const persistedMemory = config["agent-1"]?.memory as { search?: unknown } | undefined;
  assert.deepEqual(persistedMemory?.search, {
    enabled: true,
    sources: ["memory", "sessions"]
  });
  assert.equal(config["agent-1"]?.description, "Deliver a concise daily brief.");
});
