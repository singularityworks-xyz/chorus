const assistantMessages = new Map<string, Map<string, Set<string>>>();

const MAX_TRACKED_MESSAGES_PER_SESSION = 512;
const MAX_TRACKED_SESSIONS = 4096;
const MAX_REASONING_PARTS_PER_MESSAGE = 256;

function sessionKey(scope: string, sessionID: string): string {
  return `${scope}\0${sessionID}`;
}

export function hasAssistantMessage(
  scope: string,
  sessionID: string,
  messageID: string
): boolean {
  return (
    assistantMessages.get(sessionKey(scope, sessionID))?.has(messageID) ?? false
  );
}

export function recordAssistantMessage(
  scope: string,
  sessionID: string,
  messageID: string
): void {
  const key = sessionKey(scope, sessionID);
  let messages = assistantMessages.get(key);
  if (messages) {
    assistantMessages.delete(key);
  } else {
    messages = new Map();
    if (assistantMessages.size >= MAX_TRACKED_SESSIONS) {
      const [oldest] = assistantMessages.keys();
      if (oldest) {
        assistantMessages.delete(oldest);
      }
    }
  }
  assistantMessages.set(key, messages);

  if (messages.has(messageID)) {
    return;
  }
  if (messages.size >= MAX_TRACKED_MESSAGES_PER_SESSION) {
    const [oldest] = messages.keys();
    if (oldest) {
      messages.delete(oldest);
    }
  }

  messages.set(messageID, new Set());
}

export function recordReasoningPart(
  scope: string,
  sessionID: string,
  messageID: string,
  partID: string
): void {
  const parts = assistantMessages
    .get(sessionKey(scope, sessionID))
    ?.get(messageID);
  if (!parts || parts.has(partID)) {
    return;
  }
  if (parts.size >= MAX_REASONING_PARTS_PER_MESSAGE) {
    const [oldest] = parts;
    if (oldest) {
      parts.delete(oldest);
    }
  }
  parts.add(partID);
}

export function isReasoningPart(
  scope: string,
  sessionID: string,
  messageID: string,
  partID: string
): boolean {
  return (
    assistantMessages
      .get(sessionKey(scope, sessionID))
      ?.get(messageID)
      ?.has(partID) ?? false
  );
}

export function resetMessageTracking(): void {
  assistantMessages.clear();
}
