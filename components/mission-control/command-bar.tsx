"use client";

import Link from "next/link";
import { resolveEmployeeWorkReadiness } from "@/lib/openclaw/readiness";
import { modelsHref } from "@/lib/openclaw/domains/models-navigation";

import {
  ChevronDown,
  LoaderCircle,
  SendHorizontal,
  SlidersHorizontal,
  X
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Textarea } from "@/components/ui/textarea";
import { PikoLoader } from "@/components/ui/piko-loader";
import { toast } from "@/components/ui/sonner";
import { shouldPreserveComposerOnBlur } from "@/components/mission-control/command-bar.utils";
import { removePendingMissionRequest, writePendingMissionRequest } from "@/components/mission-control/mission-control-shell.utils";
import type { MissionControlSnapshot, MissionResponse, MissionSubmission } from "@/lib/agentos/contracts";
import type { SecureBrowserAccountView } from "@/components/operations/accounts/secure-browser-connect-client";
import { DEFAULT_TASK_THINKING } from "@/lib/openclaw/task-reasoning";
import { formatAgentDisplayName } from "@/lib/openclaw/presenters";
import { isWorkspaceManager } from "@/lib/openclaw/domains/workspace-manager";
import { cn } from "@/lib/utils";

type ThinkingLevel = NonNullable<MissionSubmission["thinking"]>;
type ScheduleMode = "now" | "cron" | "every" | "at";
type AgentOption = { label: string; value: string };
type ComposeIntent = {
  id: string;
  mission: string;
  agentId?: string;
  sourceKind?: "copy" | "reply";
  sourceLabel?: string;
};
type ComposerSuggestion = {
  id: string;
  mission: string;
  sourceKind: "copy" | "reply";
  sourceLabel: string;
};
type DraftRecord = {
  mission: string;
  reasoningVersion?: 1;
  thinking: ThinkingLevel;
  executionMode: NonNullable<MissionSubmission["executionMode"]>;
  browserAccountId: string | null;
  scheduleMode: ScheduleMode;
  cronExpression: string;
  recurrence: "weekdays" | "daily" | "weekly" | "custom";
  recurrenceTime: string;
  intervalMinutes: string;
  runAt: string;
  timezone: string;
};
type MissionDispatchStart = {
  requestId: string;
  mission: string;
  agentId: string;
  workspaceId: string | null;
  submittedAt: number;
};
type ScheduledOperationStart = { jobId: string; mission: string; agentId: string; workspaceId: string | null; scheduleLabel: string };
type RecentPrompt = {
  id: string;
  mission: string;
  agentId: string;
  agentName: string;
  workspaceId: string | null;
  workspaceName: string | null;
  submittedAt: number;
};
const composerDraftStoragePrefix = "mission-control-composer-draft";
const recentPromptsStorageKey = "mission-control-recent-prompts";
const maxRecentPrompts = 6;

