import { createHash } from "node:crypto";

import type { OpenClawListSessionsInput, OpenClawSessionsPayload } from "@/lib/openclaw/client/types";
import { delegatedSessionState, prettifyAgentName } from "@/lib/openclaw/domains/runtime-normalizer";
import { redactSecretText } from "@/lib/security/redaction";

type Child = {
  id: string;
  label: string;
  agent: string;
  state: ReturnType<typeof delegatedSessionState>;
};

export type ChatDelegation = { active: boolean; partial: boolean; items: Child[] };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const limit = 100;
const childKey = /^agent:([a-z0-9_-]{1,128}):subagent:[^:]+$/i;

function belongsToParent(row: Record<string, unknown>, parent: string) {
  return (row.spawnedBy === parent || row.parentSessionKey === parent) &&
    (row.spawnedBy == null || row.spawnedBy === parent) &&
    (row.parentSessionKey == null || row.parentSessionKey === parent);
}

// An existing Gateway lease may also deliver lifecycle changes. They can invalidate
// the parent snapshot, never supply a child's label or outcome to the browser.
export function isChatChildChange(event: string, payload: Record<string, unknown>, parent: string) {
  const key = payload.sessionKey ?? payload.key;
  return event === "sessions.changed" && typeof key === "string" && childKey.test(key) &&
    (payload.key == null || payload.key === key) && belongsToParent(payload, parent);
}

// The authenticated parent supplies membership. Never accept a key from the browser,
// enumerate the workspace or fetch a child's transcript.
export async function readChatDelegation(
  history: unknown,
  sessionKey: string,
  list: (input: OpenClawListSessionsInput) => Promise<OpenClawSessionsPayload>
): Promise<ChatDelegation | undefined> {
  if (!record(history) || !record(history.sessionInfo)) return;
  const info = history.sessionInfo;
  if (info.key !== sessionKey || (history.sessionKey != null && history.sessionKey !== sessionKey) ||
    !history.sessionId || info.sessionId !== history.sessionId) return;

  const keys = new Set<string>();
  const add = (key: unknown) => {
    if (typeof key === "string" && key !== sessionKey && childKey.test(key)) keys.add(key);
  };
  if (Array.isArray(info.childSessions)) info.childSessions.forEach(add);
  const swarm = record(info.swarm) ? info.swarm : undefined;
  let activeHint = info.hasActiveSubagentRun === true;
  let partial = false;
  if (swarm && Array.isArray(swarm.groups)) {
    if (typeof swarm.otherActiveGroups === "number" && swarm.otherActiveGroups > 0) {
      activeHint = true;
      partial = true;
    }
    for (const group of swarm.groups) {
      if (!record(group)) continue;
      const children = Array.isArray(group.children) ? group.children : [];
      for (const child of children) if (record(child)) add(child.sessionKey);
      const count = (value: unknown) => typeof value === "number" && value > 0 ? value : 0;
      const active = count(group.running) + count(group.queued);
      if (active + count(group.done) + count(group.failed) > children.length) {
        partial = true;
        if (active) activeHint = true;
      }
    }
  }
  if (!keys.size) return activeHint || partial ? { items: [], active: activeHint, partial: true } : undefined;

  const items: Child[] = [];
  try {
    const result = await list({ spawnedBy: sessionKey, archived: "all", limit });
    const seen = new Set<string>();
    for (const row of result.sessions.slice(0, limit)) {
      const key = row.key;
      if (!key || !keys.has(key) || seen.has(key) ||
        !belongsToParent(row, sessionKey) ||
        (row.parentSessionId != null && row.parentSessionId !== history.sessionId)) continue;
      seen.add(key);
      const label = typeof row.label === "string" ? redactSecretText(row.label).trim() : "";
      items.push({
        id: createHash("sha256").update(key).digest("hex").slice(0, 16),
        agent: prettifyAgentName(childKey.exec(key)?.[1]),
        label: label && !/agent:|[\r\n]|\[redacted\]/i.test(label) ? label.slice(0, 100) : `Subagent ${items.length + 1}`,
        state: delegatedSessionState(row)
      });
    }
    partial ||= items.length < keys.size || result.hasMore === true;
  } catch {
    // A denied or unavailable optional read must not fail the authorized parent chat.
    partial = true;
  }

  const active = items.some(item => item.state === "running" || item.state === "queued");
  return { items, active: active || activeHint, partial: partial || (activeHint && !active) };
}
