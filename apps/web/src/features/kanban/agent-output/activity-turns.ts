import { type GroupedStep, groupSteps } from "./group-steps";
import type { AgentStep, AgentStepStatus } from "./types";

export interface ActivityTurn {
  groups: GroupedStep[];
  id: string;
  status: AgentStepStatus;
}

export function groupActivityTurns(steps: AgentStep[]): ActivityTurn[] {
  const turns = new Map<string, AgentStep[]>();
  let currentTurn: string | undefined;

  for (const step of steps) {
    if (step.turnId) {
      currentTurn = `turn:${step.turnId}`;
    }
    currentTurn ??= `history:${step.id}`;
    const turn = turns.get(currentTurn);
    if (turn) {
      turn.push(step);
    } else {
      turns.set(currentTurn, [step]);
    }
  }

  const visibleTurns: ActivityTurn[] = [];
  for (const [id, turn] of turns) {
    const groups = groupSteps(turn).filter(
      (group) => group.kind !== "thinking" || group.content.trim()
    );
    if (groups.length > 0) {
      let status: AgentStepStatus = "done";
      if (turn.some((step) => step.status === "running")) {
        status = "running";
      } else if (turn.some((step) => step.status === "error")) {
        status = "error";
      }
      visibleTurns.push({ groups, id, status });
    }
  }
  return visibleTurns;
}