export function CommandBar({
  snapshot,
  surfaceTheme,
  activeWorkspaceId,
  selectedNodeId,
  composeIntent,
  isComposerActive,
  onTargetAgentChange,
  onTargetAgentSelect,
  onComposerActiveChange,
  onRefresh,
  onMissionDispatchStart,
  onMissionDispatchFailure,
  onMissionDispatchUncertain,
  onMissionResponse,
  onOperationScheduled,
  secureBrowserAccounts,
  secureBrowserAccountsError,
  secureBrowserAccountsWorkspaceId,
  onOpenAccounts
}: {
  snapshot: MissionControlSnapshot;
  surfaceTheme: "dark" | "light";
  activeWorkspaceId: string | null;
  selectedNodeId: string | null;
  secureBrowserAccounts: SecureBrowserAccountView[];
  secureBrowserAccountsError: string | null;
  secureBrowserAccountsWorkspaceId: string | null;
  onOpenAccounts: (agentId: string | null) => void;
  composeIntent: ComposeIntent | null;
  isComposerActive: boolean;
  onTargetAgentChange?: (agentId: string | null) => void;
  onTargetAgentSelect?: (agentId: string) => void;
  onComposerActiveChange?: (active: boolean) => void;
  onRefresh: () => Promise<void>;
  onMissionDispatchStart: (event: MissionDispatchStart) => void;
  onMissionDispatchFailure: (requestId: string, message: string) => void;
  onMissionDispatchUncertain: (requestId: string, message: string) => void;
  onMissionResponse: (result: MissionResponse, context: { requestId: string }) => void;
  onOperationScheduled?: (event: ScheduledOperationStart) => void;
}) {
  const [mission, setMission] = useState("");
  const [targetAgentId, setTargetAgentId] = useState(composeIntent?.agentId ?? "");
  const [loadedDraftScopeKey, setLoadedDraftScopeKey] = useState<string | null>(null);
  const [thinking, setThinking] = useState<ThinkingLevel>(DEFAULT_TASK_THINKING);
  const [executionMode, setExecutionMode] = useState<NonNullable<MissionSubmission["executionMode"]>>("standard");
  const [browserAccountId, setBrowserAccountId] = useState<string | null>(null);
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>("now");
  const [cronExpression, setCronExpression] = useState("0 9 * * 1-5");
  const [recurrence, setRecurrence] = useState<"weekdays" | "daily" | "weekly" | "custom">("weekdays");
  const [recurrenceTime, setRecurrenceTime] = useState("09:00");
  const [intervalMinutes, setIntervalMinutes] = useState("60");
  const [runAt, setRunAt] = useState("");
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const [isDesktopLayout, setIsDesktopLayout] = useState(false);
  const [isDockHovered, setIsDockHovered] = useState(false);
  const [isCompactAfterSubmit, setIsCompactAfterSubmit] = useState(false);
  const [composeSuggestion, setComposeSuggestion] = useState<ComposerSuggestion | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const commandBarRef = useRef<HTMLDivElement | null>(null);
  const pointerDownInsideRef = useRef(false);
  const autoSelectionScopeRef = useRef<string | null>(null);
  const handledComposeIntentIdRef = useRef<string | null>(null);
  const skipDraftSaveRef = useRef(false);

  const targetWorkspace =
    snapshot.workspaces.find((workspace) => workspace.id === activeWorkspaceId) ?? snapshot.workspaces[0];

  const availableAgents = snapshot.agents.filter((agent) =>
    targetWorkspace ? agent.workspaceId === targetWorkspace.id : true
  );
  const selectedAgent = availableAgents.find((agent) => agent.id === targetAgentId) ??
    availableAgents.find(isWorkspaceManager) ?? availableAgents[0] ?? null;
  const selectedAgentLabel = selectedAgent ? formatAgentDisplayName(selectedAgent) : null;
  const effectiveTargetAgentId = selectedAgent?.id ?? null;
  const eligibleBrowserAccounts = secureBrowserAccounts.filter((account) =>
    account.workspaceId === targetWorkspace?.id &&
    Boolean(effectiveTargetAgentId && account.allowedAgentIds.includes(effectiveTargetAgentId))
  );
  const selectedBrowserAccount = eligibleBrowserAccounts.find(
    (account) => account.id === browserAccountId && account.connectionStatus === "connected"
  ) ?? null;
  const browserAccountStillEligible = eligibleBrowserAccounts.some((account) => account.id === browserAccountId);
  const secureAccountsLoadedForWorkspace = secureBrowserAccountsWorkspaceId === (targetWorkspace?.id ?? null);
  const agentOptions: AgentOption[] = availableAgents.map((agent) => ({
    label: formatAgentDisplayName(agent),
    value: agent.id
  }));
  const draftScopeKey = buildDraftScopeKey(targetWorkspace?.id ?? activeWorkspaceId ?? null, effectiveTargetAgentId);
  const readiness = selectedAgent && resolveEmployeeWorkReadiness(snapshot, selectedAgent.modelId);
  const needsModel = readiness?.label === "Connect a model" &&
    (!selectedAgent?.modelId || selectedAgent.modelId === "unassigned");
  const canSubmit = Boolean(
    !(scheduleMode === "now" && needsModel) &&
    mission.trim() && effectiveTargetAgentId && !isSubmitting &&
    (!browserAccountId || (secureAccountsLoadedForWorkspace && selectedBrowserAccount))
  );
  const dynamicPlaceholder = selectedAgent && isWorkspaceManager(selectedAgent)
    ? "What should your manager work on?"
    : "What should they do?";
  const isLightTheme = surfaceTheme === "light";
  const isComposerEmpty =
    !isComposerActive &&
    !isAdvancedOpen &&
    mission.trim().length === 0 &&
    composeSuggestion === null;
  const shouldForceCollapsedComposer =
    isCompactAfterSubmit &&
    isComposerEmpty;
  const isDesktopCollapsed =
    isDesktopLayout &&
    (!isDockHovered || isSubmitting) &&
    isComposerEmpty;
  const isMobileCollapsed =
    !isDesktopLayout &&
    !isDockHovered &&
    isComposerEmpty;
  const shouldRenderCollapsedComposer = shouldForceCollapsedComposer || isDesktopCollapsed || isMobileCollapsed;

  useEffect(() => {
    const selectionScope = `${activeWorkspaceId ?? "all"}:${selectedNodeId ?? "none"}:${availableAgents.map((agent) => agent.id).join(",")}`;
    const requestedAgentId = composeIntent?.id !== handledComposeIntentIdRef.current ? composeIntent?.agentId : undefined;
    if (requestedAgentId && availableAgents.some((agent) => agent.id === requestedAgentId)) {
      autoSelectionScopeRef.current = selectionScope;
      setTargetAgentId(requestedAgentId);
      return;
    }
    const preferredAgent = resolvePreferredAgentId(snapshot, activeWorkspaceId, selectedNodeId);
    if (autoSelectionScopeRef.current !== selectionScope) {
      autoSelectionScopeRef.current = selectionScope;

      if (preferredAgent && availableAgents.some((agent) => agent.id === preferredAgent)) {
        setTargetAgentId(preferredAgent);
        return;
      }
    }

    if (!availableAgents.some((agent) => agent.id === targetAgentId)) {
      setTargetAgentId(
        preferredAgent && availableAgents.some((agent) => agent.id === preferredAgent)
          ? preferredAgent
          : availableAgents[0]?.id ?? ""
      );
    }
  }, [snapshot, activeWorkspaceId, selectedNodeId, targetAgentId, availableAgents, composeIntent]);

  useEffect(() => {
    const mediaQuery = globalThis.matchMedia("(min-width: 1024px)");
    const syncDesktopLayout = () => {
      setIsDesktopLayout(mediaQuery.matches);

      if (!mediaQuery.matches) {
        setIsDockHovered(false);
      }
    };

    syncDesktopLayout();
    mediaQuery.addEventListener("change", syncDesktopLayout);

    return () => {
      mediaQuery.removeEventListener("change", syncDesktopLayout);
    };
  }, []);

  useEffect(() => {
    resizeTextarea(textareaRef.current);
  }, [mission]);

  useEffect(() => {
    if (!draftScopeKey || typeof globalThis.localStorage === "undefined") {
      return;
    }

    const storedDraft = readComposerDraft(draftScopeKey);
    skipDraftSaveRef.current = true;
    setMission(storedDraft?.mission ?? "");
    setThinking(storedDraft?.thinking ?? DEFAULT_TASK_THINKING);
    setExecutionMode(storedDraft?.executionMode ?? "standard");
    setBrowserAccountId(storedDraft?.browserAccountId ?? null);
    setScheduleMode(storedDraft?.scheduleMode ?? "now");
    setCronExpression(storedDraft?.cronExpression ?? "0 9 * * 1-5");
    setRecurrence(storedDraft?.recurrence ?? "weekdays");
    setRecurrenceTime(storedDraft?.recurrenceTime ?? "09:00");
    setIntervalMinutes(storedDraft?.intervalMinutes ?? "60");
    setRunAt(storedDraft?.runAt ?? "");
    setTimezone(storedDraft?.timezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"));
    setComposeSuggestion(null);
    setLoadedDraftScopeKey(draftScopeKey);
  }, [draftScopeKey]);

  useEffect(() => {
    if (!draftScopeKey || typeof globalThis.localStorage === "undefined") {
      return;
    }

    if (skipDraftSaveRef.current) {
      skipDraftSaveRef.current = false;
      return;
    }

    writeComposerDraft(draftScopeKey, {
      mission,
      reasoningVersion: 1,
      thinking,
      executionMode,
      browserAccountId,
      scheduleMode,
      cronExpression,
      recurrence,
      recurrenceTime,
      intervalMinutes,
      runAt,
      timezone
    });
  }, [draftScopeKey, mission, thinking, executionMode, browserAccountId, scheduleMode, cronExpression, recurrence, recurrenceTime, intervalMinutes, runAt, timezone]);

  useEffect(() => {
    if (
      browserAccountId &&
      secureAccountsLoadedForWorkspace &&
      !secureBrowserAccountsError &&
      !browserAccountStillEligible
    ) {
      setBrowserAccountId(null);
    }
  }, [browserAccountId, browserAccountStillEligible, secureAccountsLoadedForWorkspace, secureBrowserAccountsError]);

  useEffect(() => {
    if (!isComposerActive || isSubmitting) {
      return;
    }

    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      const nextText = textareaRef.current?.value ?? "";
      textareaRef.current?.setSelectionRange(nextText.length, nextText.length);
    });
  }, [isComposerActive, isSubmitting, targetAgentId]);

  useEffect(() => {
    onTargetAgentChange?.(effectiveTargetAgentId ?? null);
  }, [effectiveTargetAgentId, onTargetAgentChange]);

  useEffect(() => {
    const resetPointerDownInside = () => {
      pointerDownInsideRef.current = false;
    };

    window.addEventListener("pointerup", resetPointerDownInside);
    window.addEventListener("pointercancel", resetPointerDownInside);

    return () => {
      window.removeEventListener("pointerup", resetPointerDownInside);
      window.removeEventListener("pointercancel", resetPointerDownInside);
    };
  }, []);

  useEffect(() => {
    if (!composeIntent || handledComposeIntentIdRef.current === composeIntent.id || loadedDraftScopeKey !== draftScopeKey) {
      return;
    }

    if (composeIntent.agentId && composeIntent.agentId !== effectiveTargetAgentId &&
        availableAgents.some((agent) => agent.id === composeIntent.agentId)) return;

    handledComposeIntentIdRef.current = composeIntent.id;
    const incomingMission = composeIntent.mission.trim();

    if (!incomingMission) {
      return;
    }

    const shouldAutoApply = mission.trim().length === 0 || mission.trim() === incomingMission;

    setComposeSuggestion({
      id: composeIntent.id,
      mission: incomingMission,
      sourceKind: composeIntent.sourceKind ?? "copy",
      sourceLabel: composeIntent.sourceLabel ?? "selected runtime"
    });

    if (shouldAutoApply) {
      setMission(incomingMission);
      if (composeIntent.sourceKind === "reply") resetRetryOptions();
    }

    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      if (shouldAutoApply) {
        textareaRef.current?.setSelectionRange(incomingMission.length, incomingMission.length);
      }
    });
  }, [composeIntent, mission, availableAgents, draftScopeKey, effectiveTargetAgentId, loadedDraftScopeKey]);

  const handleTargetAgentChange = (value: string) => {
    setIsCompactAfterSubmit(false);
    setTargetAgentId(value);
    onTargetAgentSelect?.(value);
  };

  const submitMission = async (payload: MissionSubmission) => {
    const submittedMission = payload.mission.trim();

    if (!submittedMission) {
      return;
    }

    const previousComposeSuggestion = composeSuggestion;
    const previousAdvancedOpen = isAdvancedOpen;
    setIsSubmitting(true);
    setIsCompactAfterSubmit(true);
    const resolvedAgentId = payload.agentId || effectiveTargetAgentId;
    const submittedAt = Date.now();
    const requestId = globalThis.crypto?.randomUUID?.() || `dispatch:${submittedAt}`;

    skipDraftSaveRef.current = true;
    setMission("");
    setComposeSuggestion(null);
    setIsAdvancedOpen(false);
    setIsDockHovered(false);
    onComposerActiveChange?.(false);

    if (resolvedAgentId) {
      const pendingRequest = {
        requestId,
        mission: submittedMission,
        agentId: resolvedAgentId,
        workspaceId: targetWorkspace?.id ?? activeWorkspaceId ?? null,
        submittedAt
      };
      writePendingMissionRequest(pendingRequest);
      onMissionDispatchStart(pendingRequest);
    }

    let postResponseReceived = false;
    let postResponseStatus: number | null = null;
    let postResponseParsed = false;
    try {
      const response = await fetch("/api/mission", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          ...payload,
          requestId,
          mission: submittedMission
        })
      });
      postResponseReceived = true;
      postResponseStatus = response.status;

      const result = (await response.json()) as MissionResponse & { error?: string };
      postResponseParsed = true;

      if (!response.ok || result.error) {
        throw new Error(result.error || "OpenClaw rejected the task.");
      }

      removePendingMissionRequest(requestId);
      onMissionResponse(result, { requestId });

      if (draftScopeKey && typeof globalThis.localStorage !== "undefined") {
        globalThis.localStorage.removeItem(draftScopeKey);
      }

      if (resolvedAgentId) {
        saveRecentPrompt({
          id: globalThis.crypto?.randomUUID?.() || `${submittedAt}`,
          mission: submittedMission,
          agentId: resolvedAgentId,
          agentName: selectedAgentLabel ?? "Agent",
          workspaceId: targetWorkspace?.id ?? activeWorkspaceId,
          workspaceName: targetWorkspace?.name ?? null,
          submittedAt
        });
      }

      const resultDescription =
        typeof result.meta?.outputDirRelative === "string"
          ? `${result.status} via ${result.agentId} · ${result.meta.outputDirRelative}`
          : `${result.status} via ${result.agentId}`;
      const waitingForTranscriptOutput =
        result.status === "stalled" && isMissingTranscriptActivityMessage(result.summary);
      const admissionUnconfirmed = result.meta?.admissionState === "unknown";

      if (result.status === "stalled" && !waitingForTranscriptOutput) {
        toast.error("Task could not start.", {
          description: result.summary || resultDescription
        });
      } else if (admissionUnconfirmed) {
        toast.message("Task admission is unconfirmed.", {
          description: "The saved request remains visible. Reopen Mission Control to reconcile it before sending the goal again."
        });
      } else {
        toast.success(waitingForTranscriptOutput ? "Task is running without captured output yet." : "Task admitted by OpenClaw.", {
          description: waitingForTranscriptOutput
            ? "AgentOS is waiting for the first transcript update."
            : resultDescription
        });
      }
      void onRefresh().catch(() => null);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Unknown task admission error.";
      if (!postResponseReceived || !postResponseParsed || (postResponseStatus !== null && postResponseStatus >= 500)) {
        try {
          const response = await fetch(`/api/mission?requestId=${encodeURIComponent(requestId)}`, { cache: "no-store" });
          const result = await response.json() as MissionResponse & { error?: string };
          if (response.ok && result.dispatchId) {
            removePendingMissionRequest(requestId);
            onMissionResponse(result, { requestId });
            toast.message("Task admission was reconciled.", { description: "OpenClaw recorded this request; AgentOS is refreshing its task state." });
            void onRefresh().catch(() => null);
            return;
          }
        } catch {
          // The task stays pending until a read-only lookup can confirm its admission.
        }

        onMissionDispatchUncertain(requestId, errorMessage);
        toast.message("Task admission is unconfirmed.", {
          description: "The submitted task remains visible. Refresh or reopen Mission Control to reconcile it before submitting the goal again."
        });
        return;
      }

      removePendingMissionRequest(requestId);
      onMissionDispatchFailure(
        requestId,
        errorMessage
      );
      setMission(submittedMission);
      setComposeSuggestion(previousComposeSuggestion);
      setIsAdvancedOpen(previousAdvancedOpen);
      setIsCompactAfterSubmit(false);
      setIsDockHovered(true);
      onComposerActiveChange?.(true);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(submittedMission.length, submittedMission.length);
      });
      toast.error("Task dispatch failed.", {
        description: errorMessage
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const submitTask = async () => {
    if (!effectiveTargetAgentId || !mission.trim()) return;
    if (scheduleMode === "now") {
      await submitMission({
        mission,
        agentId: effectiveTargetAgentId,
        workspaceId: targetWorkspace?.id ?? activeWorkspaceId ?? undefined,
        thinking,
        executionMode,
        ...(selectedBrowserAccount ? { browserAccountId: selectedBrowserAccount.id } : {})
      });
      return;
    }
    if (browserAccountId) {
      toast.error("Secure Browser access cannot be attached to a schedule yet.", {
        description: "Clear the account selection or start this task now."
      });
      return;
    }
    if (executionMode === "isolated-worktree") {
      toast.error("Isolated worktree execution is available for tasks started now.", {
        description: "Schedules use OpenClaw's configured execution mode for each separate run."
      });
      return;
    }
    const invalid = (scheduleMode === "cron" && !cronExpression.trim()) ||
      (scheduleMode === "every" && (!Number.isFinite(Number(intervalMinutes)) || Number(intervalMinutes) < 1)) ||
      (scheduleMode === "at" && Number.isNaN(Date.parse(runAt)));
    if (invalid) { toast.error("Schedule is invalid."); return; }
    const trigger = scheduleMode === "cron"
      ? { kind: "cron", expression: buildRecurringCronExpression(recurrence, recurrenceTime, cronExpression), timezone }
      : scheduleMode === "every"
        ? { kind: "every", everyMs: Number(intervalMinutes) * 60_000 }
        : { kind: "at", at: new Date(runAt).toISOString(), timezone };
    setIsSubmitting(true);
    try {
      const response = await fetch("/api/operations", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", name: mission.trim().slice(0, 120), prompt: mission.trim(), agentId: effectiveTargetAgentId, workspaceId: targetWorkspace?.id ?? activeWorkspaceId, thinking, trigger, safety: { concurrency: "forbid" } })
      });
      const result = await response.json() as { error?: string; jobId?: string };
      if (!response.ok || result.error) throw new Error(result.error || "OpenClaw rejected the scheduled task.");
      if (!result.jobId) throw new Error("OpenClaw did not return a scheduled job id.");
      onOperationScheduled?.({ jobId: result.jobId, mission: mission.trim(), agentId: effectiveTargetAgentId, workspaceId: targetWorkspace?.id ?? activeWorkspaceId, scheduleLabel: formatScheduleButtonLabel({ mode: scheduleMode, recurrence, recurrenceTime, intervalMinutes, runAt }) });
      toast.success("Scheduled task created in OpenClaw.");
      setMission(""); setIsAdvancedOpen(false); setIsCompactAfterSubmit(true); await onRefresh();
    } catch (error) {
      toast.error("Scheduled task was not created.", { description: error instanceof Error ? error.message : "Unknown error." });
    } finally { setIsSubmitting(false); }
  };

  function resetRetryOptions() {
    setThinking(DEFAULT_TASK_THINKING);
    setExecutionMode("standard");
    setBrowserAccountId(null);
    setScheduleMode("now");
  }

  const applyMissionSnippet = (
    snippet: string,
    options: {
      mode?: "append" | "replace";
      thinking?: ThinkingLevel;
    } = {}
  ) => {
    setIsCompactAfterSubmit(false);

    if (options.thinking) {
      setThinking(options.thinking);
    }

    setMission((current) =>
      options.mode === "replace" ? snippet : mergeMissionText(current, snippet)
    );

    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      const nextText = textareaRef.current?.value ?? "";
      textareaRef.current?.setSelectionRange(nextText.length, nextText.length);
    });
  };

  return (
    <>
      <PikoLoader
        open={isSubmitting}
        title={scheduleMode === "now" ? "Starting task" : "Creating schedule"}
        description={scheduleMode === "now" ? "Sending the goal to OpenClaw and confirming session admission." : "Saving the schedule in OpenClaw."}
      />
      <div
        ref={commandBarRef}
        className={cn(
          "mx-auto w-full transition-[width,max-width] duration-300",
          shouldRenderCollapsedComposer && "max-w-[360px]",
          isDesktopCollapsed && "lg:w-[360px]"
        )}
        onMouseEnter={() => {
          if (isDesktopLayout && !isSubmitting) {
            setIsDockHovered(true);
          }
        }}
        onMouseLeave={() => {
          if (isDesktopLayout && !isSubmitting) {
            setIsDockHovered(false);
          }
        }}
        onPointerDownCapture={() => {
          pointerDownInsideRef.current = true;
        }}
        onFocusCapture={() => {
          setIsCompactAfterSubmit(false);
          onComposerActiveChange?.(true);
        }}
        onBlurCapture={(event) => {
          const nextTarget = event.relatedTarget;
          const activeElement = typeof document !== "undefined" ? document.activeElement : null;
          if (shouldPreserveComposerOnBlur({
            pointerDownInside: pointerDownInsideRef.current,
            relatedTargetInside: nextTarget instanceof Node && Boolean(commandBarRef.current?.contains(nextTarget)),
            activeElementInside: activeElement instanceof Node && Boolean(commandBarRef.current?.contains(activeElement))
          })) {
            return;
          }

          setIsAdvancedOpen(false);
          onComposerActiveChange?.(false);
          if (!isDesktopLayout && mission.trim().length === 0 && !isAdvancedOpen && composeSuggestion === null) {
            setIsDockHovered(false);
          }
        }}
      >
      <AnimatePresence initial={false} mode="wait">
        {shouldRenderCollapsedComposer ? (
          <motion.button
            key="collapsed"
            type="button"
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            disabled={isSubmitting}
            onFocus={() => {
              if (!isSubmitting) {
                setIsDockHovered(true);
              }
            }}
            onClick={() => {
              if (isSubmitting) {
                return;
              }

              setIsCompactAfterSubmit(false);
              setIsDockHovered(true);
              requestAnimationFrame(() => {
                textareaRef.current?.focus();
              });
            }}
            className={cn(
              "w-full overflow-hidden rounded-2xl border p-1.5 text-left backdrop-blur-xl transition-[border-color,box-shadow] isolate",
              isLightTheme
                ? "border-[#d9c9bc]/90 bg-[#fdfaf7]/95 text-[#342c28] shadow-[0_16px_38px_rgba(116,79,54,0.12)] hover:border-[#cbb2a0]"
                : "border-white/[0.09] bg-[linear-gradient(180deg,rgba(15,22,34,0.96),rgba(8,13,23,0.94))] text-slate-100 shadow-[0_20px_58px_rgba(0,0,0,0.28)] hover:border-white/[0.15]"
            )}
          >
            <div className={cn(
              "flex items-center gap-2 rounded-xl border px-2.5 py-2",
              isLightTheme
                ? "border-[#eadfd6] bg-white/78 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)]"
                : "border-white/[0.07] bg-white/[0.035] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
            )}>
              <span className={cn(
                "inline-flex h-6 max-w-[132px] items-center truncate rounded-lg border px-2 text-[11px] font-medium",
                isLightTheme
                  ? "border-[#e6d8ce] bg-[#f8f1eb] text-[#795f4e]"
                  : "border-white/[0.08] bg-white/[0.05] text-slate-300"
              )}>
                {selectedAgentLabel || "No agent"}
              </span>
              <p className={cn(
                "min-w-0 flex-1 truncate text-[13px]",
                isLightTheme ? "text-[#745b4b]" : "text-slate-400"
              )}>
                {isSubmitting ? "Starting task..." : dynamicPlaceholder}
              </p>
              <span className={cn(
                "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
                isLightTheme ? "bg-[#2e2520] text-white" : "bg-white text-slate-950"
              )}>
                {isSubmitting ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <SendHorizontal className="h-3.5 w-3.5" />
                )}
              </span>
            </div>
          </motion.button>
        ) : (
          <motion.div
            key="expanded"
            initial={{ opacity: 0, y: 8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.985 }}
            className={cn(
              "overflow-hidden rounded-2xl border p-1.5 backdrop-blur-xl isolate",
              isLightTheme
                ? "border-[#d9c9bc]/90 bg-[#fdfaf7]/95 text-[#342c28] shadow-[0_18px_48px_rgba(116,79,54,0.14)]"
                : "border-white/[0.09] bg-[linear-gradient(180deg,rgba(15,22,34,0.97),rgba(8,13,23,0.96))] text-slate-100 shadow-[0_24px_72px_rgba(0,0,0,0.3)]"
            )}
          >
            <AnimatePresence initial={false}>
              {composeSuggestion ? (
                <motion.div
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  className={cn("mb-1.5 flex flex-wrap items-center gap-2 px-1 text-[11px]", isLightTheme ? "text-[#8b7464]" : "text-slate-400")}
                >
                  <span className="truncate">From {composeSuggestion.sourceLabel}</span>
                  <button
                    type="button"
                    className={cn("transition-colors", isLightTheme ? "text-[#5d4535] hover:text-[#241a14]" : "text-slate-200 hover:text-white")}
                    onClick={() =>
                      {
                        if (composeSuggestion.sourceKind === "reply") resetRetryOptions();
                        applyMissionSnippet(composeSuggestion.mission, { mode: "replace" });
                      }
                    }
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    className={cn("transition-colors", isLightTheme ? "text-[#5d4535] hover:text-[#241a14]" : "text-slate-200 hover:text-white")}
                    onClick={() => applyMissionSnippet(composeSuggestion.mission)}
                  >
                    Append
                  </button>
                  <button
                    type="button"
                    className={cn(
                      "inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors",
                      isLightTheme ? "text-[#957e6e] hover:bg-[#f3e9e2] hover:text-[#241a14]" : "text-slate-400 hover:bg-white/[0.06] hover:text-white"
                    )}
                    onClick={() => setComposeSuggestion(null)}
                    aria-label="Dismiss runtime suggestion"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </motion.div>
              ) : null}
            </AnimatePresence>

            <div
              className={cn(
                "rounded-[14px] border transition-colors duration-100 max-sm:[&_button]:min-h-11 max-sm:[&_select]:min-h-11",
                isLightTheme
                  ? "border-[#e6d8ce] bg-white/82 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)]"
                  : "border-white/[0.07] bg-white/[0.035] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]",
                isComposerActive &&
                  (isLightTheme
                    ? "border-[#cda98f] bg-white shadow-[0_0_0_3px_rgba(185,123,83,0.10)]"
                    : "border-rose-200/28 bg-white/[0.055] shadow-[0_0_0_3px_rgba(244,63,94,0.08)]")
              )}
            >
              <div className="flex items-center gap-2 px-2.5 pb-0.5 pt-2">
                {selectedAgent ? (
                  <AgentSelectorChip
                    value={targetAgentId}
                    options={agentOptions}
                    onChange={handleTargetAgentChange}
                    surfaceTheme={surfaceTheme}
                  />
                ) : (
                  <SubtlePill surfaceTheme={surfaceTheme}>Choose an employee</SubtlePill>
                )}

                {targetWorkspace?.name ? <span className={cn("ml-auto max-w-[120px] truncate text-[10px]", isLightTheme ? "text-[#745b4b]" : "text-slate-500")}>{targetWorkspace.name}</span> : null}
                <span className={cn("text-[10px]", isLightTheme ? "text-[#745b4b]" : "text-slate-500")}>Draft</span>
              </div>

              {needsModel && effectiveTargetAgentId && <Link className="flex min-h-11 items-center px-3 text-sm font-medium text-primary underline"
                href={modelsHref("all", effectiveTargetAgentId)}>Connect a model to start tasks</Link>}
              <div className="px-2.5 pt-0.5">
                <Textarea
                  aria-label="What should they do?"
                  ref={textareaRef}
                  value={mission}
                  onChange={(event) => {
                    setIsCompactAfterSubmit(false);
                    setMission(event.target.value);
                  }}
                  onKeyDown={async (event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();

                      if (!canSubmit || !effectiveTargetAgentId) {
                        return;
                      }

                      await submitTask();
                    }
                  }}
                  placeholder={dynamicPlaceholder}
                  className={cn(
                    "min-h-[54px] max-h-[120px] resize-none overflow-y-auto border-0 bg-transparent px-0 py-1 text-base sm:text-sm leading-6 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0",
                    isLightTheme ? "text-[#342c28] placeholder:text-[#765d4c]" : "text-slate-100 placeholder:text-slate-500"
                  )}
                />
              </div>

              <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Task options"
                    title="Reasoning, execution, and schedule options"
                    onClick={() => setIsAdvancedOpen((current) => !current)}
                    className={cn("inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[10px] font-medium transition-colors", isLightTheme ? "border-[#e7d9cf] text-[#806856] hover:border-[#cfad96] hover:bg-[#f8f0ea]" : "border-white/[0.08] text-slate-400 hover:border-white/[0.14] hover:bg-white/[0.06] hover:text-slate-200")}
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    Options
                    {scheduleMode !== "now" ? <span className="max-w-[76px] truncate opacity-75">· {formatScheduleButtonLabel({ mode: scheduleMode, recurrence, recurrenceTime, intervalMinutes, runAt })}</span> : null}
                    <ChevronDown className={cn("h-3 w-3 transition-transform", isAdvancedOpen && "rotate-180")} />
                  </button>
                </div>
                <span className={cn("hidden text-[10px] sm:inline", isLightTheme ? "text-[#a18978]" : "text-slate-500")}>⌘↵ to send</span>
                <button
                  type="button"
                  aria-label={scheduleMode === "now" ? "Start task" : "Create schedule"}
                  title={scheduleMode === "now" ? "Start task" : "Create schedule"}
                  className={cn(
                    "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-40",
                    isLightTheme ? "bg-[#332720] text-white hover:bg-[#4a382d]" : "bg-white text-slate-950 hover:bg-slate-100"
                  )}
                  disabled={!canSubmit}
                  onClick={async () => {
                    if (!effectiveTargetAgentId) {
                      return;
                    }

                    await submitTask();
                  }}
                >
                  {isSubmitting ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <><SendHorizontal className="h-3.5 w-3.5" />{scheduleMode === "now" ? "Start task" : "Schedule"}</>
                  )}
                </button>
              </div>
            </div>

            <AnimatePresence initial={false}>
              {isAdvancedOpen ? (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  className="mt-1.5"
                >
                  <div className={cn(
                    "flex flex-wrap items-center gap-2 rounded-[10px] border px-2.5 py-2",
                    isLightTheme
                      ? "border-[#dfcfc3] bg-[#fffcf9]"
                      : "border-white/[0.08] bg-white/[0.025]"
                  )}>
                    <span className={cn("mr-1 text-[10px] font-semibold", isLightTheme ? "text-[#806856]" : "text-slate-300")}>Reasoning</span>
                    {(["off", "minimal", "low", "medium", "high"] as ThinkingLevel[]).map((level) => <button key={level} type="button" aria-pressed={thinking === level} onClick={() => setThinking(level)} className={cn("h-7 rounded-md border px-2 text-[10px] font-medium transition-colors", thinking === level ? "border-primary/35 bg-primary/10 text-primary" : isLightTheme ? "border-[#e7d9cf] text-[#806856] hover:bg-[#f8f0ea]" : "border-white/[0.08] text-slate-400 hover:bg-white/[0.06]")}>{level === "medium" ? "Balanced" : level}</button>)}
                    <span className={cn("ml-2 text-[10px] font-semibold", isLightTheme ? "text-[#806856]" : "text-slate-300")}>Execution</span>
                    {([ ["Standard", "standard"], ["Isolated worktree", "isolated-worktree"] ] as const).map(([label, value]) => <button key={value} type="button" onClick={() => setExecutionMode(value)} aria-pressed={executionMode === value} className={cn("h-7 rounded-md border px-2 text-[10px] font-medium transition-colors", executionMode === value ? "border-primary/35 bg-primary/10 text-primary" : isLightTheme ? "border-[#e7d9cf] text-[#806856] hover:bg-[#f8f0ea]" : "border-white/[0.08] text-slate-400 hover:bg-white/[0.06]")}>{label}</button>)}
                  </div>
                  <div className={cn(
                    "mt-1.5 rounded-[10px] border px-2.5 py-2",
                    isLightTheme ? "border-[#dfcfc3] bg-[#fffcf9]" : "border-white/[0.08] bg-white/[0.025]"
                  )}>
                    <div className="flex flex-wrap items-center gap-2">
                      <label htmlFor="task-secure-browser-account" className={cn("text-[10px] font-semibold", isLightTheme ? "text-[#806856]" : "text-slate-300")}>
                        Secure Browser account
                      </label>
                      <select
                        id="task-secure-browser-account"
                        value={browserAccountId ?? ""}
                        onChange={(event) => setBrowserAccountId(event.target.value || null)}
                        className={cn(
                          "h-7 min-w-[160px] flex-1 rounded-md border bg-transparent px-2 text-[10px] outline-none focus:ring-2 focus:ring-primary/20",
                          isLightTheme ? "border-[#e7d9cf] text-[#46352b]" : "border-white/[0.1] text-slate-100"
                        )}
                        aria-describedby="task-secure-browser-account-help"
                      >
                        <option value="">No account selected</option>
                        {browserAccountId && !selectedBrowserAccount ? (
                          <option value={browserAccountId} disabled>
                            {secureBrowserAccountsError ? "Selected account could not be verified" : "Selected account is unavailable to this agent"}
                          </option>
                        ) : null}
                        {eligibleBrowserAccounts.map((account) => (
                          <option key={account.id} value={account.id} disabled={account.connectionStatus !== "connected"}>
                            {account.serviceName} · {formatSecureAccountStatus(account.connectionStatus)}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => onOpenAccounts(effectiveTargetAgentId)}
                        className={cn("h-7 rounded-md border px-2 text-[10px] font-medium", isLightTheme ? "border-[#e7d9cf] text-[#806856] hover:bg-[#f8f0ea]" : "border-white/[0.08] text-slate-300 hover:bg-white/[0.06]")}
                      >
                        Manage accounts
                      </button>
                    </div>
                    <p id="task-secure-browser-account-help" className={cn("mt-1 text-[10px] leading-4", isLightTheme ? "text-[#745b4b]" : "text-slate-500")}>
                      {secureBrowserAccountsError
                        ? `Secure Browser accounts could not be loaded: ${secureBrowserAccountsError}`
                        : !secureAccountsLoadedForWorkspace
                          ? "Checking Secure Browser accounts for this workspace…"
                          : eligibleBrowserAccounts.length === 0
                          ? `If this task needs a login, connect and authorize a Secure Browser account for ${selectedAgentLabel ?? "this agent"}.`
                          : browserAccountId
                            ? "This task will use the selected account. Check that the profile is signed in before starting."
                            : "Choose an account when the task needs an authenticated browser session."}
                    </p>
                    {browserAccountId && scheduleMode !== "now" ? (
                      <p className={cn("mt-1 text-[10px] leading-4", isLightTheme ? "text-amber-700" : "text-amber-300")}>
                        Secure Browser accounts cannot be attached to scheduled tasks yet. Clear this selection or start the task now.
                      </p>
                    ) : null}
                  </div>
                  <SchedulePopover mode={scheduleMode} recurrence={recurrence} recurrenceTime={recurrenceTime} cronExpression={cronExpression} timezone={timezone} intervalMinutes={intervalMinutes} runAt={runAt} surfaceTheme={surfaceTheme} onModeChange={setScheduleMode} onRecurrenceChange={setRecurrence} onRecurrenceTimeChange={setRecurrenceTime} onCronChange={setCronExpression} onTimezoneChange={setTimezone} onIntervalChange={setIntervalMinutes} onRunAtChange={setRunAt} />
                </motion.div>
              ) : null}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
      </div>

    </>
  );
}

