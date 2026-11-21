"use client";

import type { Task } from "@chorus/contracts";
import { AgentMarkdown } from "../agent-output/agent-markdown";

interface TaskCardReviewEditorProps {
  editedPlan: string;
  isManualReview: boolean;
  onExpandPlan(): void;
  onQuestionChange(index: number, value: string): void;
  questionAnswers: string[];
  task: Task;
}

export function TaskCardReviewEditor({
  editedPlan,
  isManualReview,
  onExpandPlan,
  onQuestionChange,
  questionAnswers,
  task,
}: TaskCardReviewEditorProps) {
  if (!isManualReview) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3 border-white/5 border-t pt-2.5">
      <section aria-label="Plan" className="min-w-0 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold text-amber-200 text-xs">Plan</h3>
          <button
            className="min-h-8 rounded-xs border border-white/10 bg-white/5 px-2 font-medium text-white/78 text-xs transition-colors hover:bg-white/10 focus-visible:outline-amber-200"
            onClick={onExpandPlan}
            type="button"
          >
            Edit plan
          </button>
        </div>
        {editedPlan.trim() ? (
          <AgentMarkdown className="text-white/78" content={editedPlan} />
        ) : (
          <p className="text-white/60 text-xs">No plan was recorded.</p>
        )}
      </section>
      {task.questions && task.questions.length > 0 && (
        <div className="flex flex-col gap-2">
          <span className="font-medium text-[0.7rem] text-amber-400 uppercase tracking-wider">
            Questions
          </span>
          {task.questions.map((question, index) => (
            <div className="flex flex-col gap-1" key={question}>
              <p className="text-[0.7rem] text-white/60 leading-relaxed">
                {question}
              </p>
              <input
                className="w-full rounded-xs border border-white/10 bg-white/5 px-2.5 py-1.5 font-mono text-[0.7rem] text-white/70 leading-relaxed placeholder:text-white/20 focus:border-amber-400/40 focus:outline-none"
                onChange={(event) =>
                  onQuestionChange(index, event.target.value)
                }
                placeholder="Your answer..."
                type="text"
                value={questionAnswers[index] ?? ""}
              />
            </div>
          ))}
        </div>
      )}
      {task.errorMessage && (
        <p
          className="rounded-xs border border-rose-500/15 bg-rose-500/[0.03] px-2.5 py-2 text-[0.68rem] text-rose-300/85 leading-relaxed"
          role="status"
        >
          {task.errorMessage}
        </p>
      )}
    </div>
  );
}
