import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import {
  EMPLOYEE_TEMPLATES,
  type EmployeeHireResult,
  type EmployeeTemplate,
  type EmployeeTemplateReview,
  type EmployeeWorkReadiness
} from "@/lib/agentos/domains/employee-templates";
import { getOpenClawAdapter, type OpenClawAdapter } from "@/lib/openclaw/adapter/openclaw-adapter";
import type { OpenClawCommandOptions } from "@/lib/openclaw/client/types";
import { redactSecrets, redactSecretText } from "@/lib/security/redaction";
import { createAgent } from "@/lib/openclaw/application/agent-service";
import { getMissionControlSnapshot } from "@/lib/openclaw/application/mission-control-service";
import { getOpenClawStateRootPath } from "@/lib/openclaw/state/paths";
import { resolveGatewayUrl } from "@/lib/openclaw/client/native-ws-gateway-policy";
import { isLoopbackHost } from "@/lib/security/local-operator";
import { AGENTOS_WORKER_PROFILE_SCHEMA_VERSION } from "@/lib/agentos/worker-profile";

const packageName = z.string().max(180).regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/);
const exactVersion = z.string().max(100).regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/);
export const MAX_EMPLOYEE_TEMPLATE_ARCHIVE_BYTES = 1024 * 1024;
export const MAX_EMPLOYEE_TEMPLATE_REQUEST_BYTES = Math.ceil(MAX_EMPLOYEE_TEMPLATE_ARCHIVE_BYTES / 3) * 4 + 40_000;

const templateSource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("bundled"), id: z.string().max(70) }),
  z.strictObject({ kind: z.literal("clawhub"), packageName, version: exactVersion }),
  z.strictObject({
    kind: z.literal("archive"),
    archiveBase64: z.string().min(4).max(Math.ceil(MAX_EMPLOYEE_TEMPLATE_ARCHIVE_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
  })
]);
export const employeeTemplateRequest = z.discriminatedUnion("intent", [
  z.strictObject({
    intent: z.literal("review"),
    source: templateSource,
    fields: z.record(z.string().max(70), z.string().max(6000)).optional(),
    workspaceId: z.string().trim().min(1).max(180).optional(),
    objective: z.string().trim().max(1200).optional()
  }),
  z.strictObject({
    intent: z.literal("apply"), reviewId: z.string().uuid(),
    confirm: z.literal(true), dependencyConsent: z.boolean(),
    verifyRoutines: z.boolean().optional(), activateRoutines: z.boolean().optional()
  }),
  z.strictObject({ intent: z.literal("apply-workspace"), reviewId: z.string().uuid(), confirm: z.literal(true), dependencyConsent: z.boolean() }),
  z.strictObject({ intent: z.literal("status"), reviewId: z.string().uuid() })
]);

const text = z.string();
const requiredText = text.min(1);
const pluginGrant = z.record(z.string(), z.unknown());
const nativePluginReview = z.object({
  actionId: requiredText, pluginId: requiredText, ownerAction: z.enum(["install", "reuse"]),
  capabilityGrants: pluginGrant, capabilityGrantsByPluginId: z.record(z.string(), pluginGrant),
  reviewToken: requiredText, riskWarning: text.optional()
});
const skillReview = z.object({ actionId: requiredText, reviewToken: requiredText, riskWarning: requiredText });
const nativeSkillReview = z.discriminatedUnion("source", [
  skillReview.extend({ source: z.literal("bundled"), path: requiredText, digest: requiredText }),
  skillReview.extend({ source: z.literal("clawhub"), ref: requiredText })
]);
const nativePlan = z.object({
  operation: z.literal("add"), planIntegrity: requiredText,
  target: z.object({ agentId: requiredText, workspace: requiredText, name: packageName, targetVersion: exactVersion }),
  manifestDisclosure: z.object({
    source: z.object({ packageName, version: exactVersion, integrity: requiredText }),
    manifestJson: text.optional()
  }).optional(),
  reviewFiles: z.array(z.object({ path: requiredText, content: text.optional(), text: text.optional() })).optional(),
  actions: z.array(z.object({ kind: requiredText, id: requiredText, action: requiredText })),
  configuredAccess: z.object({ desired: z.object({
    tools: z.object({ allowed: z.array(text), explicitAllow: z.array(text).optional(), explicitDeny: z.array(text).optional() }),
    filesystem: z.object({ workspaceOnly: z.boolean() }).optional()
  }) }).optional(),
  scheduledJobs: z.object({ jobs: z.array(z.object({
    id: requiredText,
    proposed: z.object({
      enabled: z.boolean(),
      schedule: z.union([z.object({ cron: text, timezone: text.optional() }), z.object({ everyMs: z.number() })]),
      session: text.optional(), delivery: text.optional(), message: text.optional()
    }).optional()
  })) }).optional(),
  blockers: z.array(z.object({ message: requiredText })),
  pluginReviews: z.array(nativePluginReview),
  skillReviews: z.array(nativeSkillReview),
  riskAcknowledgementRequired: z.boolean(),
  trustWarning: text.optional()
});
const nativeResult = z.object({
  agentId: requiredText, workspace: requiredText, status: z.enum(["complete", "partial"]),
  sessionKey: requiredText.optional(),
  outcomes: z.object({
    automations: z.array(z.object({
      declarationId: requiredText, schedulerJobId: requiredText.optional(),
      status: requiredText, enabled: z.boolean().optional()
    }))
  }).optional(),
  readiness: z.object({ ready: z.boolean(), requirements: z.array(z.unknown()).optional() }).optional()
});
const agentList = z.object({ agents: z.array(z.object({ id: requiredText, workspace: text.optional() })) });
const agentFile = z.object({ file: z.object({ content: text.optional(), missing: z.boolean().optional() }) });
const effectiveTools = z.object({ groups: z.array(z.object({
  tools: z.array(z.object({ id: text, deniedBySession: z.boolean().optional() }))
})) });
const nativeJob = z.object({
  id: requiredText, agentId: requiredText, enabled: z.boolean(),
  sessionTarget: text.optional(), delivery: z.object({ mode: text }).optional(),
  payload: z.object({
    kind: z.literal("agentTurn"), message: requiredText, toolsAllow: z.array(text).optional(), timeoutSeconds: z.number().optional()
  }).passthrough(),
  schedule: z.object({ kind: requiredText, everyMs: z.number().optional(), expr: text.optional(), tz: text.optional() })
});