function SchedulePopover({ mode, recurrence, recurrenceTime, cronExpression, timezone, intervalMinutes, runAt, surfaceTheme, onModeChange, onRecurrenceChange, onRecurrenceTimeChange, onCronChange, onTimezoneChange, onIntervalChange, onRunAtChange }: {
  mode: ScheduleMode; recurrence: "weekdays" | "daily" | "weekly" | "custom"; recurrenceTime: string; cronExpression: string; timezone: string; intervalMinutes: string; runAt: string; surfaceTheme: "dark" | "light";
  onModeChange: (value: ScheduleMode) => void; onRecurrenceChange: (value: "weekdays" | "daily" | "weekly" | "custom") => void; onRecurrenceTimeChange: (value: string) => void; onCronChange: (value: string) => void; onTimezoneChange: (value: string) => void; onIntervalChange: (value: string) => void; onRunAtChange: (value: string) => void;
}) {
  const isLight = surfaceTheme === "light";
  const inputClass = cn("h-7 rounded-md border bg-transparent px-2 text-[10px] outline-none focus:ring-2 focus:ring-primary/20", isLight ? "border-[#e7d9cf] text-[#46352b]" : "border-white/[0.1] text-slate-100");
  const optionClass = isLight ? "border-[#e7d9cf] text-[#806856] hover:bg-[#f8f0ea]" : "border-white/[0.08] text-slate-400 hover:bg-white/[0.06]";
  return <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} className={cn("mt-1.5 flex flex-wrap items-center gap-1.5 rounded-[10px] border px-2.5 py-2", isLight ? "border-[#dfcfc3] bg-[#fffcf9]" : "border-white/[0.08] bg-white/[0.025]")}><span className={cn("mr-1 text-[10px] font-semibold", isLight ? "text-[#806856]" : "text-slate-300")}>Schedule</span><ScheduleChoice label="Now" active={mode === "now"} onClick={() => onModeChange("now")} surfaceTheme={surfaceTheme} /><ScheduleChoice label="Once" active={mode === "at"} onClick={() => onModeChange("at")} surfaceTheme={surfaceTheme} /><ScheduleChoice label="Recurring" active={mode === "cron"} onClick={() => onModeChange("cron")} surfaceTheme={surfaceTheme} /><ScheduleChoice label="Interval" active={mode === "every"} onClick={() => onModeChange("every")} surfaceTheme={surfaceTheme} />{mode === "cron" ? <><span className={cn("ml-1 text-[10px]", isLight ? "text-[#745b4b]" : "text-slate-500")}>Repeat</span>{([ ["Weekdays", "weekdays"], ["Daily", "daily"], ["Monday", "weekly"], ["Custom", "custom"] ] as const).map(([label, value]) => <button key={value} type="button" onClick={() => onRecurrenceChange(value)} className={cn("h-7 rounded-md border px-2 text-[10px]", recurrence === value ? "border-primary/35 bg-primary/10 text-primary" : optionClass)}>{label}</button>)}{recurrence === "custom" ? <input aria-label="Cron expression" value={cronExpression} onChange={(event) => onCronChange(event.target.value)} className={cn(inputClass, "w-[112px]")} /> : <input aria-label="Recurring time" type="time" value={recurrenceTime} onChange={(event) => onRecurrenceTimeChange(event.target.value)} className={inputClass} />}<input aria-label="Schedule timezone" value={timezone} onChange={(event) => onTimezoneChange(event.target.value)} className={cn(inputClass, "w-[132px]")} /></> : null}{mode === "every" ? <><span className={cn("ml-1 text-[10px]", isLight ? "text-[#745b4b]" : "text-slate-500")}>Every</span><input aria-label="Interval minutes" type="number" min="1" value={intervalMinutes} onChange={(event) => onIntervalChange(event.target.value)} className={cn(inputClass, "w-16")} /><span className={cn("text-[10px]", isLight ? "text-[#745b4b]" : "text-slate-500")}>minutes</span></> : null}{mode === "at" ? <><span className={cn("ml-1 text-[10px]", isLight ? "text-[#745b4b]" : "text-slate-500")}>Run at</span><input aria-label="Run at" type="datetime-local" value={runAt} onChange={(event) => onRunAtChange(event.target.value)} className={inputClass} /></> : null}{mode === "now" ? <span className={cn("text-[10px]", isLight ? "text-[#745b4b]" : "text-slate-500")}>Dispatches immediately</span> : null}</motion.div>;
}

