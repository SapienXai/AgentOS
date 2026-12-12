import { NextResponse } from "next/server";
import { z } from "zod";

import { getWorkforceMissionDetail } from "@/lib/agentos/application/workforce-service";
import { canAcceptDelivery } from "@/lib/agentos/workforce/delivery";
import { getMissionControlSnapshot } from "@/lib/openclaw/application/mission-control-service";
import { readTaskReviews, writeTaskReview } from "@/lib/agentos/application/task-review-service";
import { resolveTaskReviewKey } from "@/lib/agentos/workforce/task-review";
import { requireAgentOsProductPermission } from "@/lib/security/agentos-product-authorization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const taskReviewSchema = z.object({
  taskId: z.string().trim().min(1).max(240),
  dispatchId: z.string().trim().min(1).max(240).optional().nullable(),
  version: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  status: z.enum(["accepted", "retried", "dismissed"]),
  action: z.string().trim().min(1).max(512)
});

export async function GET(request: Request) {
  const authorization = await requireAgentOsProductPermission(request, "runtime.inspect");
  if ("response" in authorization) return authorization.response;

  try {
    const snapshot = await getMissionControlSnapshot({ includeHidden: false });
    const tasks = snapshot.tasks;
    const keys = tasks.map(resolveTaskReviewKey);
    const reviews = await readTaskReviews(authorization.actor.actorId, keys);
    return NextResponse.json({ reviews }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Unable to load task review history." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const authorization = await requireAgentOsProductPermission(request, "runtime.inspect");
  if ("response" in authorization) return authorization.response;

  const parsed = taskReviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid task review decision." }, { status: 400 });
  }

  try {
    const snapshot = await getMissionControlSnapshot({ includeHidden: false });
    const task = snapshot.tasks.find((candidate) => candidate.id === parsed.data.taskId);
    if (!task) return NextResponse.json({ error: "Task was not found." }, { status: 404 });
    if (parsed.data.dispatchId && parsed.data.dispatchId !== task.dispatchId) {
      return NextResponse.json({ error: "The task identity does not match the requested dispatch." }, { status: 409 });
    }

    let version: string | undefined;
    if (parsed.data.status === "accepted") {
      if (task.status !== "completed") {
        return NextResponse.json({ error: "Wait for the task to finish before accepting it." }, { status: 409 });
      }
      if (task.dispatchId || parsed.data.version) {
        const current = await getWorkforceMissionDetail(task.dispatchId || "task:" + task.id, { snapshot });
        if (!current || current.rootTaskId !== task.id || !canAcceptDelivery(current) ||
            (parsed.data.version && current.deliverable?.version !== parsed.data.version)) {
          return NextResponse.json({ error: "The result changed or is incomplete. Refresh and check the latest output." }, { status: 409 });
        }
        version = current.deliverable?.version;
      }
    }
    const review = await writeTaskReview({
      version,
      actorId: authorization.actor.actorId,
      taskId: task.id,
      taskKey: resolveTaskReviewKey(task),
      status: parsed.data.status,
      action: parsed.data.action
    });
    return NextResponse.json({ review }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Unable to save the task review decision." }, { status: 503 });
  }
}
