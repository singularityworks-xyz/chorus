import { describe, expect, test } from "bun:test";
import { groupActivityTurns } from "./activity-turns";
import type { AgentStep } from "./types";

function thinking(id: string, turnId?: string, content?: string): AgentStep {
  return {
    content,
    id,
    kind: "thinking",
    status: "done",
    summary: "Thinking",
    turnId,
  };
}

const tool: AgentStep = {
  id: "read",
  kind: "tool_call",
  status: "done",
  summary: "Read file",
};

describe("activity turns", () => {
  test("keeps older activities and separates assistant turns by their source identities", () => {
    const turns = groupActivityTurns([
      thinking("old", undefined, "A recorded thought"),
      thinking("reasoning", "one", "More reasoning"),
      { ...tool, turnId: "one" },
      { ...tool, id: "bash", turnId: "two" },
    ]);

    expect(
      turns.map((turn) => [turn.id, turn.groups.map((group) => group.kind)])
    ).toEqual([
      ["history:old", ["thinking"]],
      ["turn:one", ["thinking", "tool_call"]],
      ["turn:two", ["tool_call"]],
    ]);
  });

  test("shows a reasoning entry only when actual content arrives and keeps turn identity", () => {
    const steps = [
      thinking("reasoning", "one", "   "),
      { ...tool, turnId: "one" },
    ];
    const [before] = groupActivityTurns(steps);
    const [after] = groupActivityTurns([
      { ...steps[0], content: "Available reasoning" },
      steps[1],
    ]);

    expect(before.groups.map((entry) => entry.kind)).toEqual(["tool_call"]);
    expect(after.groups.map((entry) => entry.kind)).toEqual([
      "thinking",
      "tool_call",
    ]);
    expect(after.id).toBe(before.id);
  });
});
