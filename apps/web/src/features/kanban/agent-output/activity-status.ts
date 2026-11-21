import { isAgentResponseStep } from "@chorus/contracts";
import type { AgentStep } from "./types";

export const thinkingLabels = [
  "Thinking…",
  "Triangulating…",
  "Connecting the dots…",
  "Working through it…",
];

const toolLabels = new Map([
  ["bash", "Running a command"],
  ["edit", "Editing a file"],
  ["glob", "Finding files"],
  ["grep", "Searching the code"],
  ["read", "Reading a file"],
  ["task", "Running a subagent"],
  ["webfetch", "Fetching a page"],
  ["websearch", "Searching the web"],
  ["write", "Writing a file"],
]);

export function getActivityStatus(
  steps: AgentStep[],
  thinkingLabel: string,
  isStopping: boolean
): string {
  if (isStopping) {
    return "Stopping…";
  }

  const latest = steps.at(-1);
  const activeTool = steps.findLast(
    (step) => step.tool?.state === "running" || step.tool?.state === "pending"
  );
  if (activeTool?.tool) {
    const name = activeTool.tool.name;
    return toolLabels.get(name) ?? `Running ${name}…`;
  }
  if (!latest) {
    return "Waiting for the first update…";
  }
  if (latest.status === "running" && isAgentResponseStep(latest)) {
    return "Writing a response…";
  }
  return thinkingLabel;
}