const workspaceTool = z.enum(["read", "write", "edit", "web_search", "web_fetch"]);
const nativeImpliedWorkspaceTools = new Set(["apply_patch", "skills_read"]);
const declarationId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,69}$/);
const workspaceRoutine = z.strictObject({
  id: declarationId, name: requiredText,
  enabled: z.literal(false), session: z.literal("isolated"), message: requiredText,
  schedule: z.strictObject({ cron: requiredText, timezone: requiredText })
});
const workspaceManifest = z.strictObject({
  schemaVersion: z.literal(1),
  agent: z.strictObject({
    id: declarationId, name: requiredText, description: requiredText,
    tools: z.strictObject({
      allow: z.array(workspaceTool).min(1),
      deny: z.array(text).default([]),
      fs: z.strictObject({ workspaceOnly: z.literal(true) })
    })
  }),
  metadata: z.strictObject({}).optional(),
  plugins: z.tuple([]).optional(),
  mcpServers: z.strictObject({}).optional(),
  workspace: z.strictObject({
    bootstrapFiles: z.strictObject({}).optional(), files: z.tuple([]).optional()
  }).optional(),
  skills: z.array(z.strictObject({ path: z.string().regex(/^skills\/[a-z0-9][a-z0-9-]{0,69}$/) })).max(12).default([]),
  automations: z.array(workspaceRoutine).max(1).default([])
});
const workspaceRoleConfig = z.object({
  workspace: requiredText, agentDir: requiredText, skills: z.array(text),
  tools: z.object({ allow: z.array(text), deny: z.array(text).default([]), fs: z.object({ workspaceOnly: z.literal(true) }) })
});
type WorkspaceRole = {
  workspaceId: string;
  name: string;
  description: string;
  instructions: string;
  workspaceInstructions: string;
  skills: { id: string; content: string }[];
  toolPolicy: z.infer<typeof workspaceManifest>["agent"]["tools"];
  routine?: z.infer<typeof workspaceRoutine>;
};
type WorkspaceRoleAuthorization = {
  create: OpenClawCommandOptions;
  config: OpenClawCommandOptions;
  schedule?: OpenClawCommandOptions;
};

type ReviewInput = Extract<z.infer<typeof employeeTemplateRequest>, { intent: "review" }>;
type ReviewScope = { actorId: string; connectionId: string };
type PendingReview = {
  scope: ReviewScope;
  expiresAt: number;
  agentId: string;
  workspace: string;
  params?: Record<string, unknown>;
  needsConsent: boolean;
  context?: string;
  tools: string[];
  work?: EmployeeTemplate["work"];
  routine?: EmployeeTemplate["routine"];
  routineTools: string[];
  routineIds: string[];
  intervals: Map<string, number>;
  workspaceRole?: WorkspaceRole;
  result?: EmployeeHireResult;
};

