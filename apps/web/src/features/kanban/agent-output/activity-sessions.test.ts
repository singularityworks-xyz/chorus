import { expect, test } from "bun:test";
import { groupActivitySessions } from "./activity-sessions";
import type { AgentStep } from "./types";

const marker: AgentStep = {
  id: "subagent:child",
  kind: "subagent",
  status: "done",
  subagent: { parentSessionId: "root", sessionId: "child" },
  subagentSessionId: "child",
  summary: "Inspect test coverage",
};
const nested: AgentStep = {
  content: "Child response",
  id: "child-response",
  kind: "response",
  status: "done",
  subagentSessionId: "child",
  summary: "Child response",
  turnId: "child-turn",
};

test("nests only a confirmed child under its matching task tool", () => {
  const tool: AgentStep = {
    id: "task-part",
    kind: "tool_call",
    status: "done",
    summary: "Inspect test coverage",
    tool: { childSessionId: "child", name: "task", state: "completed" },
    turnId: "root-turn",
  };
  const root = groupActivitySessions([tool, marker, nested]);
  expect(root.turns.map((turn) => turn.id)).toEqual(["turn:root-turn"]);
  expect(root.children).toEqual([
    expect.objectContaining({
      id: "child",
      toolStepId: "task-part",
      turns: [expect.objectContaining({ id: "turn:child-turn" })],
    }),
  ]);
  expect(groupActivitySessions([tool, nested]).children).toEqual([]);
});

test("keeps a confirmed child as a separate disclosure without tool metadata", () => {
  const root = groupActivitySessions([marker, nested]);
  expect(root.turns).toEqual([]);
  expect(root.children[0]).toMatchObject({
    id: "child",
    title: "Inspect test coverage",
  });
  expect(root.children[0].toolStepId).toBeUndefined();
});
