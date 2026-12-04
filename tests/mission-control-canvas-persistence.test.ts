import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  extractPersistedNodePositions,
  getNodePositionsStorageKey,
  parseBackgroundActivityVisibility,
  parsePersistedNodePositions,
  parseWorkspaceTaskCardFilters,
  workspaceTaskCardFiltersStorageKey
} from "@/components/mission-control/canvas.persistence";
import { mergeNodePositions } from "@/components/mission-control/canvas.layout";
import type { CanvasNode } from "@/components/mission-control/canvas-types";
import { managerSetupTopics } from "@/components/mission-control/workspace-manager-actions";

test("workspace task filters retain valid per-workspace selections", () => {
  assert.deepEqual(
    parseWorkspaceTaskCardFilters(JSON.stringify({
      "workspace-a": "active",
      "workspace-b": "hidden",
      "workspace-c": "all",
      invalid: "running"
    })),
    {
      "workspace-a": "active",
      "workspace-b": "hidden",
      "workspace-c": "all"
    }
  );
  assert.deepEqual(parseWorkspaceTaskCardFilters("not-json"), {});
  assert.match(workspaceTaskCardFiltersStorageKey, /^mission-control-/);
  assert.match(getNodePositionsStorageKey("all"), /node-positions:v4:all$/);
});

test("Mission Canvas hydrates and persists the workspace run filter", async () => {
  const source = await readFile("components/mission-control/canvas.tsx", "utf8");
  const shell = await readFile("components/mission-control/mission-control-shell.tsx", "utf8");

  assert.match(source, /readWorkspaceTaskCardFilters\(\)/);
  assert.match(source, /writeWorkspaceTaskCardFilters\(workspaceTaskCardFilters\)/);
  assert.match(shell, /workspaceTaskCardFiltersStorageKey/);
});


test("background visibility defaults off and accepts only boolean workspace preferences", () => {
  assert.deepEqual(parseBackgroundActivityVisibility(null), {});
  assert.deepEqual(parseBackgroundActivityVisibility("invalid"), {});
  assert.deepEqual(parseBackgroundActivityVisibility("[]"), {});
  assert.deepEqual(parseBackgroundActivityVisibility(JSON.stringify({a:true,b:false,c:"true",d:1,"":true})), {a:true,b:false});
});

test("moved onboarding starters and manager tasks keep their positions through a snapshot and reload", () => {
  const topic = managerSetupTopics[0];
  const suggestion: Extract<CanvasNode, { type: "manager-action" }> = {
    id: "manager-setup:v2:project:project-workspace-manager:brief",
    type: "manager-action",
    position: { x: 200, y: 80 },
    data: { topic, workspaceId: "project", agentId: "project-workspace-manager", disabled: false, onRequest() {} }
  };
  const task = {
    id: "task-id",
    type: "task",
    position: { x: 350, y: 500 },
    data: { task: { workspaceId: "project", key: "session:task-a", metadata: {} }, managerCanvas: true }
  } as Extract<CanvasNode, { type: "task" }>;
  const graph = mergeNodePositions([suggestion, task], [
    { ...suggestion, position: { x: 160, y: 90 } },
    { ...task, position: { x: 320, y: 450 } }
  ]);

  assert.deepEqual(parsePersistedNodePositions(JSON.stringify(extractPersistedNodePositions(graph))), {
    "manager-setup:v2:project:project-workspace-manager:brief": suggestion.position,
    "manager-task:project:session:task-a": task.position
  });
});