export class EmployeeTemplateError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function createEmployeeTemplateService(
  getAdapter: () => OpenClawAdapter = getOpenClawAdapter,
  now = Date.now
) {
  const reviews = new Map<string, PendingReview>();

  function getReview(id: string, scope: ReviewScope) {
    const review = reviews.get(id);
    if (!review || review.expiresAt <= now() || review.scope.actorId !== scope.actorId ||
      review.scope.connectionId !== scope.connectionId) {
      throw new EmployeeTemplateError("This review expired or the Gateway connection changed. Check Team before starting another hire.", 409);
    }
    return review;
  }

  function callNative(
    method: string, params: Record<string, unknown>, safety: "read" | "mutation",
    options: OpenClawCommandOptions = {}, scope?: ReviewScope
  ) {
    const adapter = getAdapter();
    if (!adapter.callNativeGateway) {
      throw new EmployeeTemplateError("Employee templates need an authenticated native OpenClaw Gateway.", 503);
    }
    if (scope && adapter.getConnectionIdentity &&
      adapter.getConnectionIdentity().connectionId !== scope.connectionId) {
      throw new EmployeeTemplateError("The Gateway connection changed. Check Team for the reviewed employee before continuing.", 409);
    }
    return adapter.callNativeGateway(method, params, { timeoutMs: 15_000, ...options }, safety);
  }

  async function inventory(agentId: string, workspace: string) {
    const { agents } = agentList.parse(await callNative("agents.list", {}, "read"));
    const existing = agents.find((agent) => agent.id === agentId);
    return { exists: Boolean(existing), visible: existing?.workspace === workspace };
  }

  async function review(input: ReviewInput, scope: ReviewScope): Promise<EmployeeTemplateReview> {
    const source = input.source;
    const bundled = source.kind === "bundled" ? EMPLOYEE_TEMPLATES.find(({ id }) => id === source.id) : undefined;
    if (source.kind === "bundled" && !bundled) throw new EmployeeTemplateError("Unknown employee template.");
    if (input.workspaceId && !bundled?.workspaceFields) {
      throw new EmployeeTemplateError("This template requires a dedicated workspace.");
    }
    if (!input.workspaceId && input.objective) throw new EmployeeTemplateError("Select a workspace for this objective.");
    const configuredTemplate = input.workspaceId && bundled
      ? { ...bundled, fields: bundled.fields.filter(({ id }) => bundled.workspaceFields?.includes(id)) }
      : bundled;
    const { context, intervals } = buildEmployeeContext(configuredTemplate, input.fields);
    const archive = source.kind === "archive" ? Buffer.from(source.archiveBase64, "base64")
      : bundled ? await readFile(path.join(process.cwd(), "employee-templates", bundled.id + ".tgz")) : undefined;
    if (archive && (archive.length > MAX_EMPLOYEE_TEMPLATE_ARCHIVE_BYTES || archive[0] !== 0x1f || archive[1] !== 0x8b)) {
      throw new EmployeeTemplateError("Choose a native OpenClaw .tgz archive of up to 1 MiB.");
    }
    const nativeSource = archive ? { kind: "upload", archiveBase64: archive.toString("base64") }
      : source.kind === "clawhub" ? { packageName: source.packageName, version: source.version } : null;
    if (!nativeSource) throw new EmployeeTemplateError("Invalid employee template source.");
    const prefix = bundled?.id ?? (source.kind === "clawhub" ? source.packageName.split("/").pop() : "employee") ?? "employee";
    const agentId = prefix.slice(0, 42).replace(/[._]/g, "-") + "-" + randomUUID().slice(0, 12);
    const plan = nativePlan.parse(await callNative("templates.add.plan", { source: nativeSource, agentId }, "read"));
    const identity = plan.manifestDisclosure?.source;
    const archiveIntegrity = archive ? "sha256:" + createHash("sha256").update(archive).digest("hex") : undefined;
    if (plan.target.agentId !== agentId || (source.kind === "clawhub" &&
      (plan.target.name !== source.packageName || plan.target.targetVersion !== source.version)) ||
      (archiveIntegrity && identity?.integrity !== archiveIntegrity) ||
      (identity && (identity.packageName !== plan.target.name || identity.version !== plan.target.targetVersion))) {
      throw new EmployeeTemplateError("OpenClaw returned a review for a different employee or release.", 409);
    }
    const plugins = plan.pluginReviews.filter((plugin) => plugin.ownerAction === "install");
    const acknowledgeCapabilities = plugins.map(({ actionId, pluginId, reviewToken, capabilityGrants, capabilityGrantsByPluginId, riskWarning }) => ({
      actionId, pluginId, reviewToken, capabilityGrants, capabilityGrantsByPluginId,
      ...(riskWarning ? { acknowledgeRiskWarning: true } : {})
    }));
    const acknowledgeSkillWarnings = plan.skillReviews.map((skill) => ({
      actionId: skill.actionId, source: skill.source, reviewToken: skill.reviewToken,
      ...(skill.source === "bundled" ? { path: skill.path, digest: skill.digest } : { ref: skill.ref }),
      acknowledgeRiskWarning: true
    }));
    const warnings = [
      plan.trustWarning,
      ...plugins.map((plugin) => plugin.riskWarning && `${plugin.pluginId}: ${plugin.riskWarning}`),
      ...plan.skillReviews.map((skill) => `${skill.source === "bundled" ? skill.path : skill.ref}: ${skill.riskWarning}`)
    ].filter((value): value is string => Boolean(value));
    const needsDependencyConsent = Boolean(input.workspaceId || plugins.length || acknowledgeSkillWarnings.length ||
      warnings.length || plan.riskAcknowledgementRequired);
    const blockers = plan.blockers.map(({ message }) => redactSecretText(message));
    const destination = input.workspaceId ? await resolveRoleWorkspace(input.workspaceId) : undefined;
    const workspaceRole = destination && bundled
      ? readWorkspaceRole(plan, bundled, destination.id, context, input.objective) : undefined;
    const schedules = (plan.scheduledJobs?.jobs ?? []).flatMap(({ id, proposed }) => {
      if (!proposed) return [];
      const interval = intervals.get(id);
      const schedule = interval ? `Every ${interval / 60_000} minutes`
        : "cron" in proposed.schedule
          ? [proposed.schedule.cron, proposed.schedule.timezone].filter(Boolean).join(" · ")
          : `Every ${proposed.schedule.everyMs / 1000} seconds`;
      return [{ id, enabled: proposed.enabled, schedule }];
    });
    const routineIds = bundled && schedules.every(({ enabled }) => !enabled)
      ? schedules.map(({ id }) => id) : [];
    const explicitTools = plan.configuredAccess?.desired.tools.explicitAllow ?? [];
    const routine = bundled?.routine;
    const routineTools = routine?.requiredTools.every((tool) => explicitTools.includes(tool)) ? routine.requiredTools : [];
    if ([...intervals.keys()].some((id) => !routineIds.includes(id))) {
      blockers.push("OpenClaw did not confirm the paused routine needed for the selected interval.");
    }
    if (workspaceRole?.routine && (!routineTools.length || !routine)) {
      blockers.push("OpenClaw did not confirm the tools required by the paused routine.");
    }
    const reviewId = blockers.length === 0 ? randomUUID() : null;
    if (reviewId) {
      for (const [id, pending] of reviews) {
        if (pending.expiresAt <= now()) reviews.delete(id);
      }
      if (reviews.size >= 24) throw new EmployeeTemplateError("Too many active template reviews. Try again shortly.", 429);
      reviews.set(reviewId, {
        scope, expiresAt: now() + 15 * 60_000, agentId, workspace: destination?.path ?? plan.target.workspace,
        params: {
          source: nativeSource, agentId, planIntegrity: plan.planIntegrity,
          ...(plan.riskAcknowledgementRequired ? { acknowledgeClawHubRisk: true } : {}),
          acknowledgeCapabilities, acknowledgeSkillWarnings
        },
        needsConsent: needsDependencyConsent, context, tools: bundled?.tools ?? [], work: bundled?.work,
        routine, routineTools, routineIds, intervals, workspaceRole
      });
    }

    return {
      reviewId, agentId, packageName: plan.target.name, version: plan.target.targetVersion,
      workspaceName: destination?.name,
      integrity: identity?.integrity,
      actions: plan.actions.filter(({ kind }) => !destination || (kind !== "workspace" && kind !== "workspaceFile"))
        .map(({ kind, id, action }) => ({ kind, id: redactSecretText(id), action })),
      files: (plan.reviewFiles ?? []).map(({ path, content, text }) =>
        ({ path, content: redactSecretText(content ?? text ?? "").slice(0, 60_000) })),
      manifest: plan.manifestDisclosure?.manifestJson
        ? redactManifest(plan.manifestDisclosure.manifestJson) : undefined,
      tools: plan.configuredAccess?.desired.tools.allowed ?? [],
      work: bundled?.work,
      routineTools,
      schedules,
      blockers, warnings: warnings.map(redactSecretText),
      plugins: plugins.map(({ pluginId, capabilityGrantsByPluginId }) => ({
        name: pluginId,
        capabilities: Object.entries(capabilityGrantsByPluginId).map(([id, grants]) =>
          `${id}: ${JSON.stringify(redactSecrets(grants))}`)
      })),
      needsDependencyConsent,
      canVerifyRoutines: !destination && routineIds.length > 0 && routineTools.length > 0
    };
  }

  async function status(id: string, scope: ReviewScope): Promise<EmployeeHireResult> {
    const pending = getReview(id, scope);
    if (!pending.result) throw new EmployeeTemplateError("The template review is awaiting confirmation.", 409);
    if (pending.result.state !== "uncertain") return pending.result;
    const observed = await inventory(pending.agentId, pending.workspace).catch(() => null);
    return observed?.visible ? {
      ...pending.result, state: "partial", visible: true,
      messages: ["OpenClaw retained the employee and its workspace. Check its files and automations before continuing."]
    } : pending.result;
  }

  async function apply(
    id: string, scope: ReviewScope, consent: boolean, options: OpenClawCommandOptions,
    verifyRoutines = false,
    workspaceAuthorization?: WorkspaceRoleAuthorization
  ) {
    const pending = getReview(id, scope);
    if (Boolean(pending.workspaceRole) !== Boolean(workspaceAuthorization)) {
      throw new EmployeeTemplateError("The hire must use the reviewed workspace placement.", 409);
    }
    if (pending.workspaceRole?.routine && !workspaceAuthorization?.schedule) {
      throw new EmployeeTemplateError("OpenClaw scheduler authorization is required for the reviewed routine.", 403);
    }
    if (pending.result) return status(id, scope);
    if (pending.needsConsent && !consent) {
      throw new EmployeeTemplateError("Review and acknowledge the exact template and dependency warnings before hiring.");
    }
    if (verifyRoutines && (!pending.routineIds.length || !pending.routineTools.length)) {
      throw new EmployeeTemplateError("This template has no bundled routines to verify during hiring.");
    }
    if (!pending.params) throw new EmployeeTemplateError("This template review has already been used.", 409);
    const { params, agentId, workspace, context, tools } = pending;
    // Consume before the first await. Native Add also reserves the exact agent id.
    pending.result = { state: "installing", agentId, visible: false, messages: ["OpenClaw is creating the employee."] };
    delete pending.params;
    delete pending.context;
    try {
      if ((await inventory(agentId, workspace)).exists) {
        return pending.result = {
          state: "conflict", agentId, visible: false,
          messages: ["That agent ID is already in use. Check Team before creating another employee."]
        };
      }
      if (pending.workspaceRole && workspaceAuthorization) {
        const role = pending.workspaceRole;
        if ((await resolveRoleWorkspace(role.workspaceId)).path !== workspace) {
          throw new Error("The reviewed workspace changed.");
        }
        const workspaceRoot = await realpath(workspace);
        for (const skill of role.skills) await checkReviewedSkill(workspaceRoot, skill);
        for (const skill of role.skills) await stageReviewedSkill(workspaceRoot, skill);
        const created = await createAgent({
          id: agentId, workspaceId: role.workspaceId, name: role.name,
          skills: role.skills.map(({ id }) => id), tools: role.toolPolicy.allow,
          toolPolicy: role.toolPolicy,
          heartbeat: { enabled: false },
          workerProfile: {
            schemaVersion: AGENTOS_WORKER_PROFILE_SCHEMA_VERSION,
            employment: { role: role.name, mission: role.description, behaviorInstructions: role.instructions }
          }
        }, { ...workspaceAuthorization.create, allowCliFallback: false }, async () => workspaceAuthorization.config);
        const { visible } = await inventory(agentId, workspace);
        if (!visible || !created.nativeConfirmed) throw new Error("OpenClaw did not confirm the employee in this workspace.");
        const messages = [...created.warnings];
        const configured = await confirmWorkspaceRoleConfig(agentId, workspace, role, workspaceAuthorization.config).catch(() => false);
        if (!configured) messages.push("OpenClaw has not confirmed the reviewed role permissions and private state directory.");
        if (created.outcome === "ready" && configured && role.routine && pending.routine) {
          try {
            const { id, schedule, name, message } = role.routine;
            const interval = pending.intervals.get(id);
            const jobSchedule = interval
              ? { kind: "every", everyMs: interval }
              : { kind: "cron", expr: schedule.cron, tz: schedule.timezone };
            const timeoutSeconds = pending.routine.timeoutSeconds;
            const jobMessage = `${message}\n\n${role.workspaceInstructions}`;
            const receipt = z.object({ job: nativeJob }).parse(await callNative("cron.add", {
              name, agentId, declarationKey: `agentos:employee:${agentId}:${id}`,
              enabled: false, schedule: jobSchedule,
              sessionTarget: "isolated", wakeMode: "now", delivery: { mode: "none" },
              payload: { kind: "agentTurn", message: jobMessage, toolsAllow: pending.routineTools, timeoutSeconds }
            }, "mutation", workspaceAuthorization.schedule, scope));
            const { job } = receipt;
            const matchesSchedule = job.schedule.kind === jobSchedule.kind &&
              (interval ? job.schedule.everyMs === interval : job.schedule.expr === schedule.cron && job.schedule.tz === schedule.timezone);
            if (job.agentId !== agentId || job.enabled || !matchesSchedule ||
              job.sessionTarget !== "isolated" || job.delivery?.mode !== "none" || job.payload.timeoutSeconds !== timeoutSeconds ||
              job.payload.message !== jobMessage || !sameEntries(job.payload.toolsAllow ?? [], pending.routineTools)) {
              throw new Error("Routine confirmation did not match the review.");
            }
          } catch {
            messages.push("OpenClaw could not confirm the paused routine. Review Automations.");
          }
        }
        return pending.result = {
          agentId, visible, state: created.outcome === "ready" && configured && !messages.length ? "complete" : "partial", messages,
          readiness: pending.work?.map(({ label, authorization }) => ({ label, authorization, tools: "unverified" }))
        };
      }
      const result = nativeResult.parse(await callNative("templates.add.apply", params, "mutation", {
        ...options, timeoutMs: 120_000
      }, scope));
      const { visible } = await inventory(agentId, workspace);
      if (!visible || result.agentId !== agentId || result.workspace !== workspace) {
        throw new Error("The native agent and workspace could not be confirmed.");
      }
      const messages: string[] = [];
      if (result.status === "partial" || result.readiness?.ready === false) {
        messages.push("OpenClaw retained the employee with pending setup. Open the employee to review its native conversation and requirements.");
      }
      if (context) {
        const files = { agentId, name: "USER.md" };
        try {
          const { file } = agentFile.parse(await callNative("agents.files.get", files, "read"));
          const content = [file.content?.trimEnd(), context].filter(Boolean).join("\n\n") + "\n";
          await callNative("agents.files.set", { ...files, content }, "mutation", options, scope);
          const verification = agentFile.parse(await callNative("agents.files.get", files, "read"));
          if (verification.file.content !== content) throw new Error("Context verification failed.");
        } catch {
          messages.push("Business details could not be verified. Review USER.md in the employee’s native workspace.");
        }
      }
      let available: Set<string> | undefined;
      if (tools.length || pending.work?.length || verifyRoutines) {
        try {
          if (!result.sessionKey) throw new Error("Native session unavailable.");
          const effective = effectiveTools.parse(await callNative("tools.effective", { agentId, sessionKey: result.sessionKey }, "read"));
          const sessionTools = new Set(effective.groups.flatMap(({ tools }) =>
            tools.filter((tool) => !tool.deniedBySession).map(({ id }) => id)));
          available = sessionTools;
          const missing = tools.filter((tool) => !sessionTools.has(tool));
          if (missing.length) messages.push(`Needs connection or policy review for ${missing.join(", ")}.`);
        } catch {
          messages.push("Session capability verification failed. Review Abilities on the employee before starting work.");
        }
      }
      const readiness = pending.work?.map(({ label, tools: required, authorization }): EmployeeWorkReadiness => ({
        label,
        tools: !available ? "unverified" : required.every((tool) => available.has(tool)) ? "available" : "missing",
        ...(authorization ? { authorization } : {})
      }));
      let routineMessage: string | undefined;
      const routineIds = verifyRoutines ? pending.routineIds : [...pending.intervals.keys()];
      if (routineIds.length && !messages.length) {
        try {
          const receipts = result.outcomes?.automations ?? [];
          const toolsAllow = pending.routineTools;
          const timeoutSeconds = pending.routine?.timeoutSeconds;
          if (verifyRoutines && (!timeoutSeconds || !toolsAllow.every((tool) => available?.has(tool)))) {
            throw new Error("Native scheduled tool authority could not be verified.");
          }
          const jobIds = routineIds.map((id) => {
            const receipt = receipts.find(({ declarationId, status, enabled }) =>
              declarationId === id && status === "complete" && enabled === false);
            if (!receipt?.schedulerJobId) throw new Error("Native routine receipt missing.");
            return receipt.schedulerJobId;
          });
          const jobs = await Promise.all(jobIds.map(async (id) => {
            const job = nativeJob.parse(await callNative("cron.get", { id }, "read"));
            if (job.agentId !== agentId || job.id !== id || job.enabled) throw new Error("Native routine changed.");
            return job;
          }));
          for (const [index, job] of jobs.entries()) {
            const everyMs = pending.intervals.get(routineIds[index]);
            const updated = nativeJob.parse(await callNative("cron.update", {
              id: job.id,
              patch: {
                ...(verifyRoutines ? { payload: { ...job.payload, timeoutSeconds, toolsAllow } } : {}),
                ...(everyMs ? { schedule: { kind: "every", everyMs } } : {})
              }
            }, "mutation", options, scope));
            if (updated.enabled || updated.agentId !== agentId ||
              (verifyRoutines && (updated.payload.timeoutSeconds !== timeoutSeconds || updated.payload.toolsAllow?.length !== toolsAllow.length ||
                !toolsAllow.every((tool) => updated.payload.toolsAllow?.includes(tool)))) ||
              (everyMs && updated.schedule.everyMs !== everyMs)) throw new Error("Native routine settings were not confirmed.");
          }
          if (verifyRoutines) {
            const run = z.object({ ok: z.literal(true), runId: requiredText })
              .parse(await callNative("cron.run", { id: jobIds[0], mode: "force" }, "mutation", options, scope));
            routineMessage = `Scheduled check queued (${run.runId}). Routines are paused. Review the result in Automations.`;
          }
        } catch {
          messages.push("OpenClaw could not confirm all routine changes. Check the employee’s native Automations before retrying.");
        }
      } else if (routineIds.length) {
        messages.push("Routine changes are pending until setup and the required abilities are verified.");
      }
      const state = messages.length ? "partial" : "complete";
      return pending.result = { state, agentId, visible, messages: routineMessage ? [...messages, routineMessage] : messages,
        ...(readiness?.length ? { readiness } : {}) };
    } catch {
      pending.result = {
        state: "uncertain", agentId, visible: false,
        messages: [`OpenClaw did not confirm installation. Check this employee ID before trying again: ${agentId}.`]
      };
      return status(id, scope);
    }
  }

  function workspaceNeedsSchedule(id: string, scope: ReviewScope) {
    const role = getReview(id, scope).workspaceRole;
    if (!role) throw new EmployeeTemplateError("The hire must use the reviewed workspace placement.", 409);
    return Boolean(role.routine);
  }

  return { review, apply, status, workspaceNeedsSchedule };
}

