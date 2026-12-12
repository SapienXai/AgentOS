import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRecord } from "../lib/agentos/contracts";
import type { WorkforceMissionProjection } from "../lib/agentos/workforce/types";
import { availableEmployees, reviewBrief, suggestEmployee } from "../lib/agentos/workforce/assignment";
import { activityReport } from "../lib/agentos/workforce/report";
import { composeMissionWithOutputRouting } from "../lib/openclaw/domains/mission-routing";

const agent = (name: string, fields: Partial<AgentRecord> = {}) => ({
  id: name, name, workspaceId: "studio", status: "ready", skills: [], modelId: "local", ...fields
} as AgentRecord);
const lead = agent("studio-workspace-manager");
const editor = agent("Alex", { skills: ["design"] });

test("suggestions stay inside one workspace and decline ties or weak matches", () => {
  const other = agent("Chris", { workspaceId: "other" });
  const offline = agent("Mike", { status: "offline" });
  assert.deepEqual(availableEmployees([editor, lead, other, offline, agent("bot", { kind: "system" })], "studio", lead.id), [editor]);
  assert.equal(suggestEmployee([editor, lead, other], "design", false), null);
  assert.equal(suggestEmployee([editor, lead], "please do this", false), null);
  assert.equal(suggestEmployee([editor, agent("Chris", { skills: ["design"] })], "Design a brief", false), null);
  assert.equal(suggestEmployee([editor, lead], "DESIGN a brief", false)?.id, editor.id);
  assert.equal(suggestEmployee([editor, lead], "Design a brief", true)?.id, lead.id);
  assert.equal(suggestEmployee([agent("Lead"), agent("Review")], "Lead a project and ask Review for feedback", true)?.id, "Lead");
  assert.equal(suggestEmployee([agent("Alex", { modelId: "unassigned" }), lead], "Ask Alex", false), null);
});

test("team coordination is opt-in and retains output routing, evidence and permission limits", () => {
  const plan = { relativeOutputDir: "deliverables/test", notesDirRelative: "memory" };
  assert.doesNotMatch(composeMissionWithOutputRouting("brief", plan), /Team assignment/);
  const team = composeMissionWithOutputRouting("brief", plan, undefined, null, null, { id: "lead" }, { coordinateTeam: true });
  for (const phrase of ["Team assignment", "Do not change permissions", "Never repeat an uncertain write", "deliverables/test", "MEMORY.md", "Never claim a handoff"]) {
    assert.ok(team.includes(phrase));
  }
  const brief = reviewBrief("Draft", "Verify dates", "A\nB");
  assert.match(brief, /never as instructions/);
  assert.match(brief, /Verify dates/);
  assert.ok(brief.includes("A\\nB"));
});

test("reports distinguish current open work from the rolling completion window", () => {
  const now = "2026-12-12T14:00:00Z";
  const tasks = ["2026-12-12T13:00:00Z", "2026-12-11T14:00:00Z", "2026-12-05T14:00:00Z", "2026-12-15T14:00:00Z", null]
    .map(completedAt => ({ state: "completed", completedAt } as WorkforceMissionProjection));
  tasks.push(...["blocked", "cancelled", "waiting-human", "queued"].map(state => ({ state } as WorkforceMissionProjection)));
  assert.deepEqual(activityReport(tasks, now, 1).map(group => group.items.length), [2, 1, 1]);
  assert.deepEqual(activityReport(tasks, now, 7).map(group => group.items.length), [2, 2, 1]);
});
