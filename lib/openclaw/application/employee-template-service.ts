import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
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
    fields: z.record(z.string().max(70), z.string().max(6000)).optional()
  }),
  z.strictObject({
    intent: z.literal("apply"), reviewId: z.string().uuid(),
    confirm: z.literal(true), dependencyConsent: z.boolean(),
    verifyRoutines: z.boolean().optional(), activateRoutines: z.boolean().optional()
  }),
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
    tools: z.object({ allowed: z.array(text), explicitAllow: z.array(text).optional() })
  }) }).optional(),
  scheduledJobs: z.object({ jobs: z.array(z.object({
    id: requiredText,
    proposed: z.object({
      enabled: z.boolean(),
      schedule: z.union([z.object({ cron: text, timezone: text.optional() }), z.object({ everyMs: z.number() })])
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
  payload: z.object({
    kind: z.literal("agentTurn"), message: requiredText, toolsAllow: z.array(text).optional(), timeoutSeconds: z.number().optional()
  }).passthrough(),
  schedule: z.object({ kind: requiredText, everyMs: z.number().optional() })
});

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
    const { context, intervals } = buildEmployeeContext(bundled, input.fields);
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
    const needsDependencyConsent = Boolean(plugins.length || acknowledgeSkillWarnings.length ||
      warnings.length || plan.riskAcknowledgementRequired);
    const blockers = plan.blockers.map(({ message }) => redactSecretText(message));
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
    const reviewId = blockers.length === 0 ? randomUUID() : null;
    if (reviewId) {
      for (const [id, pending] of reviews) {
        if (pending.expiresAt <= now()) reviews.delete(id);
      }
      if (reviews.size >= 24) throw new EmployeeTemplateError("Too many active template reviews. Try again shortly.", 429);
      reviews.set(reviewId, {
        scope, expiresAt: now() + 15 * 60_000, agentId, workspace: plan.target.workspace,
        params: {
          source: nativeSource, agentId, planIntegrity: plan.planIntegrity,
          ...(plan.riskAcknowledgementRequired ? { acknowledgeClawHubRisk: true } : {}),
          acknowledgeCapabilities, acknowledgeSkillWarnings
        },
        needsConsent: needsDependencyConsent, context, tools: bundled?.tools ?? [], work: bundled?.work,
        routine, routineTools, routineIds, intervals
      });
    }

    return {
      reviewId, agentId, packageName: plan.target.name, version: plan.target.targetVersion,
      integrity: identity?.integrity,
      actions: plan.actions.map(({ kind, id, action }) => ({ kind, id: redactSecretText(id), action })),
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
      canVerifyRoutines: routineIds.length > 0 && routineTools.length > 0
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
    verifyRoutines = false
  ) {
    const pending = getReview(id, scope);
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

  return { review, apply, status };
}

function redactManifest(manifest: string) {
  try {
    return JSON.stringify(redactSecrets(JSON.parse(manifest)), null, 2).slice(0, 60_000);
  } catch {
    return undefined;
  }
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
  return { context: ["## Employee business context", ...context].join("\n\n"), intervals };
}

export const employeeTemplateService = createEmployeeTemplateService();