async function resolveRoleWorkspace(workspaceId: string) {
  if (!isLoopbackHost(new URL(resolveGatewayUrl()).host)) {
    throw new EmployeeTemplateError("Hiring this role into a workspace requires a local OpenClaw Gateway.", 409);
  }
  const snapshot = await getMissionControlSnapshot({ force: true });
  const workspace = snapshot.workspaces.find(item => item.id === workspaceId);
  if (!workspace?.path) throw new EmployeeTemplateError("Choose an existing workspace.", 404);
  const root = await realpath(workspace.path);
  const state = path.resolve(getOpenClawStateRootPath());
  const inWorkspace = (directory: string) => {
    const relative = path.relative(root, directory);
    return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
  };
  const legacyState = await lstat(path.join(root, ".openclaw", "agents")).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (inWorkspace(state) || legacyState || snapshot.agents.some(agent =>
    agent.agentDir && inWorkspace(path.resolve(agent.agentDir)))) {
    throw new EmployeeTemplateError("This workspace contains native agent state. Shared-role setup requires agent state outside the shared workspace.", 409);
  }
  return { id: workspace.id, path: workspace.path, name: workspace.name };
}

async function confirmWorkspaceRoleConfig(agentId: string, workspace: string, role: WorkspaceRole, options: OpenClawCommandOptions) {
  const snapshot = await getOpenClawAdapter().getConfigSnapshot?.({ ...options, allowCliFallback: false });
  const entries = z.object({ agents: z.object({ entries: z.record(z.string(), z.unknown()) }) }).parse(snapshot?.config).agents.entries;
  const entry = workspaceRoleConfig.parse(entries[agentId]);
  const state = await realpath(getOpenClawStateRootPath());
  const agentDirectory = await realpath(entry.agentDir);
  return snapshot?.valid !== false && entry.workspace === workspace &&
    agentDirectory === path.join(state, "agents", agentId, "agent") &&
    sameEntries(entry.tools.allow, role.toolPolicy.allow) &&
    sameEntries(entry.tools.deny, role.toolPolicy.deny) &&
    role.skills.every(({ id }) => entry.skills.includes(id));
}

