import type { AgentStep } from "./types";

const toolActions = new Map([
  ["apply_patch", "Edit files"],
  ["bash", "Run a command"],
  ["edit", "Edit a file"],
  ["glob", "Find files"],
  ["grep", "Search the codebase"],
  ["list", "List files"],
  ["read", "Read a file"],
  ["task", "Run a subagent"],
  ["webfetch", "Open a web page"],
  ["websearch", "Search the web"],
  ["write", "Write a file"],
]);

const commandActions = [
  [/^git\s+diff\b/, "Check the diff"],
  [/^git\s+status\b/, "Check the working tree"],
  [/^git\s+log\b/, "Inspect Git history"],
  [/^(?:rg|grep)\b/, "Search the codebase"],
] as const;

function readInput(input: string | undefined): object {
  try {
    const parsed: unknown = JSON.parse(input ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function inputText(input: object, key: string): string | undefined {
  const value = Object.getOwnPropertyDescriptor(input, key)?.value;
  return typeof value === "string" ? value : undefined;
}

export function describeTool(step: AgentStep) {
  const { tool } = step;
  const input = readInput(tool?.input);
  const name = tool?.name.toLowerCase();
  const command =
    tool?.command ??
    inputText(input, "command") ??
    (step.kind === "command" ? step.content : undefined);
  const target =
    inputText(input, "filePath") ??
    inputText(input, "path") ??
    inputText(input, "query") ??
    inputText(input, "pattern") ??
    inputText(input, "url");
  const title = tool?.title?.trim();
  const commandAction = commandActions.find(([pattern]) =>
    pattern.test(command?.trimStart() ?? "")
  )?.[1];
  const fallback = toolActions.get(name ?? "") ?? "Run a tool";
  const description = inputText(input, "description")?.trim();
  const summary = step.summary.trim();
  const usefulSummary =
    summary && summary !== name && !summary.startsWith(`${name} · `)
      ? summary
      : undefined;

  const purpose =
    description ||
    (title !== command?.trim() && title !== name ? title : undefined) ||
    commandAction ||
    (summary === command?.trim() ? undefined : usefulSummary);

  return {
    command,
    name,
    target,
    label: purpose || (target ? `${fallback}: ${target}` : fallback),
  };
}
