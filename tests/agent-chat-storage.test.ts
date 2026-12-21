import assert from "node:assert/strict";
import { test } from "node:test";

import {
  mergeAgentChatMessagesForRehydration,
  normalizeAgentChatMessagesForDisplay,
  reconcileAgentChatMessages,
  resolveAgentChatLatestAssistantAt,
  resolveAgentChatUnreadCount,
  resolveAgentInboxUnreadCount,
  type AgentChatMessage
} from "@/components/mission-control/agent-chat-storage";

test("canonical chat removes messages from an earlier installation even when the server has no history", () => {
  const stale: AgentChatMessage = { id: "cached-old", role: "user", text: "Old context", createdAt: 1, status: "sent" };
  const saved: AgentChatMessage = { id: "native-new", role: "user", text: "Current context", createdAt: 2, status: "sent" };
  const failed: AgentChatMessage = { id: "local-error", role: "user", text: "Retry me", createdAt: 3, status: "error" };
  assert.deepEqual(reconcileAgentChatMessages([stale], []), []);
  assert.deepEqual(reconcileAgentChatMessages([stale, failed], [saved]), [saved, failed]);
});

test("agent chat unread counts only completed assistant replies", () => {
  const messages: AgentChatMessage[] = [
    {
      id: "user-1",
      role: "user",
      text: "Hello",
      createdAt: 1,
      status: "sent"
    },
    {
      id: "assistant-1",
      role: "assistant",
      text: "Still thinking",
      createdAt: 2
    },
    {
      id: "assistant-2",
      role: "assistant",
      text: "Final answer",
      createdAt: 3,
      status: "sent"
    }
  ];

  assert.equal(resolveAgentChatLatestAssistantAt(messages), 3);
  assert.equal(resolveAgentChatUnreadCount(messages, null), 1);
  assert.equal(resolveAgentChatUnreadCount(messages, 1), 1);
  assert.equal(resolveAgentChatUnreadCount(messages, 3), 0);
});

test("agent inbox unread counts OpenClaw-derived results after last seen", () => {
  assert.equal(
    resolveAgentInboxUnreadCount(
      [
        { updatedAt: 10 },
        { updatedAt: 20 },
        { updatedAt: null }
      ],
      10
    ),
    1
  );
  assert.equal(resolveAgentInboxUnreadCount([{ updatedAt: 10 }], null), 1);
});

test("agent chat display keeps only the active turn pending", () => {
  const messages: AgentChatMessage[] = [
    {
      id: "old-user",
      role: "user",
      text: "Earlier message",
      createdAt: 1,
      status: "sending"
    },
    {
      id: "old-assistant",
      role: "assistant",
      text: "Earlier draft",
      createdAt: 2,
      status: "sending"
    },
    {
      id: "active-user",
      role: "user",
      text: "Current message",
      createdAt: 3,
      status: "sending"
    },
    {
      id: "active-assistant",
      role: "assistant",
      text: "",
      createdAt: 4,
      status: "sending"
    }
  ];

  const visibleMessages = normalizeAgentChatMessagesForDisplay(messages, {
    runs: [{ userMessageId: "active-user", assistantMessageId: "active-assistant" }]
  });

  assert.deepEqual(
    visibleMessages.map((message) => ({
      id: message.id,
      status: message.status
    })),
    [
      { id: "old-user", status: "sent" },
      { id: "old-assistant", status: "error" },
      { id: "active-user", status: "sending" },
      { id: "active-assistant", status: "sending" }
    ]
  );
});

test("agent chat rehydration preserves distinct transcript messages with equal text", () => {
  const currentMessages: AgentChatMessage[] = [
    {
      id: "local-user",
      role: "user",
      text: "Hello",
      createdAt: 1,
      status: "sent"
    },
    {
      id: "local-assistant",
      role: "assistant",
      text: "Local reply",
      createdAt: 2,
      status: "sent"
    }
  ];
  const rehydratedMessages: AgentChatMessage[] = [
    {
      id: "openclaw-user",
      role: "user",
      text: "Hello",
      createdAt: 10,
      status: "sent"
    },
    {
      id: "openclaw-assistant",
      role: "assistant",
      text: "OpenClaw reply",
      createdAt: 11,
      status: "sent",
      runId: "run-1"
    }
  ];

  const merged = mergeAgentChatMessagesForRehydration(currentMessages, rehydratedMessages);

  assert.deepEqual(
    merged.map((message) => ({
      role: message.role,
      text: message.text,
      status: message.status,
      runId: message.runId
    })),
    [
      { role: "user", text: "Hello", status: "sent", runId: undefined },
      { role: "assistant", text: "Local reply", status: "sent", runId: undefined },
      { role: "user", text: "Hello", status: "sent", runId: undefined },
      { role: "assistant", text: "OpenClaw reply", status: "sent", runId: "run-1" }
    ]
  );
});

test("agent chat rehydration upgrades a provisional message by submission identity", () => {
  const merged = mergeAgentChatMessagesForRehydration(
    [{
      id: "local-user",
      role: "user",
      text: "Hello",
      createdAt: 1,
      status: "sending",
      submissionId: "submission-1"
    }],
    [{
      id: "native-message-7",
      role: "user",
      text: "Hello",
      createdAt: 2,
      status: "sent",
      submissionId: "submission-1",
      messageSeq: 7
    }]
  );

  assert.deepEqual(merged, [{
    id: "native-message-7",
    role: "user",
    text: "Hello",
    createdAt: 1,
    status: "sent",
    submissionId: "submission-1",
    messageSeq: 7
  }]);
});

test("equal-time Gateway commentary cannot overwrite the final response on refresh", () => {
  const row = { id: "history:187", messageSeq: 187, role: "assistant", createdAt: 100, status: "sent", submissionId: "turn" } as const;
  const note = { ...row, phase: "commentary", text: "Checking" } as const;
  const answer = { ...row, phase: "final", text: "Done" } as const;
  const messages = reconcileAgentChatMessages([], [note, answer, answer]);
  assert.deepEqual(messages.map(m => m.text), ["Checking", "Done"]);
  assert.equal(new Set(messages.map(m => m.id)).size, 2);
  assert.deepEqual(mergeAgentChatMessagesForRehydration(messages, [note, answer]), messages);
});

test("progress does not create extra unread replies or mark the final as seen", () => {
  const note = { id: "one", role: "assistant", text: "Checking", phase: "commentary", createdAt: 10, status: "sent" } as const;
  assert.equal(resolveAgentChatLatestAssistantAt([note]), null);
  assert.equal(resolveAgentChatUnreadCount([note, { ...note, phase: "final", id: "two" }], 0), 1);
});