function sameEntries(actual: readonly string[], expected: readonly string[]) {
  return actual.length === expected.length && new Set(actual).size === actual.length &&
    expected.every((item) => actual.includes(item)) && new Set(expected).size === expected.length;
}

function readWorkspaceRole(
  plan: z.infer<typeof nativePlan>, template: EmployeeTemplate, workspaceId: string, context?: string, objective?: string
): WorkspaceRole {
  const incompatible = () => new EmployeeTemplateError(
    "This release cannot safely join an existing workspace. Choose a dedicated workspace.", 409
  );
  const manifest = workspaceManifest.safeParse(parseManifest(plan.manifestDisclosure?.manifestJson));
  if (!manifest.success || manifest.data.agent.id !== template.id || plan.pluginReviews.length ||
    plan.skillReviews.length || plan.riskAcknowledgementRequired) throw incompatible();

  const { agent, skills, automations: [routine] } = manifest.data;
  const grants = plan.configuredAccess?.desired;
  if (grants?.filesystem?.workspaceOnly !== true ||
    !sameEntries(grants.tools.explicitAllow ?? [], agent.tools.allow) ||
    !sameEntries(grants.tools.explicitDeny ?? [], agent.tools.deny) ||
    grants.tools.allowed.some(tool => !agent.tools.allow.some(allowed => allowed === tool) && !nativeImpliedWorkspaceTools.has(tool)) ||
    grants.tools.allowed.some(tool => agent.tools.deny.includes(tool)) ||
    agent.tools.allow.some(tool => !grants.tools.allowed.includes(tool))) throw incompatible();

  const expectedPaths = ["CLAW.md#body", ...skills.map(({ path }) => `${path}/SKILL.md`)];
  const files = new Map((plan.reviewFiles ?? []).map(file => [file.path, file.content ?? file.text ?? ""]));
  const expectedActions = [`agent:create:${plan.target.agentId}`, `workspace:create:${plan.target.agentId}`,
    "workspaceFile:write:SOUL.md", ...skills.map(({ path }) => `package:install:skill:bundled:${path}`),
    ...(routine ? [`cronJob:schedule:${routine.id}`] : [])];
  const scheduledJobs = plan.scheduledJobs?.jobs ?? [];
  const proposed = scheduledJobs[0]?.proposed;
  if (!sameEntries((plan.reviewFiles ?? []).map(file => file.path), expectedPaths) ||
    expectedPaths.some(file => !files.get(file)?.trim() || files.get(file)!.length > 12_000) ||
    !sameEntries(plan.actions.map(({ kind, action, id }) => `${kind}:${action}:${id}`), expectedActions) ||
    scheduledJobs.length !== Number(Boolean(routine)) ||
    (routine && (scheduledJobs[0]?.id !== routine.id || !proposed || proposed.enabled || !("cron" in proposed.schedule) ||
      proposed.schedule.cron !== routine.schedule.cron || proposed.schedule.timezone !== routine.schedule.timezone ||
      proposed.session !== routine.session || proposed.delivery !== "none" || proposed.message !== routine.message))) throw incompatible();

  const workspaceInstructions = [
    `Use the shared workplace sources in read-only fashion. Keep your role’s notes, reports, and work records under deliverables/${plan.target.agentId}/. Use that directory for any role-specific file names. Never change another employee’s records or the shared operating instructions.`,
    context ? `When the role refers to its setup or to business details in USER.md, use these approved role inputs:\n\n${context}` : null
  ].filter(Boolean).join("\n\n");
  return {
    workspaceId, name: agent.name, description: agent.description, toolPolicy: agent.tools,
    workspaceInstructions,
    instructions: [
      files.get("CLAW.md#body"),
      workspaceInstructions,
      objective ? `Operator objective: ${redactSecretText(objective)}` : null
    ].filter(Boolean).join("\n\n"),
    skills: skills.map(({ path }) => ({ id: path.slice("skills/".length), content: files.get(`${path}/SKILL.md`)! })),
    routine
  };
}

