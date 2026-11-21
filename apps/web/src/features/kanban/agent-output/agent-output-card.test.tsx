import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityLog } from "./activity-log";
import { AgentOutputCard } from "./agent-output-card";
import {
  FileContentUnavailable,
  FileEditContents,
  getFilePreviewContent,
} from "./file-edits";
import type { AgentStep } from "./types";

describe("file edit output", () => {
  const step: AgentStep = {
    filePath: "src/example.ts",
    id: "edit-1",
    kind: "file_edit",
    status: "done",
    summary: "Updated example",
  };

  test("shows a truthful state while content is missing", () => {
    const markup = renderToStaticMarkup(
      <FileEditContents
        canShowDiff={false}
        filePath="src/example.ts"
        showDiff={false}
        step={{ ...step, status: "running" }}
      />
    );

    expect(markup).toContain('role="status"');
    expect(markup).toContain("Waiting for the agent to send file contents.");
    expect(markup).not.toContain("Content will appear here");
    expect(markup).not.toContain("// File: src/example.ts");
  });

  test("announces omitted completed content and failed edits distinctly", () => {
    const completed = renderToStaticMarkup(
      <FileContentUnavailable status="done" />
    );
    const failed = renderToStaticMarkup(
      <FileContentUnavailable status="error" />
    );

    expect(completed).toContain(
      "completed this edit without sending file contents"
    );
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("this edit failed");
  });

  test("does not mark a failed file edit as completed", () => {
    const markup = renderToStaticMarkup(
      <ActivityLog
        id="log"
        isActive={false}
        steps={[{ ...step, status: "error" }]}
      />
    );

    expect(markup).toContain(">Edit failed</span>");
    expect(markup).not.toContain(">Edit</span>");
  });

  test("prefers modified content and preserves valid empty file contents", () => {
    expect(
      getFilePreviewContent({
        ...step,
        content: "older content",
        modifiedContent: "agent-provided content",
      })
    ).toBe("agent-provided content");
    expect(getFilePreviewContent({ ...step, modifiedContent: "" })).toBe("");
    expect(getFilePreviewContent(step)).toBeUndefined();
  });
});

describe("AgentOutputCard before the first provider event", () => {
  test("shows Stop and an honest waiting state for an active task without a run", () => {
    const markup = renderToStaticMarkup(
      <AgentOutputCard boardId="board-1" isActive taskId="task-1" />
    );

    expect(markup).toContain('title="Interrupt agent"');
    expect(markup).toContain(">Stop</button>");
    expect(markup).toContain("Waiting for the first update");
    expect(markup).not.toContain("NaN%");
  });

  test("does not show Stop after the task leaves the active lane", () => {
    const markup = renderToStaticMarkup(
      <AgentOutputCard boardId="board-1" isActive={false} taskId="task-1" />
    );

    expect(markup).not.toContain('title="Interrupt agent"');
  });

  const steps: AgentStep[] = [
    {
      content: "A reason from the provider.",
      id: "reasoning-1",
      kind: "thinking",
      status: "done",
      summary: "Reasoned",
    },
    {
      id: "tool-1",
      kind: "tool_call",
      status: "error",
      summary: "Failed to read",
      tool: {
        error: "No such file",
        input: "src/example.ts",
        name: "read",
        state: "error",
      },
    },
    {
      content: "The **response** text",
      id: "response-1",
      kind: "response",
      status: "done",
      summary: "Finished",
    },
    {
      content: "permission-123",
      id: "permission.asked-1",
      kind: "response",
      status: "running",
      summary: "Awaiting approval",
    },
  ];

  test("keeps reasoning and tool details behind the disclosure by default", () => {
    const markup = renderToStaticMarkup(
      <AgentOutputCard
        boardId="board-1"
        isActive={false}
        run={{
          elapsed: "1s",
          model: "default",
          steps,
          taskTitle: "Collapsed activity",
        }}
        taskId="task-1"
      />
    );

    expect(markup).toContain('aria-label="Show run activity"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain("4 events");
    expect(markup).not.toContain("A reason from the provider.");
    expect(markup).not.toContain("No such file");
  });

  test("lays out tool details, reasoning, and formatted responses in order", () => {
    const markup = renderToStaticMarkup(
      <ActivityLog id="log" isActive={false} steps={steps} />
    );

    expect(markup).toContain('aria-label="Run activity log"');
    expect(markup).toContain("Reasoning transcript");
    expect(markup).toContain("A reason from the provider.");
    expect(markup).toContain("No such file");
    expect(markup).toContain("src/example.ts");
    expect(markup).toContain("The <strong>response</strong> text");
    expect(markup).toContain("Awaiting approval");
    expect(markup).not.toContain("permission-123");
    expect(markup.indexOf("No such file")).toBeLessThan(
      markup.indexOf("The <strong>response</strong> text")
    );
    expect(markup).toContain('aria-label="Copy response"');
  });

  test("shows the exact command separately from other tool input and output", () => {
    const command = "git status --short\ngit diff --stat";
    const markup = renderToStaticMarkup(
      <ActivityLog
        id="log"
        isActive
        steps={[
          {
            id: "bash-1",
            kind: "tool_call",
            status: "running",
            summary: "Check the workspace",
            tool: {
              input: JSON.stringify({ command, workdir: "/tmp/project" }),
              name: "bash",
              output: " M app.ts",
              state: "running",
            },
          },
        ]}
      />
    );

    expect(markup).toContain(">Command</dt>");
    expect(markup).toContain(`<code>${command}</code>`);
    expect(markup).toContain(">Input</dt>");
    expect(markup).toContain("/tmp/project");
    expect(markup).not.toContain("&quot;command&quot;");
    expect(markup).toContain(" M app.ts");
  });
});
