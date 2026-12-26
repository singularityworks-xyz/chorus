import { isPrimaryAgentResponseStep, type Task } from "@chorus/contracts";
import { AgentMarkdown } from "../agent-output/agent-markdown";
import type { ChangedFile } from "../types";
import { TaskCardDiffSection } from "./diff-summary";

export function getTaskResultContent(task: Task): string | undefined {
  const start = task.run?.executionStartStepIndex;
  const steps = task.run?.steps.slice(start ?? 0) ?? [];
  const latestIndex = steps.findLastIndex(
    (step) => isPrimaryAgentResponseStep(step) && !!step.content?.trim()
  );

  if (latestIndex === -1) {
    return start === undefined ? task.summary?.trim() || undefined : undefined;
  }

  const parts: string[] = [];
  for (let index = latestIndex; index >= 0; index--) {
    const step = steps[index];
    if (!isPrimaryAgentResponseStep(step)) {
      break;
    }
    if (step.content?.trim()) {
      parts.unshift(step.content.trim());
    }
  }
  const output = parts.join("\n\n");
  if (
    start === undefined &&
    task.reviewApproved &&
    output === task.plan?.trim()
  ) {
    return task.summary?.trim() || undefined;
  }
  return output;
}

export function TaskRunResult({
  changedFiles,
  diffTotals,
  showError,
  task,
}: {
  changedFiles: ChangedFile[];
  diffTotals: { added: number; removed: number };
  showError: boolean;
  task: Task;
}) {
  const result = getTaskResultContent(task);
  return (
    <>
      {showError && task.errorMessage && (
        <p
          className="rounded-xs border border-rose-500/15 bg-rose-500/[0.03] px-2.5 py-2 text-[0.68rem] text-rose-200 leading-relaxed"
          role="status"
        >
          {task.errorMessage}
        </p>
      )}
      {result && (
        <section
          aria-label="Result"
          className="min-w-0 space-y-1.5 border-white/8 border-t pt-2.5"
        >
          <h3 className="font-semibold text-white/82 text-xs">Result</h3>
          <AgentMarkdown className="text-white/78" content={result} />
        </section>
      )}
      <TaskCardDiffSection
        changedFiles={changedFiles}
        diffTotals={diffTotals}
      />
    </>
  );
}