async function checkReviewedSkill(root: string, skill: WorkspaceRole["skills"][number], create = false) {
  const skills = path.join(root, "skills");
  const directory = path.join(skills, skill.id);
  for (const target of [skills, directory]) {
    if (create) await mkdir(target).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
    const info = await lstat(target).catch(missingFile);
    if (!info) return;
    if (!info.isDirectory() || await realpath(target) !== target) {
      throw new EmployeeTemplateError("The workspace skill location is unsafe.", 409);
    }
  }
  const destination = path.join(directory, "SKILL.md");
  const existing = await lstat(destination).catch(missingFile);
  if (existing && (!existing.isFile() || (await readFile(destination, "utf8")) !== skill.content)) {
    throw new EmployeeTemplateError("This workspace already has a different version of a reviewed skill.", 409);
  }
  return existing ? undefined : destination;
}

function missingFile(error: NodeJS.ErrnoException) {
  if (error.code !== "ENOENT") throw error;
}

async function stageReviewedSkill(root: string, skill: WorkspaceRole["skills"][number]) {
  const destination = await checkReviewedSkill(root, skill, true);
  if (!destination) return;
  await writeFile(destination, skill.content, { flag: "wx" }).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
    if (!(await lstat(destination)).isFile() || (await readFile(destination, "utf8")) !== skill.content) {
      throw new EmployeeTemplateError("This workspace already has a different version of a reviewed skill.", 409);
    }
  });
}

