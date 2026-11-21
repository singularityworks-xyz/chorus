import type { Part } from "@opencode-ai/sdk/v2";
import { extractFileDiff } from "./file-diff";
import type { NormalizedAgentEvent } from "./types";

export function normalizeAssistantPart(
  base: NormalizedAgentEvent,
  part: Part
): NormalizedAgentEvent {
  switch (part.type) {
    case "text":
    case "reasoning":
      return {
        ...base,
        activity: part.type === "text" ? "writing" : "thinking",
        partComplete: part.time?.end !== undefined,
        partID: part.id,
        partType: part.type,
        text: part.text,
      };
    case "tool": {
      const { state } = part;
      const status = state.status;
      const running = status === "running" || status === "pending";
      const partialOutput =
        status === "running" ? state.metadata?.output : undefined;
      const output = status === "completed" ? state.output : partialOutput;
      return {
        ...base,
        activity: running ? "thinking" : "writing",
        fileDiff: extractFileDiff(part.tool, state),
        partID: part.id,
        partType: "tool",
        tool: {
          error: status === "error" ? state.error : undefined,
          input:
            status === "pending" && state.raw
              ? state.raw
              : JSON.stringify(state.input, null, 2),
          name: part.tool,
          output: typeof output === "string" ? output : undefined,
          state: status,
          title: "title" in state ? state.title : undefined,
        },
      };
    }
    default:
      return base;
  }
}