function ScheduleChoice({ label, active, onClick, surfaceTheme }: { label: string; active: boolean; onClick: () => void; surfaceTheme: "dark" | "light" }) {
  return <button type="button" onClick={onClick} className={cn("h-7 rounded-md border px-2 text-[10px] font-medium transition-colors", active ? "border-primary/35 bg-primary/10 text-primary" : surfaceTheme === "light" ? "border-[#e7d9cf] text-[#806856] hover:bg-[#f8f0ea]" : "border-white/[0.08] text-slate-400 hover:bg-white/[0.06] hover:text-slate-200")}>{label}</button>;
}

function buildRecurringCronExpression(
  recurrence: "weekdays" | "daily" | "weekly" | "custom",
  time: string,
  customExpression: string
) {
  if (recurrence === "custom") return customExpression;
  const [hour = "9", minute = "0"] = time.split(":");
  return recurrence === "daily" ? `${Number(minute)} ${Number(hour)} * * *` : recurrence === "weekly" ? `${Number(minute)} ${Number(hour)} * * 1` : `${Number(minute)} ${Number(hour)} * * 1-5`;
}

function formatScheduleButtonLabel(input: { mode: ScheduleMode; recurrence: "weekdays" | "daily" | "weekly" | "custom"; recurrenceTime: string; intervalMinutes: string; runAt: string }) {
  if (input.mode === "now") return "Schedule";
  if (input.mode === "every") return `Every ${input.intervalMinutes}m`;
  if (input.mode === "at") return input.runAt ? `Once · ${new Date(input.runAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : "One time";
  const label = input.recurrence === "daily" ? "Daily" : input.recurrence === "weekly" ? "Monday" : input.recurrence === "custom" ? "Custom" : "Weekdays";
  return `${label} · ${input.recurrenceTime}`;
}

function isMissingTranscriptActivityMessage(value: string | null | undefined) {
  return (
    typeof value === "string" &&
    (/No transcript file was found for this runtime session/i.test(value) ||
      /No transcript entries were found for this runtime/i.test(value))
  );
}

function AgentSelectorChip({
  value,
  options,
  onChange,
  surfaceTheme
}: {
  value: string;
  options: AgentOption[];
  onChange: (value: string) => void;
  surfaceTheme: "dark" | "light";
}) {
  const selected = options.find((option) => option.value === value) ?? options[0];
  const isInteractive = options.length > 1;

  return (
    <div className={cn(
      "relative inline-flex max-w-[220px] items-center rounded-lg border",
      surfaceTheme === "light"
        ? "border-[#e5d7cd] bg-[#f9f2ec] text-[#705947]"
        : "border-white/[0.08] bg-white/[0.04] text-slate-100"
    )}>
      {isInteractive ? (
        <select
          aria-label="Select mission agent"
          value={selected?.value ?? ""}
          onChange={(event) => onChange(event.target.value)}
          className="h-7 max-w-[220px] appearance-none bg-transparent pl-2.5 pr-7 text-[11px] outline-none"
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <span className="truncate px-2.5 text-[11px]">{selected?.label || "No agent"}</span>
      )}

      {isInteractive ? (
        <ChevronDown className={cn("pointer-events-none absolute right-2.5 h-3 w-3", surfaceTheme === "light" ? "text-[#9a806e]" : "text-slate-400")} />
      ) : null}
    </div>
  );
}

function SubtlePill({ children, surfaceTheme }: { children: ReactNode; surfaceTheme: "dark" | "light" }) {
  return (
    <div className={cn(
      "inline-flex h-7 items-center rounded-lg border px-2.5 text-[11px]",
      surfaceTheme === "light"
        ? "border-[#e5d7cd] bg-[#f9f2ec] text-[#705947]"
        : "border-white/[0.08] bg-white/[0.04] text-slate-300"
    )}>
      {children}
    </div>
  );
}

function resolvePreferredAgentId(
  snapshot: MissionControlSnapshot,
  activeWorkspaceId: string | null,
  selectedNodeId: string | null
) {
  const selectedAgent = snapshot.agents.find((agent) => agent.id === selectedNodeId);
  if (selectedAgent) {
    return selectedAgent.id;
  }

  const selectedTask = snapshot.tasks.find((task) => task.id === selectedNodeId);
  if (selectedTask?.primaryAgentId) {
    return selectedTask.primaryAgentId;
  }

  const selectedRuntime = snapshot.runtimes.find((runtime) => runtime.id === selectedNodeId);
  if (selectedRuntime?.agentId) {
    return selectedRuntime.agentId;
  }

  const workspaceAgents = snapshot.agents.filter((agent) =>
    activeWorkspaceId ? agent.workspaceId === activeWorkspaceId : agent.isDefault
  );

  return workspaceAgents.find((agent) => agent.isDefault)?.id || workspaceAgents[0]?.id || snapshot.agents[0]?.id;
}

function buildDraftScopeKey(workspaceId: string | null, agentId: string | null) {
  if (!workspaceId && !agentId) {
    return null;
  }

  return `${composerDraftStoragePrefix}:${workspaceId ?? "global"}:${agentId ?? "unassigned"}`;
}

function readComposerDraft(scopeKey: string): DraftRecord | null {
  try {
    const rawValue = globalThis.localStorage.getItem(scopeKey);

    if (!rawValue) {
      return null;
    }

    const parsed = JSON.parse(rawValue) as Partial<DraftRecord>;

    if (typeof parsed.mission !== "string") {
      return null;
    }

    return {
      mission: parsed.mission,
      thinking: isThinkingLevel(parsed.thinking) && (parsed.thinking !== "off" || parsed.reasoningVersion === 1)
        ? parsed.thinking : DEFAULT_TASK_THINKING,
      executionMode: parsed.executionMode === "isolated-worktree" ? "isolated-worktree" : "standard",
      browserAccountId: typeof parsed.browserAccountId === "string" ? parsed.browserAccountId : null,
      scheduleMode: isScheduleMode(parsed.scheduleMode) ? parsed.scheduleMode : "now",
      cronExpression: typeof parsed.cronExpression === "string" ? parsed.cronExpression : "0 9 * * 1-5",
      recurrence: isRecurrence(parsed.recurrence) ? parsed.recurrence : "weekdays",
      recurrenceTime: typeof parsed.recurrenceTime === "string" ? parsed.recurrenceTime : "09:00",
      intervalMinutes: typeof parsed.intervalMinutes === "string" ? parsed.intervalMinutes : "60",
      runAt: typeof parsed.runAt === "string" ? parsed.runAt : "",
      timezone: typeof parsed.timezone === "string" && parsed.timezone.trim()
        ? parsed.timezone
        : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
    };
  } catch {
    return null;
  }
}

function writeComposerDraft(scopeKey: string, draft: DraftRecord) {
  try {
    if (
      !draft.mission.trim() && draft.thinking === DEFAULT_TASK_THINKING && draft.executionMode === "standard" && !draft.browserAccountId &&
      draft.scheduleMode === "now" && draft.cronExpression === "0 9 * * 1-5" &&
      draft.recurrence === "weekdays" && draft.recurrenceTime === "09:00" &&
      draft.intervalMinutes === "60" && !draft.runAt &&
      draft.timezone === (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")
    ) {
      globalThis.localStorage.removeItem(scopeKey);
      return;
    }

    globalThis.localStorage.setItem(scopeKey, JSON.stringify(draft));
  } catch {
    // Ignore storage failures so the composer still works without persistence.
  }
}

function formatSecureAccountStatus(value: string) {
  switch (value) {
    case "connected": return "Ready";
    case "needs_verification": return "Needs verification";
    case "expired": return "Sign in again";
    case "recovery_required": return "Recovery needed";
    case "revoked": return "Revoked";
    default: return "Unavailable";
  }
}

function readRecentPrompts(): RecentPrompt[] {
  try {
    const rawValue = globalThis.localStorage.getItem(recentPromptsStorageKey);

    if (!rawValue) {
      return [];
    }

    const parsed = JSON.parse(rawValue);

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .filter((entry): entry is RecentPrompt => {
        return (
          typeof entry === "object" &&
          entry !== null &&
          typeof entry.id === "string" &&
          typeof entry.mission === "string" &&
          typeof entry.agentId === "string" &&
          typeof entry.agentName === "string" &&
          typeof entry.submittedAt === "number"
        );
      })
      .slice(0, maxRecentPrompts);
  } catch {
    return [];
  }
}

function saveRecentPrompt(entry: RecentPrompt) {
  const nextEntries = [
    entry,
    ...readRecentPrompts().filter(
      (existing) =>
        !(
          existing.mission.trim() === entry.mission.trim() &&
          existing.agentId === entry.agentId &&
          existing.workspaceId === entry.workspaceId
        )
    )
  ].slice(0, maxRecentPrompts);

  try {
    globalThis.localStorage.setItem(recentPromptsStorageKey, JSON.stringify(nextEntries));
  } catch {
    return nextEntries;
  }

  return nextEntries;
}

function resizeTextarea(textarea: HTMLTextAreaElement | null) {
  if (!textarea) {
    return;
  }

  textarea.style.height = "0px";
  textarea.style.height = `${Math.min(textarea.scrollHeight, 150)}px`;
}

function mergeMissionText(current: string, next: string) {
  const trimmedCurrent = current.trim();
  const trimmedNext = next.trim();

  if (!trimmedCurrent) {
    return trimmedNext;
  }

  if (!trimmedNext) {
    return trimmedCurrent;
  }

  return `${trimmedCurrent}\n\n${trimmedNext}`;
}

function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return value === "off" || value === "minimal" || value === "low" || value === "medium" || value === "high";
}

function isScheduleMode(value: unknown): value is ScheduleMode {
  return value === "now" || value === "cron" || value === "every" || value === "at";
}

function isRecurrence(value: unknown): value is DraftRecord["recurrence"] {
  return value === "weekdays" || value === "daily" || value === "weekly" || value === "custom";
}
