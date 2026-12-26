import type { Part } from "@opencode-ai/sdk/v2";
import { extractFileDiff } from "./file-diff";
import type { NormalizedAgentEvent } from "./types";

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function normalizeToolPart(
  base: NormalizedAgentEvent,
  part: Extract<Part, { type: "tool" }>
): NormalizedAgentEvent {
  const { state } = part;
  const status = state.status;
  const running = status === "running" || status === "pending";
  const metadata = "metadata" in state ? state.metadata : undefined;
  const output = status === "completed" ? state.output : metadata?.output;
  const { command, workdir } = state.input;
  const exitCode = metadata?.exit ?? metadata?.exitCode;
  return {
    ...base,
    activity: running ? "thinking" : "writing",
    fileDiff: extractFileDiff(part.tool, state),
    partID: part.id,
    partType: "tool",
    tool: {
      childSessionId:
        part.tool === "task" && metadata?.parentSessionId === part.sessionID
          ? nonEmptyString(metadata.sessionId)
          : undefined,
      command: nonEmptyString(command),
      cwd: nonEmptyString(workdir),
      durationMs: running
        ? undefined
        : Math.max(0, state.time.end - state.time.start),
      error: status === "error" ? state.error : undefined,
      exitCode:
        typeof exitCode === "number" && Number.isInteger(exitCode)
          ? exitCode
          : undefined,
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
    case "tool":
      return normalizeToolPart(base, part);
    default:
      return base;
  }
}
