"use client";

import { type Ref, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { Archive, ArrowDown, ArrowUp, Bot, CalendarClock, ChevronUp, Download, KeyRound, Link2, LoaderCircle, Minus, FileText, Plus, Square, X } from "lucide-react";
import Link from "next/link";
import { resolveEmployeeWorkReadiness } from "@/lib/openclaw/readiness";
import { modelsHref } from "@/lib/openclaw/domains/models-navigation";

import { AgentChatHeader, ChatOption, type ChatNavigation } from "./agent-chat-header";
import { AgentChatModel, chatModelContext } from "./agent-chat-model";
import { EmployeeAvatar } from "@/components/workforce/employee-avatar";
import { AgentChatDelegation } from "@/components/mission-control/agent-chat-delegation";
import type { ChatDelegation } from "@/lib/openclaw/domains/agent-chat-delegation";
import { AgentChatQueue, ChatDeliveryChoice } from "@/components/mission-control/agent-chat-queue";
import type { NativeChatQueue } from "@/lib/openclaw/domains/agent-chat-queue";
import type { ChatExecution } from "@/lib/openclaw/agent-chat-response";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PikoLoader } from "@/components/ui/piko-loader";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/sonner";
import { reportAgentChatVisibility, requestAgentChatSound } from "@/components/mission-control/agent-chat-sounds";
import { AgentChatMessageContent } from "@/components/mission-control/agent-chat-message-content";
import {
  agentChatStateEventName,
  markAgentChatAsSeen,
  mergeAgentChatMessagesForRehydration,
  markAgentInboxAsSeen,
  reconcileAgentChatMessages,
  normalizeAgentChatMessagesForDisplay,
  readAgentChatMessages,
  writeAgentChatMessages,
  type AgentChatMessage
} from "@/components/mission-control/agent-chat-storage";
import {
  agentChatConversationKey,
  detachChatObservers,
  getAgentChatRunSnapshot,
  observeAgentChatStop,
  sendAgentChatMessage,
  type ChatThinking,
  type AgentChatRunSnapshot
} from "@/components/mission-control/agent-chat-runner";
import {
  resolveAgentChatMessageAuthAction,
  resolveAgentChatGatewayRepairAction,
  type AgentChatGatewayRepairAction
} from "@/lib/openclaw/chat-auth-actions";
import { formatAgentDisplayName } from "@/lib/openclaw/presenters";
import {
  directChatAttachmentBytes, directChatAttachmentCount, directChatAttachmentTypes, type DirectChatAttachment
} from "@/lib/openclaw/chat-attachments";
import type { AddModelsProviderId } from "@/lib/openclaw/types";
import type { MissionControlSnapshot, AgentRecord } from "@/lib/agentos/contracts";
import { redactSecretText } from "@/lib/security/redaction";
import { cn } from "@/lib/utils";
import { managerSetupTopics, type ManagerSetupRequest } from "@/components/mission-control/workspace-manager-actions";
import { WorkspaceManagerApprovals } from "@/components/mission-control/workspace-manager-approvals";
import { isWorkspaceManager } from "@/lib/openclaw/domains/workspace-manager";

type ChatMessage = AgentChatMessage;

function readDirectChatAttachment(file: File): Promise<DirectChatAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("The attachment could not be read."));
    reader.onload = () => {
      const data = typeof reader.result === "string" ? reader.result.split(",", 2).at(1) : undefined;
      if (data) resolve({ fileName: file.name, content: data, mimeType: file.type as DirectChatAttachment["mimeType"], origin: "file" });
      else reject(new Error("The attachment could not be read."));
    };
    reader.readAsDataURL(file);
  });
}

function formatChatTime(timestamp: number) {
  if (!Number.isFinite(timestamp)) {
    return "now";
  }

  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(timestamp));
}

function formatChatDate(timestamp: number) {
  if (!Number.isFinite(timestamp)) {
    return "Today";
  }

  const date = new Date(timestamp);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);

  if (isSameCalendarDay(date, today)) {
    return "Today";
  }

  if (isSameCalendarDay(date, yesterday)) {
    return "Yesterday";
  }

  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric"
  }).format(date);
}

