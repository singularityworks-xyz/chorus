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
