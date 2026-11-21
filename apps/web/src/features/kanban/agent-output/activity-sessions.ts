import { type ActivityTurn, groupActivityTurns } from "./activity-turns";
import type { AgentStep } from "./types";

export interface ActivitySession {
  children: ActivityChildSession[];
  turns: ActivityTurn[];
}

export interface ActivityChildSession extends ActivitySession {
  id: string;
  title: string;
  toolStepId?: string;
}

function appendToGroup<T>(groups: Map<string, T[]>, id: string, entry: T) {
  const group = groups.get(id);
  if (group) {
    group.push(entry);
  } else {
    groups.set(id, [entry]);
  }
}

const ROOT_SESSION = "";

export function groupActivitySessions(steps: AgentStep[]): ActivitySession {
  const stepsBySession = new Map<string, AgentStep[]>();
  const markers = new Map<string, AgentStep>();
  for (const step of steps) {
    if (step.subagent) {
      markers.set(step.subagent.sessionId, step);
    } else {
      appendToGroup(
        stepsBySession,
        step.subagentSessionId ?? ROOT_SESSION,
        step
      );
    }
  }

  const childrenByParent = new Map<string, AgentStep[]>();
  for (const step of markers.values()) {
    const parent = step.subagent?.parentSessionId;
    const parentKey = parent && markers.has(parent) ? parent : ROOT_SESSION;
    appendToGroup(childrenByParent, parentKey, step);
  }

  const visited = new Set<string>();
  function session(id: string): ActivitySession {
    const ownSteps = stepsBySession.get(id) ?? [];
    const children: ActivityChildSession[] = [];
    visited.add(id);
    for (const marker of childrenByParent.get(id) ?? []) {
      const childId = marker.subagent?.sessionId;
      if (!childId || visited.has(childId)) {
        continue;
      }
      const tool = ownSteps.find(
        (step) => step.tool?.childSessionId === childId
      );
      children.push({
        ...session(childId),
        id: childId,
        title: marker.summary,
        toolStepId: tool?.id,
      });
    }
    return { children, turns: groupActivityTurns(ownSteps) };
  }

  return session(ROOT_SESSION);
}
