import type { Part } from "@opencode-ai/sdk/v2";
import {
  recordAssistantMessage,
  recordReasoningPart,
} from "./message-tracking";
import { normalizeAssistantPart } from "./parts";
import type { NormalizedAgentEvent, SessionMessageWithParts } from "./types";

function normalizeHistoryPart(
  sessionID: string,
  message: SessionMessageWithParts["info"],
  part: Part
): NormalizedAgentEvent | null {
  const event = normalizeAssistantPart(
    {
      messageID: message.id,
      sessionID,
      sourceEventId: `history:${message.id}:${part.id}`,
      timestamp: message.time.created,
      type: "message.part.updated",
    },
    part
  );
  return event.partID ? event : null;
}

export function normalizeSessionHistory(
  sessionID: string,
  messages: SessionMessageWithParts[],
  scope = "default"
): NormalizedAgentEvent[] {
  const events: NormalizedAgentEvent[] = [];
  for (const message of messages) {
    if (message.info.role !== "assistant") {
      continue;
    }
    recordAssistantMessage(scope, sessionID, message.info.id);
    for (const part of message.parts) {
      if (part.type === "reasoning") {
        recordReasoningPart(scope, sessionID, message.info.id, part.id);
      }
      const event = normalizeHistoryPart(sessionID, message.info, part);
      if (event) {
        events.push(event);
      }
    }
  }
  return events;
}

function hasCompletedAnswer(message?: SessionMessageWithParts) {
  if (!message || message.info.role !== "assistant") {
    return false;
  }
  const { info, parts } = message;
  if (
    info.error ||
    info.summary ||
    parts.some(
      (part) => part.type === "tool" && !part.metadata?.providerExecuted
    )
  ) {
    return false;
  }
  if (info.finish) {
    return info.finish === "stop";
  }
  // Older histories can omit the finish reason. Streaming text alone is insufficient.
  return parts.some(
    (part) =>
      part.type === "text" &&
      !part.ignored &&
      !part.synthetic &&
      part.text.trim() &&
      info.time.completed !== undefined
  );
}

export function normalizeSessionRecovery(
  sessionID: string,
  messages: SessionMessageWithParts[],
  scope = "default"
) {
  // A board may reuse the same session for planning, implementation and retries.
  let parentID: string | undefined;
  let promptAgent: string | undefined;
  const turn: SessionMessageWithParts[] = [];
  for (const message of messages) {
    const { info } = message;
    if (info.sessionID && info.sessionID !== sessionID) {
      continue;
    }
    if (info.role === "user") {
      parentID = info.id;
      promptAgent = info.agent;
      turn.length = 0;
    } else if (!parentID || info.parentID === parentID) {
      turn.push(message);
    }
  }
  return {
    sessionID,
    promptAgent,
    completed: hasCompletedAnswer(turn.at(-1)),
    events: normalizeSessionHistory(sessionID, turn, scope),
  };
}