function parseManifest(manifest?: string): unknown {
  try {
    return JSON.parse(manifest ?? "null");
  } catch {
    return undefined;
  }
}

function redactManifest(manifest: string) {
  const parsed = parseManifest(manifest);
  return parsed === undefined ? undefined : JSON.stringify(redactSecrets(parsed), null, 2).slice(0, 60_000);
}

function buildEmployeeContext(
  template: (typeof EMPLOYEE_TEMPLATES)[number] | undefined,
  values: Record<string, string> = {}
) {
  if (Object.keys(values).some((id) => !template?.fields.some((field) => field.id === id))) {
    throw new EmployeeTemplateError("Unexpected employee configuration field.");
  }
  const intervals = new Map<string, number>();
  if (!template) return { intervals };
  const context = template.fields.flatMap((field) => {
    const value = values[field.id]?.trim();
    if (!value) {
      if (field.required) throw new EmployeeTemplateError(`${field.label} is required.`);
      return [];
    }
    if (field.kind === "url" || field.kind === "urls") {
      const urls = field.kind === "url" ? [value] : value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      if (urls.length > 30 || urls.some((entry) => {
        try {
          const url = new URL(entry);
          return url.protocol !== "https:" || Boolean(url.username || url.password);
        } catch {
          return true;
        }
      })) throw new EmployeeTemplateError(`${field.label} must use HTTPS URLs without credentials.`);
    }
    if (redactSecretText(value) !== value) {
      throw new EmployeeTemplateError(`Remove credentials from ${field.label} before continuing.`);
    }
    if (field.routineInterval) {
      const { id, min, max } = field.routineInterval;
      const minutes = Number(value);
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(minutes) || minutes < min || minutes > max) {
        throw new EmployeeTemplateError(`${field.label} must be a whole number between ${min} and ${max}.`);
      }
      intervals.set(id, minutes * 60_000);
    }
    return [`### ${field.label}\n${value}`];
  });
  return { context: context.length ? ["## Employee business context", ...context].join("\n\n") : undefined, intervals };
}

export const employeeTemplateService = createEmployeeTemplateService();
