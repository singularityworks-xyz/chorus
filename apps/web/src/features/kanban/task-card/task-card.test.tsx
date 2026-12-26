import { describe, expect, test } from "bun:test";
import type { AgentStep, Columns, Task } from "@chorus/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { Kanban } from "../components/kanban";
import { TaskCard } from "./task-card";

function renderTaskCard(task: Task, lane: "approve" | "done") {
  const columns: Columns = {
    approve: lane === "approve" ? [task] : [],
    done: lane === "done" ? [task] : [],
    in_progress: [],
    queue: [],
  };

  return renderToStaticMarkup(
    <Kanban
      getItemValue={(item) => item.id}
      id="board-test"
      onReorderTask={() => undefined}
      value={columns}
    >
      <TaskCard
        boardBusy={false}
        boardId="board-test"
        draggable={false}
        onApprove={() => undefined}
        onPlanChange={() => undefined}
        onQuestionsAnswered={() => undefined}
        onReject={() => undefined}
        onRetry={() => undefined}
        onRun={() => undefined}
        showApprovalControls={lane === "approve"}
        showDone={lane === "done"}
        task={task}
      />
    </Kanban>
  );
}

const task: Task = {
  id: "task-1",
  label: "Feature",
  labelVariant: "primary-light",
  title: "Update a feature",
};

const steps: AgentStep[] = [
  {
    id: "reasoning-1",
    kind: "thinking",
    status: "done",
    summary: "Checking the code",
    content: "Reasoning belongs in the log.",
  },
  {
    id: "response-1",
    kind: "response",
    status: "done",
    summary: "Updated board",
    content: "### Updated board\n\n- **Live updates** work.",
  },
  {
    approvalKind: "permission",
    id: "permission-1",
    kind: "response",
    status: "done",
    summary: "Awaiting approval",
  },
];

const run = {
  elapsed: "2s",
  model: "OpenCode",
  steps,
  taskTitle: task.title,
};

describe("TaskCard", () => {
  test("shows review file changes once", () => {
    const markup = renderTaskCard(
      {
        ...task,
        changedFiles: [{ added: 2, path: "src/feature.ts", removed: 1 }],
      },
      "approve"
    );
    expect(markup.match(/title="src\/feature\.ts"/g)).toHaveLength(1);
  });

  test("shows Markdown in Done with agent activity collapsed", () => {
    const markup = renderTaskCard(
      { ...task, outcome: "succeeded", run },
      "done"
    );

    expect(markup).toContain('aria-label="Result"');
    expect(markup).toContain("<h3>Updated board</h3>");
    expect(markup).toContain("<strong>Live updates</strong>");
    expect(markup).toContain('aria-label="Show run activity"');
    expect(markup).not.toContain("Reasoning belongs in the log.");
    expect(markup).not.toContain("Awaiting approval");
  });

  test("renders the editable plan once in manual Review", () => {
    const markup = renderTaskCard(
      {
        ...task,
        outcome: "awaiting_review",
        plan: "1. **Inspect** the board.",
        run,
      },
      "approve"
    );

    expect(markup).toContain('aria-label="Plan"');
    expect(markup).toContain("<ol>");
    expect(markup).toContain("<strong>Inspect</strong>");
    expect(markup).toContain(">Edit plan</button>");
    expect(markup).toContain('aria-label="Show run activity"');
    expect(markup).not.toContain('aria-label="Result"');
    expect(markup).not.toContain("Reasoning belongs in the log.");
  });

  test("cleans an old generated plan without altering an edited plan", () => {
    const legacyPlan = [
      "Reasoning belongs in the log.",
      "### Updated board\n\n- **Live updates** work.",
      "Awaiting approval",
    ].join("\n\n");
    const reviewTask: Task = { ...task, outcome: "awaiting_review", run };
    const legacy = renderTaskCard(
      { ...reviewTask, plan: legacyPlan },
      "approve"
    );
    const edited = renderTaskCard(
      { ...reviewTask, plan: "1. **Verify** my edits." },
      "approve"
    );

    expect(legacy).toContain("<strong>Live updates</strong>");
    expect(legacy).not.toContain("Reasoning belongs in the log.");
    expect(legacy).not.toContain("Awaiting approval");
    expect(edited).toContain("<strong>Verify</strong> my edits.");
    expect(edited).not.toContain("Live updates");
  });

  test("uses the execution boundary to separate a draft and a result", () => {
    const approved = {
      ...task,
      plan: "Edited and approved draft",
      reviewApproved: true,
      summary: "Older task summary",
    };
    const onlyPlan = renderTaskCard(
      {
        ...approved,
        outcome: "aborted",
        run: { ...run, executionStartStepIndex: steps.length },
      },
      "done"
    );
    const withResult = renderTaskCard(
      {
        ...approved,
        outcome: "succeeded",
        run: {
          ...run,
          executionStartStepIndex: steps.length,
          steps: [
            ...steps,
            {
              content: "Implemented the **approved changes**.",
              id: "execution-response",
              kind: "response",
              status: "done",
              summary: "Implemented the changes",
            },
          ],
        },
      },
      "done"
    );

    expect(onlyPlan).not.toContain('aria-label="Result"');
    expect(onlyPlan).not.toContain("Updated board");
    expect(withResult).toContain(
      "Implemented the <strong>approved changes</strong>."
    );
    expect(withResult).not.toContain("Updated board");
  });
});
