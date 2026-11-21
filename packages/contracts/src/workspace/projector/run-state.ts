import type { WorkspaceBoard } from "../base/boards";
import type { AgentRunContext, AgentStep, Task } from "../base/tasks";
import { isPrimaryAgentResponseStep } from "../base/tasks";
import type { WorkspaceEvent } from "../events";
import { withTaskUpdated } from "./task-state";

const SUMMARY_MAX = 72;
const DEFAULT_RUN_MODEL = "OpenCode";
const EMPTY_TOOL_INPUT = /^\{\s*\}$/;

type StepDelta = Extract<WorkspaceEvent, { type: "step.delta_appended" }>;

export function mergeAgentStep(prior: AgentStep, next: AgentStep): AgentStep {
  const tool = next.tool;
  const priorTool = prior.tool;
  const hasToolInput =
    tool?.input?.trim() && !EMPTY_TOOL_INPUT.test(tool.input.trim());
  const keepReasoning =
    next.kind === "thinking" &&
    prior.kind === "thinking" &&
    !next.content?.trim();

  return {
    ...next,
    ...(keepReasoning && prior.content
      ? { content: prior.content, summary: prior.summary }
      : {}),
    tool:
      tool && priorTool
        ? {
            ...tool,
            childSessionId: tool.childSessionId ?? priorTool.childSessionId,
            command: tool.command ?? priorTool.command,
            cwd: tool.cwd ?? priorTool.cwd,
            durationMs: tool.durationMs ?? priorTool.durationMs,
            exitCode: tool.exitCode ?? priorTool.exitCode,
            input: hasToolInput ? tool.input : (priorTool.input ?? tool.input),
            output: tool.output || (priorTool.output ?? tool.output),
            title: tool.title ?? priorTool.title,
          }
        : tool,
    subagentSessionId: next.subagentSessionId ?? prior.subagentSessionId,
    turnId: next.turnId ?? prior.turnId,
  };
}

export function formatElapsed(startedAt: number, now: number): string {
  const elapsedMs = Math.max(now - startedAt, 0);
  const totalSeconds = Math.floor(elapsedMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds.toString().padStart(2, "0")}s`;
}

export function ensureRun(
  task: Task,
  init: {
    model: string;
    sessionId?: string;
    startedAt: number;
    taskTitle: string;
  }
): AgentRunContext {
  return (
    task.run ?? {
      elapsed: "0m 00s",
      model: init.model,
      sessionId: init.sessionId,
      startedAt: init.startedAt,
      steps: [],
      taskTitle: init.taskTitle,
    }
  );
}

export function upsertStep(
  run: AgentRunContext,
  step: AgentStep,
  now?: number
): AgentRunContext {
  const elapsed =
    now === undefined ? run.elapsed : formatElapsed(run.startedAt ?? now, now);
  const existingIndex = run.steps.findIndex((entry) => entry.id === step.id);

  if (existingIndex !== -1) {
    const steps = run.steps.map((entry, index) =>
      index === existingIndex ? mergeAgentStep(entry, step) : entry
    );
    return { ...run, elapsed, steps };
  }

  const steps = run.steps
    .map((entry) =>
      entry.status === "running" &&
      !entry.tool &&
      entry.subagentSessionId === step.subagentSessionId
        ? { ...entry, status: "done" as const }
        : entry
    )
    .concat(step);

  return { ...run, elapsed, steps };
}

export function appendDelta(
  run: AgentRunContext,
  { delta, stepId, subagentSessionId, textKind, ts: now, turnId }: StepDelta
): AgentRunContext {
  const elapsed = subagentSessionId
    ? run.elapsed
    : formatElapsed(run.startedAt ?? now, now);
  const index = run.steps.findIndex((entry) => entry.id === stepId);
  if (index === -1) {
    return {
      ...run,
      elapsed,
      steps: [
        ...run.steps,
        {
          id: stepId,
          kind: textKind ?? "response",
          status: "running",
          subagentSessionId,
          summary:
            delta.trim().slice(0, SUMMARY_MAX) ||
            (textKind === "thinking" ? "Thinking" : "Streaming response"),
          content: delta,
          turnId,
        },
      ],
    };
  }

  const existing = run.steps[index];
  const content = `${existing.content ?? ""}${delta}`;

  const steps = run.steps.map((entry, position) =>
    position === index
      ? {
          ...entry,
          content,
          kind: textKind ?? existing.kind,
          subagentSessionId: existing.subagentSessionId ?? subagentSessionId,
          turnId: existing.turnId ?? turnId,
          summary:
            content.length > 0 ? content.slice(0, SUMMARY_MAX) : entry.summary,
        }
      : entry
  );

  return { ...run, elapsed, steps };
}

export function extractPlanFromSteps(steps: AgentStep[]): string | null {
  const plan = steps
    .filter(isPrimaryAgentResponseStep)
    .map((step) => step.content)
    .filter((part): part is string => Boolean(part?.trim()))
    .join("\n\n");

  return plan.length > 0 ? plan : null;
}

export function withExistingRun(
  board: WorkspaceBoard,
  taskId: string,
  update: (run: AgentRunContext) => AgentRunContext
): WorkspaceBoard {
  const columns = withTaskUpdated(board.columns, taskId, (task) => {
    if (!task.run) {
      return task;
    }
    const run = update(task.run);
    return run === task.run ? task : { ...task, run };
  });
  return columns === board.columns ? board : { ...board, columns };
}

export function withRun(
  board: WorkspaceBoard,
  taskId: string,
  update: (run: AgentRunContext) => AgentRunContext,
  now: number
): WorkspaceBoard {
  const columns = withTaskUpdated(board.columns, taskId, (task) => {
    const run =
      task.run ??
      ({
        elapsed: "0m 00s",
        model: DEFAULT_RUN_MODEL,
        sessionId: board.session.sessionId,
        startedAt: now,
        steps: [],
        taskTitle: task.title,
      } satisfies AgentRunContext);

    const nextRun = update(run);
    if (nextRun === run && task.run) {
      return task;
    }

    return {
      ...task,
      run: nextRun,
      runId: board.session.sessionId ?? task.runId,
    };
  });

  return columns === board.columns ? board : { ...board, columns };
}
