export const requiredChatOperations = {
  "run turn": "chat.send",
  "stream turn": "chat.send",
  "queue withdrawal": "chat.abort",
  "reconnect replay": "chat.history",
  abort: "sessions.abort",
  steer: "chat.send",
  inject: "chat.inject",
  "delegated work": "sessions.list"
} as const;
