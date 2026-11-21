import { isPrimaryAgentResponseStep, type Task } from "@chorus/contracts";

export function getTaskReviewPlan(task: Task): string {
  const plan = task.plan ?? "";
  const steps = task.run?.steps ?? [];
  if (!(plan && steps.length)) {
    return plan;
  }

  const legacyPlan = steps
    .filter((step) => step.kind === "response" || step.kind === "thinking")
    .map((step) => step.content ?? step.summary)
    .filter(Boolean)
    .join("\n\n");

  return plan === legacyPlan
    ? steps
        .filter(isPrimaryAgentResponseStep)
        .map((step) => step.content)
        .filter((content) => content?.trim())
        .join("\n\n")
    : plan;
}