function isSameCalendarDay(left: Date, right: Date) {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function shouldShowChatDateSeparator(previousTimestamp: number | undefined, timestamp: number) {
  if (!Number.isFinite(timestamp)) {
    return previousTimestamp === undefined;
  }

  if (typeof previousTimestamp !== "number" || !Number.isFinite(previousTimestamp)) {
    return true;
  }

  return !isSameCalendarDay(new Date(previousTimestamp), new Date(timestamp));
}

// Remember a row and the fraction already read, even on browsers without scroll anchoring.
function readingPosition(list: HTMLElement, timeline: HTMLElement) {
  const rows = timeline.children;
  const top = list.getBoundingClientRect().top;
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (rows[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
    else high = mid;
  }
  const row = rows.item(low);
  if (!row) return null;
  const rect = row.getBoundingClientRect();
  return { row, width: list.clientWidth, fraction: (top - rect.top) / Math.max(1, rect.height) };
}

function ReplyTimer({ startedAt }: { startedAt?: number }) {
  const [observedAt] = useState(() => Date.now());
  const [now, setNow] = useState(observedAt);
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    const tick = () => setNow(Date.now());
    const sync = () => {
      clearInterval(interval);
      if (document.visibilityState !== "visible") return;
      tick();
      interval = setInterval(tick, 1000);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  const seconds = Math.max(0, Math.floor((now - (startedAt ?? observedAt)) / 1000));
  const pad = (part: number) => String(part).padStart(2, "0");
  const label = startedAt ? "Elapsed time" : "Time observed in this view";
  return (
    <span role="timer" aria-label={label} title={label} className="shrink-0 text-xs tabular-nums text-muted-foreground">
      {!startedAt && "In view "}
      {seconds >= 3600 && Math.floor(seconds / 3600) + ":"}
      {seconds >= 3600 ? pad(Math.floor(seconds / 60) % 60) : Math.floor(seconds / 60)}:{pad(seconds % 60)}
    </span>
  );
}

function AgentChatWelcome({
  agentLabel,
  agentEmoji,
  prompts,
  onPrompt
}: {
  agentLabel: string;
  agentEmoji: string | null;
  prompts: Array<{ label: string; text: string }>;
  onPrompt: (text: string) => void;
}) {
  return (
    <div className="w-full max-w-md text-center">
      <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-2xl border border-border bg-muted text-muted-foreground">
        {agentEmoji ? <span aria-hidden="true" className="text-xl">{agentEmoji}</span> : <Bot className="h-5 w-5" aria-hidden="true" />}
      </div>
      <p className="text-base font-semibold tracking-tight text-foreground">Talk with {agentLabel}</p>
      <p className="mt-1.5 text-sm leading-6 text-muted-foreground">What would you like this employee to help with?</p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {prompts.map((prompt) => (
          <button
            key={prompt.label}
            type="button"
            onClick={() => onPrompt(prompt.text)}
            className={cn(
              "rounded-full border border-border bg-background px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            )}
          >
            {prompt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AgentChatDrawer({
  agent,
  snapshot,
  isVisible,
  navigation,
  headingRef,
  surface = "default",
  draftWorkspaceId,
  managerSetup,
  setupResource,
  onRefresh,
  onSnapshotChange,
  onConnectModelProvider,
  onConnectApps
}: {
  agent: AgentRecord;
  snapshot: MissionControlSnapshot;
  isVisible: boolean;
  navigation?: ChatNavigation;
  headingRef?: Ref<HTMLHeadingElement>;
  surface?: "default" | "transparent";
  draftWorkspaceId?: string;
  managerSetup?: ManagerSetupRequest;
  setupResource?: { label: string; open: () => void };
  onRefresh?: () => Promise<void>;
  onSnapshotChange?: (updater: (snapshot: MissionControlSnapshot) => MissionControlSnapshot) => void;
  onConnectModelProvider?: (provider: AddModelsProviderId) => void;
  onConnectApps?: () => void;
}) {
  const [selection, setSelection] = useState<{ agentId: string; id?: string }>();
  const conversationId = selection?.agentId === agent.id ? selection.id : undefined;
  const chatKey = agentChatConversationKey(agent.id, conversationId);
  const endpoint = `/api/agents/${encodeURIComponent(agent.id)}/chat`;
  const conversationLabelId = useId();
  const composerId = useId();
  const setupPanelId = useId();
  const [catalog, setCatalog] = useState<{
    agentId: string;
    conversations: Array<{ id: string; updatedAt: number | null; archived: boolean }>;
  }>();
  const conversations = catalog?.agentId === agent.id ? catalog.conversations : [];
  const savedConversation = conversations.find(({ id }) => id === conversationId);
  const archived = savedConversation?.archived === true;
  const [archiveConfirmation, setArchiveConfirmation] = useState<string>();
  const [updatingArchive, setUpdatingArchive] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [draftFiles, setDraftFiles] = useState<Record<string, File[]>>({});
  const files = draftFiles[chatKey] ?? [];
  const attachmentInput = useRef<HTMLInputElement | null>(null);
  const preparingFiles = useRef(new Set<string>());
  const [preparingFilesFor, setPreparingFilesFor] = useState<string>();
  const draft = drafts[chatKey] ?? "";
  const submittedDraft = useRef<{ chatKey: string; text: string } | null>(null);
  const draftStorageKey = draftWorkspaceId ? `agentos-workforce-chat:${encodeURIComponent(draftWorkspaceId)}:${encodeURIComponent(chatKey)}` : null;
  useEffect(() => {
    if (!draftStorageKey) return;
    try {
      const text = sessionStorage.getItem(draftStorageKey);
      if (text && text.length <= 12000 && redactSecretText(text) === text) {
        setDrafts(current => current[chatKey] === undefined ? { ...current, [chatKey]: text } : current);
      }
    } catch { /* Storage is optional for an unsent draft. */ }
  }, [chatKey, draftStorageKey]);

  const setDraft = (text: string) => {
    submittedDraft.current = null;
    setDrafts((current) => ({ ...current, [chatKey]: text }));
    if (draftStorageKey) {
      try {
        if (text.trim() && text.length <= 12000 && redactSecretText(text) === text) sessionStorage.setItem(draftStorageKey, text);
        else sessionStorage.removeItem(draftStorageKey);
      } catch { /* The in-memory composer remains usable. */ }
    }
  };
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [runSnapshot, setRunSnapshot] = useState<AgentChatRunSnapshot>(() => getAgentChatRunSnapshot(agent.id));
  const [repairingGatewayMessageId, setRepairingGatewayMessageId] = useState<string | null>(null);
  const [stoppingReply, setStoppingReply] = useState(false);
  const [historyUnavailableFor, setHistoryUnavailableFor] = useState<string>();
  const [chatAccessDeniedFor, setChatAccessDeniedFor] = useState<string>();
  const [queueSnapshot, setQueueSnapshot] = useState<{
    chatKey: string;
    sessionId: string | null;
    execution?: ChatExecution;
    delegation?: ChatDelegation;
    pendingInputs: NativeChatQueue | null;
    before: string | null;
  }>();
  const queue = queueSnapshot?.chatKey === chatKey ? queueSnapshot : undefined;
  const [olderHistory, setOlderHistory] = useState<{
    chatKey: string;
    sessionId: string;
    before: string | null;
    messages: ChatMessage[];
  }>();
  const olderPage = olderHistory?.chatKey === chatKey && olderHistory.sessionId === queue?.sessionId ? olderHistory : undefined;
  const olderCursor = olderPage ? olderPage.before : queue?.before;
  const pageLoad = useRef<AbortController | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [steerTarget, setSteerTarget] = useState<string>();
  const refreshConversation = useRef<() => void>(() => {});
  const revealingReplies = useRef(new Set<string>());
  const handleReplyRevealChange = useCallback((id: string, revealing: boolean) => {
    const pending = revealingReplies.current;
    if (revealing) {
      pending.add(id);
    } else if (pending.delete(id) && pending.size === 0) {
      refreshConversation.current();
    }
  }, []);
  const chatAccessDenied = chatAccessDeniedFor === chatKey;
  const [isNearBottom, setIsNearBottom] = useState(true);
  const listRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const appliedManagerSetup = useRef<ManagerSetupRequest | undefined>(undefined);
  const setup = !chatAccessDenied && !conversationId && managerSetup?.agentId === agent.id ? managerSetup : undefined;
  const [minimizedSetup, setMinimizedSetup] = useState<ManagerSetupRequest>();
  const setupMinimized = Boolean(setup && setup === minimizedSetup);
  useEffect(() => {
    if (!isVisible || !managerSetup || managerSetup.agentId !== agent.id || appliedManagerSetup.current === managerSetup) return;

    appliedManagerSetup.current = managerSetup;
    const defaultChatKey = agentChatConversationKey(agent.id);
    setSelection({ agentId: agent.id });
    setDrafts((current) => {
      const previous = current[defaultChatKey];
      if (previous?.trim() && !managerSetupTopics.some((topic) => topic.starter === previous)) return current;
      return { ...current, [defaultChatKey]: managerSetup.topic.starter };
    });
    const focus = requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(focus);
  }, [agent.id, isVisible, managerSetup]);

  const isVisibleRef = useRef(isVisible);
  const isNearBottomRef = useRef(true);
  const reading = useRef<ReturnType<typeof readingPosition>>(null);
  const agentLabel = formatAgentDisplayName(agent);
  const inboxItems = useMemo(() => conversationId ? [] : snapshot.agentInbox.filter((item) => item.agentId === agent.id),
    [agent.id, conversationId, snapshot.agentInbox]);
  const quickPrompts = [
    { label: "Status", text: "Summarize your current work, progress, and next step." },
    { label: "Blockers", text: "What is blocking you right now, if anything?" },
    { label: "Priorities", text: "What needs my attention or decision next?" }
  ];

  const scrollToLatest = () => {
    const list = listRef.current;
    if (!list) {
      return;
    }

    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    list.scrollTo({ top: list.scrollHeight, behavior });
    reading.current = null;
    isNearBottomRef.current = true;
    setIsNearBottom(true);
  };

  const handleTimelineScroll = () => {
    const list = listRef.current;
    if (!list) {
      return;
    }

    // A width change can clamp scrollTop before the resize observer runs.
    if (reading.current && reading.current.width !== list.clientWidth) return;
    const nextIsNearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 2;
    reading.current = nextIsNearBottom || !timelineRef.current ? null : readingPosition(list, timelineRef.current);
    isNearBottomRef.current = nextIsNearBottom;
    setIsNearBottom(nextIsNearBottom);
  };

  const applyQuickPrompt = (text: string) => {
    setDraft(text);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  useEffect(() => {
    isVisibleRef.current = isVisible;
    reportAgentChatVisibility(agent.id, isVisible);

    return () => reportAgentChatVisibility(agent.id, false);
  }, [agent.id, isVisible]);

  useEffect(() => {
    if (!isVisible || runSnapshot.isRunning) return;
    const controller = new AbortController();
    void fetch(`${endpoint}?conversations=1`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const result = await response.json() as { conversations: NonNullable<typeof catalog>["conversations"] };
        if (!controller.signal.aborted) setCatalog({ agentId: agent.id, conversations: result.conversations });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [agent.id, endpoint, isVisible, runSnapshot.isRunning]);

  useEffect(() => {
    const syncAgentChatState = () => {
      const nextRunSnapshot = getAgentChatRunSnapshot(chatKey);

      setRunSnapshot(nextRunSnapshot);
      setMessages(readVisibleAgentChatMessages(chatKey, nextRunSnapshot));
    };

    syncAgentChatState();
    reading.current = null;
    isNearBottomRef.current = true;
    setIsNearBottom(true);

    const handleChatStateChange = (event: Event) => {
      const detail = (event as CustomEvent<{ agentId?: string }>).detail;

      if (!detail || detail.agentId === chatKey) {
        syncAgentChatState();
      }
    };

    window.addEventListener(agentChatStateEventName, handleChatStateChange as EventListener);

    return () => {
      window.removeEventListener(agentChatStateEventName, handleChatStateChange as EventListener);
    };
  }, [chatKey]);

  useEffect(() => {
    if (!isVisible) return;

    const controller = new AbortController();
    const params = new URLSearchParams();
    if (conversationId) params.set("conversation", conversationId);
    const historyUrl = conversationId ? `${endpoint}?${params}` : endpoint;
    params.set("queue", "1");
    const queueUrl = `${endpoint}?${params}`;
    params.delete("queue");
    params.set("watch", "1");
    const finishedObservers = new Set<string>();
    let verifyMissing = false;
    let syncing = false;
    let needsSync = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let recovery: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const checkAgain = (delay: number) => {
      clearTimeout(recovery);
      if (timer === undefined && !controller.signal.aborted) recovery = setTimeout(() => void syncHistory(), delay);
    };
    const unavailable = () => {
      setHistoryUnavailableFor(chatKey);
      failures = Math.min(5, failures + 1);
      checkAgain(Math.min(30_000, 1000 * 2 ** failures));
    };

    const syncHistory = async () => {
      if (controller.signal.aborted || document.visibilityState !== "visible") return;
      if (syncing) {
        needsSync = true;
        return;
      }
      syncing = true;
      clearTimeout(recovery);
      const queueOnly = getAgentChatRunSnapshot(chatKey).isRunning && !finishedObservers.size && !verifyMissing;
      verifyMissing = false;
      const finished = new Set(finishedObservers);
      try {
        const response = await fetch(queueOnly ? queueUrl : historyUrl, {
          method: "GET",
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
        });

        if (!response.ok) {
          if (!controller.signal.aborted) {
            setQueueSnapshot((current) => current?.chatKey === chatKey ? undefined : current);
            if (response.status === 401 || response.status === 403) {
              detachChatObservers(chatKey, "access-denied");
              finishedObservers.clear();
              setChatAccessDeniedFor(chatKey);
              setOlderHistory((current) => current?.chatKey === chatKey ? undefined : current);
              writeAgentChatMessages(chatKey, []);
            } else {
              unavailable();
            }
          }
          return;
        }

        const payload = (await response.json().catch(() => null)) as {
          messages?: AgentChatMessage[];
          sessionId?: string | null;
          execution?: ChatExecution;
          delegation?: ChatDelegation;
          pendingInputs?: NativeChatQueue | null;
          before?: string | null;
        } | null;

        if (controller.signal.aborted) return;
        if (!payload || (!queueOnly && !Array.isArray(payload.messages))) {
          setQueueSnapshot(current => current?.chatKey === chatKey ? undefined : current);
          unavailable();
          return;
        }
        failures = 0;
        const execution = payload.execution;
        const observers = getAgentChatRunSnapshot(chatKey).runs;
        // A POST can stay open after a handoff. Absence from the active IDs
        // warrants reading the transcript, never inferring a completed turn.
        if (execution && execution.state !== "unknown" &&
            (execution.state !== "running" || execution.runIds.length)) {
          const pending = new Set(payload.pendingInputs?.items.filter(i => i.state === "queued").map(i => i.runId));
          const missing = new Set(observers.flatMap(({ runId }) =>
            runId && !execution.runIds.includes(runId) && !pending.has(runId) ? [runId] : []));
          if (missing.size && queueOnly) {
            verifyMissing = true;
            needsSync = true;
          } else if (missing.size && payload.messages) {
            const confirmed = new Set(payload.messages.flatMap(m =>
              m.role === "assistant" && m.phase === "final" && m.runId && missing.has(m.runId) ? [m.runId] : []));
            if (confirmed.size) {
              detachChatObservers(chatKey, confirmed);
              for (const id of confirmed) finished.add(id);
            }
          }
        }
        // A quiet run can outlive both its HTTP observer and a dropped terminal SSE event.
        const observing = getAgentChatRunSnapshot(chatKey).isRunning;
        if (observing || execution?.state === "running" || payload.delegation?.active ||
            payload.pendingInputs?.items.some(item => item.state === "queued")) {
          checkAgain(30_000);
        }
        setQueueSnapshot((current) => {
          const previous = current?.chatKey === chatKey && current.sessionId === payload.sessionId ? current : undefined;
          const prior = previous?.execution;
          const sameRun = execution?.state === "running" && execution.runIds.length === 1 &&
            prior?.state === "running" && prior.runIds.length === 1 && prior.runIds[0] === execution.runIds[0];
          return {
            chatKey,
            sessionId: payload.sessionId ?? null,
            execution: sameRun && !execution.recentActivity?.length
              ? { ...execution, recentActivity: prior.recentActivity } : execution,
            delegation: payload.delegation,
            pendingInputs: payload.pendingInputs ?? null,
            before: queueOnly && previous ? previous.before : payload.before ?? null
          };
        });
        setHistoryUnavailableFor((current) => current === chatKey ? undefined : current);
        setChatAccessDeniedFor((current) => current === chatKey ? undefined : current);
        if (queueOnly || !Array.isArray(payload.messages)) return;

        const currentMessages = readAgentChatMessages(chatKey);
        let mergedMessages: AgentChatMessage[];
        if (observing) {
          // Restore only the finished turns. Other streams still own their local reply placeholders.
          const replies = payload.messages.filter(m => m.role === "assistant" && m.runId && finished.has(m.runId));
          const confirmed = new Set(replies.filter(m => m.phase !== "commentary").map(m => m.runId));
          if (!confirmed.size) return;
          for (const id of confirmed) if (id) finishedObservers.delete(id);
          mergedMessages = mergeAgentChatMessagesForRehydration(
            currentMessages.filter(m => m.role !== "assistant" || !m.runId || !confirmed.has(m.runId)),
            replies.filter(m => confirmed.has(m.runId))
          );
        } else {
          if (revealingReplies.current.size > 0) return;
          finishedObservers.clear();
          mergedMessages = reconcileAgentChatMessages(currentMessages, payload.messages);
        }

        if (agentChatMessagesEqual(currentMessages, mergedMessages)) {
          return;
        }

        writeAgentChatMessages(chatKey, mergedMessages);
      } catch {
        if (!controller.signal.aborted) {
          setQueueSnapshot((current) => current?.chatKey === chatKey ? undefined : current);
          unavailable();
        }
      } finally {
        syncing = false;
        if (needsSync && !controller.signal.aborted) {
          needsSync = false;
          scheduleSync();
        }
      }
    };
    const scheduleSync = () => {
      if (timer !== undefined || controller.signal.aborted) return;
      // An earlier event-driven read supersedes the fallback poll.
      clearTimeout(recovery);
      timer = setTimeout(() => {
        timer = undefined;
        void syncHistory();
      }, 150);
    };
    const events = new EventSource(`${endpoint}?${params}`);
    // On reload the original POST is gone. The same subscription still carries
    // scoped activity, without a history RPC for every tool event.
    events.addEventListener("activity", (event) => {
      if (controller.signal.aborted || document.visibilityState !== "visible") return;
      let update: { runId: string; message: string };
      try { update = JSON.parse(event.data); } catch { return; }
      if (typeof update?.message !== "string" || typeof update.runId !== "string" ||
          getAgentChatRunSnapshot(chatKey).runs.some(run => run.runId === update.runId)) return;
      setQueueSnapshot(current => {
        const execution = current?.execution;
        if (!current || current.chatKey !== chatKey || execution?.state !== "running" ||
            execution.runIds.length !== 1 || execution.runIds[0] !== update.runId) return current;
        const recent = execution.recentActivity ?? [];
        if (recent.at(-1) === update.message) return current;
        return { ...current, execution: { ...execution, recentActivity: [...recent, update.message].slice(-5) } };
      });
    });
    events.addEventListener("history", scheduleSync);
    events.addEventListener("open", scheduleSync);
    refreshConversation.current = scheduleSync;
    let observed = getAgentChatRunSnapshot(chatKey).runs;
    const reconcileAfterSend = (event: Event) => {
      if ((event as CustomEvent<{ agentId: string }>).detail?.agentId !== chatKey) return;
      const next = getAgentChatRunSnapshot(chatKey).runs;
      if (next.length === observed.length && next.every((run, i) =>
        run.userMessageId === observed[i].userMessageId && run.runId === observed[i].runId)) return;
      for (const run of observed) {
        if (run.runId && !next.some(item => item.userMessageId === run.userMessageId)) finishedObservers.add(run.runId);
      }
      observed = next;
      scheduleSync();
    };
    window.addEventListener(agentChatStateEventName, reconcileAfterSend);
    // Let a same-tick unmount abort the initial read before it reaches the Gateway.
    queueMicrotask(() => void syncHistory());
    document.addEventListener("visibilitychange", scheduleSync);
    window.addEventListener("focus", scheduleSync);
    // Losing internet access can still leave a loopback Gateway reachable.
    // Verify the scoped connection before marking it as interrupted.
    window.addEventListener("offline", scheduleSync);
    window.addEventListener("online", scheduleSync);

    return () => {
      controller.abort();
      pageLoad.current?.abort();
      events.close();
      clearTimeout(recovery);
      window.removeEventListener("offline", scheduleSync);
      window.removeEventListener("online", scheduleSync);
      refreshConversation.current = () => {};
      window.removeEventListener(agentChatStateEventName, reconcileAfterSend);
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", scheduleSync);
      window.removeEventListener("focus", scheduleSync);
    };
  }, [chatKey, conversationId, endpoint, isVisible]);

  useEffect(() => {
    if (!isVisible) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      if (isVisibleRef.current && window.matchMedia("(min-width: 1024px)").matches) {
        textareaRef.current?.focus();
      }
    });

    return () => cancelAnimationFrame(frame);
  }, [agent.id, isVisible]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }

    textarea.style.height = "auto";
    const nextHeight = Math.min(Math.max(textarea.scrollHeight, 44), 160);
    textarea.style.height = `${nextHeight}px`;
    textarea.style.overflowY = "auto";
  }, [draft, isVisible]);

  useEffect(() => {
    const list = listRef.current;
    if (!isVisible || !list || typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver(() => {
      if (isNearBottomRef.current) {
        list.scrollTop = list.scrollHeight;
        return;
      }
      const anchor = reading.current;
      if (!anchor || !list.clientWidth || anchor.width === list.clientWidth) return;
      if (!list.contains(anchor.row)) {
        reading.current = null;
        return;
      }
      const rect = anchor.row.getBoundingClientRect();
      anchor.width = list.clientWidth;
      list.scrollTop += rect.top - list.getBoundingClientRect().top + rect.height * anchor.fraction;
    });
    observer.observe(list);
    if (timelineRef.current) observer.observe(timelineRef.current);

    return () => observer.disconnect();
  }, [isVisible]);

  useEffect(() => {
    if (!isVisible) {
      return;
    }

    if (!conversationId) {
      markAgentChatAsSeen(agent.id, messages);
      markAgentInboxAsSeen(agent.id, inboxItems);
    }
  }, [agent.id, conversationId, messages, inboxItems, isVisible]);

  useEffect(() => {
    if (!isVisible || !listRef.current) {
      return;
    }

    if (isNearBottomRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [agent.id, inboxItems.length, isVisible, messages]);

  const canSend = !chatAccessDenied && !archived && preparingFilesFor !== chatKey && Boolean(draft.trim());
  const nativeRunning = queue?.execution?.state === "running";
  const queuedIds = new Set(queue?.pendingInputs?.items.flatMap(item =>
    item.state === "queued" && item.runId ? [item.runId] : []));
  const activeIds = queue?.execution?.runIds.filter(id => !queuedIds.has(id)) ?? [];
  const localActive = runSnapshot.runs.filter(run => run.runId && !queuedIds.has(run.runId));
  const stopRunId = chatAccessDenied || historyUnavailableFor === chatKey ? null :
    activeIds.length === 1 ? activeIds[0] :
    !queue?.execution && localActive.length === 1 ? localActive[0].runId : null;
  const progressRun = nativeRunning
    ? localActive.find(run => run.runId && activeIds.includes(run.runId))
    : runSnapshot.runs.find(run => !run.runId || !queuedIds.has(run.runId));
  const working = nativeRunning || runSnapshot.isRunning || queue?.delegation?.active || Boolean(queue?.pendingInputs?.items.some(item => item.state === "queued"));

  // A choice is scoped to one turn. Never carry steering to another conversation or run.
  const deliveryTarget = isVisible && !archived && !chatAccessDenied && historyUnavailableFor !== chatKey &&
    (nativeRunning || (!queue?.execution && localActive.length > 0))
    ? JSON.stringify([chatKey, queue?.sessionId, stopRunId]) : undefined;
  if (steerTarget && steerTarget !== deliveryTarget) setSteerTarget(undefined);
  const steering = Boolean(steerTarget && steerTarget === deliveryTarget);

  const model = chatModelContext(snapshot, agent, queue?.sessionId);
  const modelScope = JSON.stringify([chatKey, queue?.sessionId, model.modelId]);
  const [nextThinking, setNextThinking] = useState<{ scope: string; level: ChatThinking }>();
  if (nextThinking && nextThinking.scope !== modelScope) setNextThinking(undefined);
  const thinking = nextThinking?.scope === modelScope ? model.levels.find(level => level.id === nextThinking.level)?.id : undefined;
  const localActivity = progressRun?.statusHistory ?? [];
  const nativeActivity = queue?.execution?.recentActivity ?? [];
  const activity = localActivity.length > 2 || !nativeActivity.length ? localActivity : nativeActivity;
  const showProgress = isVisible && !chatAccessDenied && historyUnavailableFor !== chatKey &&
    (nativeRunning || progressRun || queue?.delegation?.active);
  const currentActivity = activity.at(-1) ?? (queue?.delegation?.active ? "Delegated work in progress" : "Awaiting update.");
  const previousActivity = showProgress ? activity.slice(0, -1) : [];

  const displayedMessages = useMemo(() => {
    if (chatAccessDenied) return [];
    if (!olderPage) return messages;
    const currentIds = new Set(messages.map(({ id }) => id));
    return [...olderPage.messages.filter(({ id }) => !currentIds.has(id)), ...messages];
  }, [chatAccessDenied, messages, olderPage]);
  const lastMessage = displayedMessages.at(-1);
  const hasConversation = working || Boolean(queue?.delegation) || Boolean(lastMessage) || inboxItems.length > 0;
  const outcome = queue?.execution?.state;
  const needsConfirmation = !working && lastMessage?.status === "sent" &&
    (lastMessage.phase === "commentary" || (lastMessage.role === "user" && !lastMessage.localAction));

  const loadOlder = async () => {
    if (!olderCursor || !queue?.sessionId || (pageLoad.current && !pageLoad.current.signal.aborted)) return;
    const controller = new AbortController();
    pageLoad.current = controller;
    setLoadingOlder(true);
    const params = new URLSearchParams({ before: olderCursor });
    if (conversationId) params.set("conversation", conversationId);
    try {
      const response = await fetch(`${endpoint}?${params}`, { signal: controller.signal, cache: "no-store" });
      if (response.status === 401 || response.status === 403) {
        if (controller.signal.aborted) return;
        detachChatObservers(chatKey, "access-denied");
        setChatAccessDeniedFor(chatKey);
        setOlderHistory((current) => current?.chatKey === chatKey ? undefined : current);
        writeAgentChatMessages(chatKey, []);
        return;
      }
      if (!response.ok) throw new Error("OpenClaw could not load older messages.");
      const page = await response.json() as { sessionId: string; before: string | null; messages: ChatMessage[] };
      if (controller.signal.aborted || page.sessionId !== queue.sessionId) return;
      setOlderHistory({
        chatKey,
        sessionId: page.sessionId,
        before: page.before === olderCursor ? null : page.before,
        messages: [...page.messages, ...(olderPage?.messages ?? [])]
      });
    } catch (error) {
      if (!controller.signal.aborted) toast.error(error instanceof Error ? error.message : "OpenClaw could not load older messages.");
    } finally {
      if (pageLoad.current === controller) {
        pageLoad.current = null;
        setLoadingOlder(false);
      }
    }
  };

  const stopReply = async () => {
    if (!stopRunId || stoppingReply) return;
    setStoppingReply(true);
    try {
      const aborted = await observeAgentChatStop(chatKey, stopRunId, async () => {
        const response = await fetch(endpoint, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId, runId: stopRunId }),
          signal: AbortSignal.timeout(15_000)
        });
        const result = await response.json().catch(() => null) as { aborted?: boolean; error?: string } | null;
        if (!response.ok || typeof result?.aborted !== "boolean") {
          throw new Error(result?.error || "OpenClaw could not stop this reply.");
        }
        return result.aborted;
      });
      toast.info(aborted ? "Reply stopped." : "This reply is no longer active.");
    } catch (error) {
      toast.error("Could not stop reply.", {
        description: error instanceof Error ? error.message : undefined
      });
    } finally {
      refreshConversation.current();
      setStoppingReply(false);
    }
  };

  const send = async () => {
    const queueMode = steering ? "steer" : "followup";
    const text = draft.trim();
    if (chatAccessDenied || archived || !text || preparingFiles.current.has(chatKey) ||
        (submittedDraft.current?.chatKey === chatKey && submittedDraft.current.text === text)) return;

    let attachments: DirectChatAttachment[] | undefined;
    if (files.length) {
      preparingFiles.current.add(chatKey);
      setPreparingFilesFor(chatKey);
      try {
        attachments = await Promise.all(files.map(readDirectChatAttachment));
      } catch {
        toast.error("An attachment could not be read. Select the file again.");
        return;
      } finally {
        preparingFiles.current.delete(chatKey);
        setPreparingFilesFor((current) => current === chatKey ? undefined : current);
      }
      setDraftFiles((current) => ({ ...current, [chatKey]: [] }));
    }

    setSteerTarget(undefined);
    setNextThinking(undefined);
    requestAgentChatSound("send");
    setDraft("");
    submittedDraft.current = { chatKey, text };
    scrollToLatest();

    try {
      await sendAgentChatMessage({
        thinking,
        queueMode,
        attachments,
        agentId: agent.id,
        conversationId,
        text,
        onRefresh,
        onSnapshotChange,
        onError: (message, confirmed) => {
          const auth = resolveAgentChatMessageAuthAction("error", message, agent.modelId);
          if (confirmed && auth && onConnectModelProvider) {
            toast.error("Chat message failed.", {
              description: auth.detail,
              action: { label: auth.cta, onClick: () => onConnectModelProvider(auth.provider) }
            });
          } else if (confirmed) toast.error("Chat message failed.", { description: message });
          else toast.info(message);
        }
      });
    } finally {
      if (isVisibleRef.current) {
        requestAnimationFrame(() => textareaRef.current?.focus());
      }
    }
  };

  const changeArchive = async () => {
    if (!savedConversation || !queue?.sessionId || updatingArchive) return;
    setUpdatingArchive(true);
    try {
      const requested = !archived;
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-archived", conversationId: savedConversation.id, sessionId: queue.sessionId, archived: requested })
      });
      const result = await response.json().catch(() => null) as { archived?: boolean; error?: string } | null;
      if (!response.ok || result?.archived !== requested) {
        throw new Error(result?.error || "OpenClaw could not confirm the archive change.");
      }
      setCatalog((current) => current?.agentId === agent.id ? {
        ...current,
        conversations: current.conversations.map((conversation) => conversation.id === savedConversation.id
          ? { ...conversation, archived: requested } : conversation)
      } : current);
      toast.info(requested ? "Conversation archived." : "Conversation restored.");
      refreshConversation.current();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to update the conversation archive.");
    } finally {
      setArchiveConfirmation(undefined);
      setUpdatingArchive(false);
    }
  };

  const repairGatewayAccess = async (messageId: string, action: AgentChatGatewayRepairAction) => {
    if (repairingGatewayMessageId || working) {
      return;
    }

    setRepairingGatewayMessageId(messageId);

    try {
      const response = await fetch("/api/settings/gateway", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ action: action.apiAction })
      });
      const result = (await response.json().catch(() => null)) as {
        authStatus?: {
          native?: {
            ok?: boolean;
            issue?: string | null;
          };
        };
        error?: string;
      } | null;

      if (!response.ok) {
        throw new Error(result?.error || "Gateway access could not be repaired.");
      }

      if (result?.authStatus?.native && result.authStatus.native.ok === false) {
        throw new Error(result.authStatus.native.issue || "Gateway access still needs attention.");
      }

      toast.success(`${action.label} repaired.`, {
        description: "Check the conversation before resending the message."
      });
      await onRefresh?.().catch(() => undefined);
    } catch (error) {
      toast.error("Gateway repair failed.", {
        description: error instanceof Error ? error.message : "Unable to repair Gateway access."
      });
    } finally {
      setRepairingGatewayMessageId(null);
      if (isVisibleRef.current) {
        requestAnimationFrame(() => textareaRef.current?.focus());
      }
    }
  };

  return (
    <div
      className={cn(
        "chat-workspace flex h-full min-h-0 min-w-0 flex-col text-foreground",
        surface === "transparent" ? "bg-transparent" : "bg-background"
      )}
    >
      <AgentChatHeader agent={agent} name={agentLabel} navigation={navigation} headingRef={headingRef}
        onCreate={() => {
          const id = globalThis.crypto?.randomUUID?.();
          if (id) setSelection({ agentId: agent.id, id });
          else toast.error("Starting a new conversation requires a secure connection.");
        }}
        conversation={<>
          <label htmlFor={conversationLabelId} className="sr-only">Conversation</label>
          <select
            id={conversationLabelId}
            value={conversationId ?? ""}
            onChange={(event) => setSelection({ agentId: agent.id, id: event.target.value || undefined })}
            className="chat-conversation appearance-none"
          >
            <option value="">Default conversation</option>
            {conversationId && !conversations.some(({ id }) => id === conversationId) ? (
              <option value={conversationId}>New conversation</option>
            ) : null}
            {conversations.map(({ id, updatedAt, archived }) => (
              <option key={id} value={id}>
                {updatedAt ? `${formatChatDate(updatedAt)} · ${formatChatTime(updatedAt)}` : id.slice(0, 8)}
                {archived ? " · Archived" : ""}
              </option>
            ))}
          </select>
        </>}>
        <ChatOption onClick={() => { scrollToLatest(); textareaRef.current?.focus(); }}>
          <ArrowDown className="size-4" />Latest message
        </ChatOption>
        {isVisible && !chatAccessDenied && isWorkspaceManager(agent) && onConnectApps && <>
          <ChatOption onClick={onConnectApps}><Link2 className="size-4" />Connect apps</ChatOption>
          <Link href={`/operations?workspaceId=${encodeURIComponent(agent.workspaceId)}&view=jobs`}>
            <CalendarClock className="size-4" />Automations
          </Link>
        </>}
        {savedConversation && queue?.sessionId && !chatAccessDenied && !archived && (
          <ChatOption disabled={updatingArchive || Boolean(working)} onClick={() => setArchiveConfirmation(savedConversation.id)}>
            <Archive className="size-4" />Archive conversation
          </ChatOption>
        )}
      </AgentChatHeader>
      {archived && queue?.sessionId && !chatAccessDenied && (
        <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-1 sm:px-6">
          <p className="text-xs text-muted-foreground">Restore this conversation to send messages.</p>
          <Button type="button" variant="ghost" size="sm" disabled={updatingArchive || working} onClick={() => void changeArchive()}>
            Restore conversation
          </Button>
        </div>
      )}
      <Dialog open={archiveConfirmation !== undefined && archiveConfirmation === conversationId} onOpenChange={(open) => {
        if (!open && !updatingArchive) setArchiveConfirmation(undefined);
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive conversation?</DialogTitle>
            <DialogDescription>
              OpenClaw stops active or queued work in this conversation. You can still read its history or restore it later.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={updatingArchive} onClick={() => setArchiveConfirmation(undefined)}>Cancel</Button>
            <Button type="button" disabled={updatingArchive} onClick={() => void changeArchive()}>Archive</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {chatAccessDenied ? (
        <p role="status" className="shrink-0 border-b border-border/70 px-4 py-2 text-sm text-muted-foreground sm:px-6">
          Direct chat requires an authorized operator and a native OpenClaw Gateway connection.
        </p>
      ) : historyUnavailableFor === chatKey ? (
        <p role="status" className="shrink-0 border-b border-border/70 px-4 py-2 text-sm text-muted-foreground sm:px-6">
          Connection interrupted. The current reply is unconfirmed.{" "}
          <button type="button" className="underline" onClick={() => refreshConversation.current()}>Check again</button>
        </p>
      ) : null}
      {isVisible && !chatAccessDenied && isWorkspaceManager(agent) ? (
        <WorkspaceManagerApprovals key={chatKey} agentId={agent.id} conversationId={conversationId}
          active={working} onRefresh={onRefresh} />
      ) : null}
      <div className="relative min-h-16 flex-1">
        <div
          role="region"
          aria-label="Conversation messages"
          tabIndex={0}
          ref={listRef}
          onScroll={handleTimelineScroll}
          className="h-full min-h-0 overflow-y-auto overscroll-contain"
        >
          <div ref={timelineRef} className="chat-transcript mx-auto flex w-full max-w-2xl flex-col gap-[18px] px-5 py-5 [@media(max-height:640px)]:py-2">
            {!chatAccessDenied && olderCursor ? (
              <Button type="button" size="sm" variant="ghost" className="self-center" disabled={loadingOlder} onClick={() => void loadOlder()}>
                {loadingOlder ? "Loading older messages…" : "Load older messages"}
              </Button>
            ) : null}
            {!hasConversation ? (
              <div className="flex min-h-[min(58dvh,560px)] w-full items-center justify-center py-8">
                <AgentChatWelcome
                  agentLabel={agentLabel}
                  agentEmoji={agent.identity.emoji || null}
                  prompts={quickPrompts}
                  onPrompt={applyQuickPrompt}
                />
              </div>
            ) : null}
            {inboxItems.map((item) => <AgentInboxItemBubble key={item.id} item={item} />)}
            {displayedMessages.map((entry, index) => {
              const isUser = entry.role === "user";
              const isSystem = entry.role === "system";
              const activeRun = runSnapshot.runs.find((run) => run.assistantMessageId === entry.id);
              const userRun = isUser ? runSnapshot.runs.find(run => run.userMessageId === entry.id) : undefined;
              const isPendingUser = Boolean(userRun && !userRun.runId);
              const isQueued = Boolean(entry.runId && queuedIds.has(entry.runId));
              if (activeRun && !entry.text) return null;
              const progressiveReply = isVisible && entry.role === "assistant" && entry.submissionId &&
                entry.id === `${entry.submissionId}:reply` && entry.status !== "error" && !entry.localAction;
              const errorMessage = entry.errorMessage?.trim();
              const gatewayRepairAction = errorMessage ? resolveAgentChatGatewayRepairAction(errorMessage) : null;
              const authAction = !gatewayRepairAction
                ? resolveAgentChatMessageAuthAction(entry.status, errorMessage, agent.modelId)
                : null;
              const showDateSeparator = shouldShowChatDateSeparator(displayedMessages[index - 1]?.createdAt, entry.createdAt);

              return (
                <div key={entry.id} className="w-full">
                  {showDateSeparator ? (
                    <div className="chat-date" role="separator" aria-label={formatChatDate(entry.createdAt)}>
                      <time
                        dateTime={Number.isFinite(entry.createdAt) ? new Date(entry.createdAt).toISOString() : undefined}
                        className="px-2.5 py-1 text-xs font-medium text-muted-foreground"
                      >
                        {formatChatDate(entry.createdAt)}
                      </time>
                    </div>
                  ) : null}
                  <div className={cn("flex w-full", isUser ? "justify-end" : "justify-start")}>
                    <div className={cn("min-w-0", isUser ? "max-w-[82%]" : isSystem ? "w-full max-w-xl" : "w-full")}>
                      {!isUser && !isSystem && (index === 0 || displayedMessages[index - 1]?.role !== "assistant" || showDateSeparator) && (
                        <div className="mb-2 flex min-w-0 items-center gap-2 text-sm font-bold">
                          <EmployeeAvatar name={agentLabel} agent={agent} className="size-7 rounded-full" />
                          <span className="truncate">{agentLabel}</span>
                          <time className="shrink-0 text-xs font-medium text-muted-foreground">{formatChatTime(entry.createdAt)}</time>
                        </div>
                      )}
                      {isUser ? (
                        <div className={cn("chat-bubble rounded-[19px] rounded-br-md px-4 py-2.5 text-[15px] leading-6 text-foreground", isPendingUser && "opacity-80")}>
                          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{entry.text}</p>
                        </div>
                      ) : isSystem ? (
                        <div className="rounded-xl border-l-2 border-border bg-muted/40 px-4 py-3 text-sm leading-6 text-muted-foreground">
                          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{entry.text}</p>
                        </div>
                      ) : entry.phase === "commentary" ? (
                        <div className="border-l-2 border-border pl-3 text-sm text-muted-foreground">
                          <span className="text-xs font-medium">Progress update</span>
                          <AgentChatMessageContent text={entry.text} />
                        </div>
                      ) : (
                        <AgentChatMessageContent text={entry.text} className="text-[15.5px] leading-6"
                          reveal={progressiveReply ? { id: entry.id, isStreaming: entry.status === "sending", onChange: handleReplyRevealChange } : undefined}
                        />
                      )}

                      {entry.deliverables?.length ? <ul className="mt-3 grid gap-2">
                        {entry.deliverables.map((file) => <li key={file.path} className="min-w-0">
                          <a href={file.href} title={file.path} className="flex min-h-14 items-center gap-3 rounded-xl border border-border p-3 text-sm font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"><FileText aria-hidden className="size-5" /></span>
                            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{file.path.split("/").at(-1)}</span>
                            <Download className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                          </a>
                        </li>)}
                      </ul> : null}
                      {!activeRun && (isUser || isSystem || (displayedMessages[index - 1]?.role === "assistant" && !showDateSeparator)) ? (
                        <time
                          dateTime={Number.isFinite(entry.createdAt) ? new Date(entry.createdAt).toISOString() : undefined}
                          className={cn("mt-1.5 block text-[10px] leading-4 text-muted-foreground/75", isUser && "text-right")}
                        >
                          {formatChatTime(entry.createdAt)}
                        </time>
                      ) : null}

                      {isUser && (userRun || isQueued) ? (
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          {isQueued ? "Queued" : isPendingUser ? "Sending…" :
                            userRun?.queueMode === "steer" ? "Steering requested" : "Accepted"}
                        </p>
                      ) : null}

                      {entry.status === "error" ? (
                        <div className={cn("mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs", isUser && "justify-end")}>
                          <span className="text-destructive">
                            {isUser ? "Message could not be sent." : "The reply ended early."}
                          </span>
                          {isUser && authAction && onConnectModelProvider ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => onConnectModelProvider(authAction.provider)}
                              title={authAction.detail}
                              className="h-7 rounded-full px-2 text-xs font-medium text-foreground hover:bg-muted"
                            >
                              <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                              Fix {authAction.label}
                            </Button>
                          ) : null}
                          {isUser && gatewayRepairAction ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => void repairGatewayAccess(entry.id, gatewayRepairAction)}
                              disabled={Boolean(repairingGatewayMessageId) || working}
                              title={gatewayRepairAction.detail}
                              className="h-7 rounded-full px-2 text-xs font-medium text-foreground hover:bg-muted"
                            >
                              {repairingGatewayMessageId === entry.id ? (
                                <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                              )}
                              {gatewayRepairAction.cta}
                            </Button>
                          ) : null}
                          {errorMessage ? (
                            <details className="text-muted-foreground">
                              <summary className="cursor-pointer rounded px-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                Details
                              </summary>
                              <p className="mt-1 max-w-xl whitespace-pre-wrap break-words text-[11px] leading-5 [overflow-wrap:anywhere]">
                                {errorMessage}
                              </p>
                            </details>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
            {isVisible && !chatAccessDenied && historyUnavailableFor !== chatKey && (queue?.delegation || previousActivity.length > 0) && (
              <AgentChatDelegation key={JSON.stringify(["work", chatKey, queue?.sessionId])}
                work={queue?.delegation} activity={previousActivity} refresh={() => refreshConversation.current()} />
            )}
          </div>
        </div>

        {!isNearBottom ? (
          <button
            type="button"
            aria-label="Scroll to the latest message"
            onClick={scrollToLatest}
            className="absolute bottom-3 left-1/2 z-10 inline-flex h-9 -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-background/95 px-3 text-xs font-medium text-foreground shadow-md transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            Latest message
          </button>
        ) : null}
      </div>

      <div className="chat-bottom flex min-h-0 max-h-[75%] flex-col px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="relative mx-auto flex min-h-0 w-full max-w-2xl flex-col">
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            {setup ? (
              <div id={setupPanelId} hidden={setupMinimized} className="mb-2 rounded-xl border border-violet-500/30 bg-violet-500/5 px-3 py-2.5 pr-14">
                <p className="text-sm font-semibold">{setup.topic.title}</p>
                <p className="text-xs leading-relaxed text-muted-foreground">{setup.topic.description}. Send a message to get the next step.</p>
                {setupResource || (draft && draft !== setup.topic.starter) ? (
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {setupResource ? <Button type="button" variant="ghost" size="sm" className="min-h-10 px-2" onClick={setupResource.open}>{setupResource.label}</Button> : null}
                    {draft && draft !== setup.topic.starter ? <Button type="button" variant="ghost" size="sm" className="min-h-10 px-2" onClick={() => { setDraft(setup.topic.starter); textareaRef.current?.focus(); }}>Use suggested message</Button> : null}
                  </div>
                ) : null}
              </div>
            ) : null}
            {!chatAccessDenied && historyUnavailableFor !== chatKey && needsConfirmation && (
              <div role="status" className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                {outcome === "failed" ? "OpenClaw reported a failed run." :
                  outcome === "cancelled" ? "Reply stopped." : "Final reply not confirmed."}
                <button type="button" className="min-h-10 underline" onClick={() => refreshConversation.current()}>Check again</button>
              </div>
            )}
            {showProgress && (
              <section aria-label="Reply progress" className="flex min-h-12 items-center gap-2 px-1">
                <PikoLoader inline open
                  title={nativeRunning || queue?.delegation?.active ? "Working…" : progressRun?.runId ? "Waiting for OpenClaw…" : "Sending…"}
                  description={currentActivity}
                  className={cn("chat-piko min-w-0 flex-1 gap-1 border-0 bg-transparent p-0 [&>div:first-child]:size-10",
                    activity.length && "chat-piko-active")} />
                <ReplyTimer key={JSON.stringify([chatKey, progressRun?.userMessageId ?? activeIds])} startedAt={queue?.execution?.startedAt} />
                {stopRunId ? (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="Stop reply"
                    disabled={stoppingReply}
                    className="size-10 shrink-0 rounded-full border border-border p-0"
                    onClick={stopReply}
                  >
                    {stoppingReply ? <LoaderCircle className="h-4 w-4 animate-spin" /> :
                      <Square className="h-4 w-4 fill-current" />}
                  </Button>
                ) : null}
              </section>
            )}
            {!chatAccessDenied && queue?.pendingInputs && queue.pendingInputs.total > 0 ? (
              <AgentChatQueue
                key={JSON.stringify([chatKey, queue.sessionId])} queue={queue.pendingInputs} compact={Boolean(queue.delegation)}
                endpoint={endpoint} sessionId={queue.sessionId} chatKey={chatKey}
                focusComposer={() => textareaRef.current?.focus({ preventScroll: true })}
                conversationId={conversationId} refresh={() => refreshConversation.current()}
              />
            ) : null}
            {resolveEmployeeWorkReadiness(snapshot, agent.modelId).label === "Connect a model" &&
              <Link href={modelsHref("all", agent.id)} className="flex min-h-11 items-center px-2 text-sm font-medium text-primary hover:underline">
                Connect a model before sending a message
              </Link>}
          </div>
          <form
            aria-label="Send an agent message"
            className="agent-chat-composer flex shrink-0 flex-col rounded-[20px] border bg-card p-2 shadow-sm"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
            onPointerDown={(event) => {
              const target = event.target as HTMLElement | null;
              if (!target || target.closest("textarea, button, select, a, [role=dialog]") || !event.currentTarget.contains(target)) return;
              textareaRef.current?.focus();
            }}
          >
            <label htmlFor={composerId} className="sr-only">Message {agentLabel}</label>
            <Textarea
              id={composerId}
              name="message"
              disabled={chatAccessDenied || archived || preparingFilesFor === chatKey}
              aria-describedby={deliveryTarget ? composerId + "-hint" : undefined}
              ref={textareaRef}
              rows={1}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey) return;
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
              placeholder={`Message ${agentLabel}…`}
              className="min-h-11 min-w-0 max-h-[160px] cursor-text resize-none border-0 bg-transparent px-2 py-2 text-base leading-6 shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 sm:text-[15px]"
            />

            <div className="chat-tools flex min-w-0 items-center gap-1">
              <input type="file" multiple hidden ref={attachmentInput} accept={directChatAttachmentTypes.join(",")}
                onChange={(event) => {
                  const selected = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  if (!selected.length) return;
                  if (files.length + selected.length > directChatAttachmentCount || selected.some((file) =>
                    file.size === 0 || file.size > directChatAttachmentBytes ||
                    !directChatAttachmentTypes.some((type) => type === file.type))) {
                    toast.error("Attach up to three JPEG, PNG, WebP, PDF, or plain text files, up to 2 MB each.");
                    return;
                  }
                  setDraftFiles((current) => ({ ...current, [chatKey]: [...files, ...selected] }));
                }}
              />
              <Button type="button" variant="ghost" aria-label="Attach files" title={draftWorkspaceId ? "Up to 3 attachments, 2 MB each" : undefined} className="h-11 w-11 rounded-full p-0"
                disabled={chatAccessDenied || archived || preparingFilesFor === chatKey || files.length >= directChatAttachmentCount}
                onClick={() => attachmentInput.current?.click()}>
                <Plus className="h-4 w-4" aria-hidden="true" />
              </Button>
              {!chatAccessDenied && !archived && (
                <AgentChatModel key={modelScope} context={model} agent={agent} snapshot={snapshot} thinking={thinking}
                  busy={Boolean(working || !queue?.execution || queue.execution.state === "unknown" || historyUnavailableFor === chatKey)}
                  onRefresh={onRefresh} onSnapshotChange={onSnapshotChange}
                  onThinking={level => setNextThinking(level ? { scope: modelScope, level } : undefined)} />
              )}
              <div className="flex-1" />
              {deliveryTarget && (
                <ChatDeliveryChoice id={composerId} steering={steering}
                  onChange={selected => setSteerTarget(selected ? deliveryTarget : undefined)} />
              )}
              {setup ? (
                <Button type="button" variant="ghost" size="icon"
                  aria-label={`${setupMinimized ? "Expand" : "Minimize"} ${setup.topic.title} card`}
                  aria-controls={setupPanelId} aria-expanded={!setupMinimized}
                  className={cn("rounded-lg text-muted-foreground", setupMinimized ? "size-10 shrink-0" : "absolute right-0.5 top-0.5")}
                  onClick={() => setMinimizedSetup(setupMinimized ? undefined : setup)}>
                  {setupMinimized ? <ChevronUp aria-hidden="true" className="size-4" /> : <Minus aria-hidden="true" className="size-4" />}
                </Button>
              ) : null}
              <Button
                type="submit"
                aria-label="Send message"
                aria-describedby={deliveryTarget ? composerId + "-hint" : undefined}
                title={steering ? "Steer current reply" : deliveryTarget ? "Send follow-up" : "Send message"}
                disabled={!canSend}
                className="h-11 w-11 rounded-full p-0 shadow-none"
              >
                <ArrowUp className="size-5" />
              </Button>
            </div>
          </form>
          {files.length ? (
            <ul className="mt-2 flex max-h-24 flex-wrap gap-2 overflow-y-auto" aria-label="Attachments to send">
              {files.map((file, index) => (
                <li key={`${file.name}:${file.lastModified}:${index}`} className="flex min-w-0 max-w-full items-center gap-1 rounded-lg border border-border pl-2 text-xs">
                  <span className="truncate" title={file.name}>{file.name}</span>
                  <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${file.name}`}
                    disabled={preparingFilesFor === chatKey}
                    onClick={() => setDraftFiles((current) => ({ ...current, [chatKey]: files.filter((_, fileIndex) => index !== fileIndex) }))}>
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function readVisibleAgentChatMessages(agentId: string, runSnapshot: AgentChatRunSnapshot): ChatMessage[] {
  return normalizeAgentChatMessagesForDisplay(readAgentChatMessages(agentId), runSnapshot);
}

function AgentInboxItemBubble({ item }: { item: MissionControlSnapshot["agentInbox"][number] }) {
  const sourceLabel = item.sourceAgentName || item.sourceAgentId || "OpenClaw";
  const provenanceLabel = item.provenance === "openclaw-task" ? "OpenClaw task" : "OpenClaw runtime";
  const reference = item.taskId || item.runtimeId || item.sessionId || item.runId || null;

  return (
    <div className="w-full border-l-2 border-violet-500/40 py-1 pl-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        <span className="font-medium text-foreground">Handoff result</span>
        <span>{sourceLabel} · {provenanceLabel}</span>
      </div>
      <p className="mt-1 text-sm font-medium text-foreground">{item.title}</p>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">
        {item.summary}
      </p>
      {reference ? <p className="mt-1.5 truncate font-mono text-[10px] text-muted-foreground/75">{reference}</p> : null}
    </div>
  );
}

function agentChatMessagesEqual(left: readonly AgentChatMessage[], right: readonly AgentChatMessage[]) {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((message, index) => {
    const other = right[index];

    return Boolean(
      other &&
        message.id === other.id &&
        message.role === other.role &&
        message.text === other.text &&
        message.createdAt === other.createdAt &&
        message.status === other.status &&
        message.errorMessage === other.errorMessage &&
        message.phase === other.phase &&
        message.runId === other.runId
    );
  });
}
