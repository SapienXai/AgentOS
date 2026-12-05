import assert from "node:assert/strict";
import test from "node:test";

import { buildOpenClawCronAddParams, normalizeOpenClawOperationJob, normalizeOpenClawOperationRuns } from "@/lib/agentos/application/operations-service";
import { groupAutomationJobs } from "@/lib/agentos/operations/automation-cards";
import type { OperationsSnapshot } from "@/lib/agentos/operations/types";
import { buildOperationTaskProjections } from "@/lib/openclaw/domains/operation-task-projection";
import { automationExecutionIdentityFromCron } from "@/lib/openclaw/domains/execution-identity";

test("native cron add parameters preserve AgentOS idempotency without custom legacy fields", () => {
  const params = buildOpenClawCronAddParams({
    name: "Hourly digest",
    agentId: "main",
    workspaceId: "workspace-a",
    prompt: "Summarize the workspace.",
    idempotencyKey: "planner-hourly",
    trigger: { kind: "every", everyMs: 3_600_000 },
    context: { sessionTarget: "isolated" }
  });

  assert.equal(params.declarationKey, "agentos:automation:planner-hourly");
  assert.deepEqual(params.schedule, { kind: "every", everyMs: 3_600_000 });
  assert.deepEqual(params.payload, {
    kind: "agentTurn",
    message: "Summarize the workspace.",
    model: undefined,
    thinking: undefined,
    lightContext: false
  });
  assert.equal(params.sessionTarget, "isolated");
});

test("cron run normalization preserves exact run/session identity and provenance", () => {
  const [run] = normalizeOpenClawOperationRuns({ entries: [{
    jobId: "job-1",
    runId: "run-1",
    status: "ok",
    completionStatus: "succeeded",
    sessionKey: "agent:main:cron:job-1:run:session-1",
    sessionId: "session-1",
    runAtMs: 1_700_000_000_000,
    ts: 1_700_000_001_000
  }] }, "job-1");

  assert.equal(run.id, "run-1");
  assert.equal(run.cronRunId, "run-1");
  assert.equal(run.sessionKey, "agent:main:cron:job-1:run:session-1");
  assert.equal(run.sessionId, "session-1");
  assert.equal(run.identityProvenance, "authoritative");
  assert.equal(run.sourceOfTruth, "openclaw.cron.runs");
  assert.equal(run.completionStatus, "succeeded");
});

test("automation execution identity never treats an AgentOS key as an OpenClaw run", () => {
  const identity = automationExecutionIdentityFromCron({
    automationId: "agentos:automation:one",
    cronJobId: "job-1",
    sessionKey: "agent:main:cron:job-1:run:session-1",
    sessionId: "session-1"
  });

  assert.equal(identity.automationId, "agentos:automation:one");
  assert.equal(identity.cronJobId, "job-1");
  assert.equal(identity.cronRunId, null);
  assert.equal(identity.runId, null);
  assert.equal(identity.sourceOfTruth, "openclaw.cron.job");
  assert.equal(identity.provenance, "correlated");
});

test("dated automation slots group only with the same native owner and declaration series", () => {
  const normalize = (id: string, hour: string, sessionKey = "agent:project:owner", date = "2026-12-06", family = "company-pilot") =>
    normalizeOpenClawOperationJob({
      id, name: `Company pilot · 6 December · ${hour}:00`, agentId: "project",
      declarationKey: `${family}-${date.replaceAll("-", "")}-${hour}`,
      owner: { sessionKey }, configRevision: `revision-${id}`,
      schedule: { kind: "at", at: `${date}T${hour}:00:00.000Z` },
      payload: { kind: "agentTurn", message: `Instruction ${id}` }
    }, {}, true, true);
  const first = normalize("native-1", "10");
  const later = normalize("native-2", "11");
  const otherOwner = normalize("native-3", "12", "agent:project:another-owner");
  const otherDate = normalize("native-4", "10", undefined, "2026-12-07");
  const groups = groupAutomationJobs([later, first, otherOwner, otherDate]);
  assert.deepEqual(groups.map(({ count }) => count), [2, 1, 1]);
  assert.equal(groups[0]?.name, "Company pilot");
  assert.deepEqual(groups[0]?.jobs.map(({ id, prompt, configRevision }) => [id, prompt, configRevision]), [
    ["native-1", "Instruction native-1", "revision-native-1"],
    ["native-2", "Instruction native-2", "revision-native-2"]
  ]);
  const explicit = [normalize("a", "10", undefined, undefined, "agentos-series:pilot"),
    normalize("b", "10", undefined, "2026-12-07", "agentos-series:pilot")];
  assert.equal(groupAutomationJobs(explicit)[0]?.count, 2);

  const jobs = [first, later];
  const taskProjections = buildOperationTaskProjections({ jobs, runs: [] } as unknown as OperationsSnapshot,
    [{ id: "project", name: "Manager" } as Parameters<typeof buildOperationTaskProjections>[1][number]]);
  assert.deepEqual(taskProjections.map(({ id }) => id), ["operation:native-1", "operation:native-2"]);
  assert.deepEqual(taskProjections.map(({ metadata }) => metadata.automationCard),
    Array(2).fill({ id: groups[0]?.id, name: "Company pilot", agentId: "project", workspaceId: null, status: "scheduled", nextRunAt: null, count: 2 }));
});
