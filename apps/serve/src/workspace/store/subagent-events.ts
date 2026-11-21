import {
  findTaskInColumns,
  type Task,
  type WorkspaceEvent,
  type WorkspaceSnapshot,
} from "@chorus/contracts";
import type { NormalizedAgentEvent } from "@chorus/oc-adapter";
import { toWorkspaceEvents } from "../projector";

interface AgentEventScope {
  boardId: string;
  subagentSessionId?: string;
  taskId: string;
}

interface SubagentOwner {
  boardId: string;
  currentTaskId?: string;
  task: Task;
}

function acceptsSubagentActivity(task: Task): boolean {
  return (
    !task.outcome ||
    (task.outcome === "awaiting_review" && task.reviewApproved === true)
  );
}

function subagentOwner(
  snapshot: WorkspaceSnapshot,
  sessionId: string
): SubagentOwner | undefined {
  for (const board of snapshot.boards) {
    for (const tasks of Object.values(board.columns)) {
      const task = tasks.find((entry) =>
        entry.run?.steps.some((step) => step.subagent?.sessionId === sessionId)
      );
      if (task) {
        return {
          boardId: board.boardId,
          currentTaskId: board.session.currentTaskId,
          task,
        };
      }
    }
  }
}

function currentSubagentOwner(
  snapshot: WorkspaceSnapshot,
  sessionId: string
): SubagentOwner | undefined {
  const owner = subagentOwner(snapshot, sessionId);
  if (
    owner &&
    owner.currentTaskId === owner.task.id &&
    acceptsSubagentActivity(owner.task)
  ) {
    return owner;
  }
}

function activeParentOwner(
  snapshot: WorkspaceSnapshot,
  parentId: string
): SubagentOwner | undefined {
  const board = snapshot.boards.find(
    (entry) => entry.session.sessionId === parentId
  );
  if (!board) {
    return currentSubagentOwner(snapshot, parentId);
  }
  const task = board.session.currentTaskId
    ? findTaskInColumns(board.columns, board.session.currentTaskId)
    : null;
  if (task && acceptsSubagentActivity(task)) {
    return { boardId: board.boardId, task };
  }
}

function resolveSubagentCreation(
  snapshot: WorkspaceSnapshot,
  event: NormalizedAgentEvent,
  sessionId: string
): AgentEventScope | undefined {
  const child = event.subagent;
  if (
    !child ||
    sessionId === child.parentSessionId ||
    subagentOwner(snapshot, sessionId)
  ) {
    return undefined;
  }
  const owner = activeParentOwner(snapshot, child.parentSessionId);
  const startedAt = owner?.task.run?.startedAt;
  if (!(owner && startedAt !== undefined && child.createdAt >= startedAt)) {
    return undefined;
  }
  return {
    boardId: owner.boardId,
    taskId: owner.task.id,
    subagentSessionId: sessionId,
  };
}

export function agentEventScope(
  snapshot: WorkspaceSnapshot,
  event: NormalizedAgentEvent,
  sessionId: string
): AgentEventScope | undefined {
  if (event.subagent) {
    return resolveSubagentCreation(snapshot, event, sessionId);
  }

  const board = snapshot.boards.find(
    (entry) => entry.session.sessionId === sessionId
  );
  if (board) {
    return {
      boardId: board.boardId,
      taskId: board.session.currentTaskId ?? "",
    };
  }

  const owner = currentSubagentOwner(snapshot, sessionId);
  if (owner) {
    return {
      boardId: owner.boardId,
      taskId: owner.task.id,
      subagentSessionId: sessionId,
    };
  }
}

export function scopedAgentEvents(
  event: NormalizedAgentEvent,
  scope: AgentEventScope
): WorkspaceEvent[] {
  const { boardId, subagentSessionId, taskId } = scope;
  if (!subagentSessionId) {
    return toWorkspaceEvents(event, scope);
  }

  if (event.subagent) {
    return [
      {
        boardId,
        taskId,
        ts: event.timestamp,
        type: "step.upserted",
        step: {
          id: `subagent:${subagentSessionId}`,
          kind: "subagent",
          status: "done",
          subagent: {
            parentSessionId: event.subagent.parentSessionId,
            sessionId: subagentSessionId,
          },
          subagentSessionId,
          summary: event.subagent.title.trim() || "Subagent",
        },
      },
    ];
  }

  return toWorkspaceEvents(event, scope).flatMap((entry): WorkspaceEvent[] => {
    switch (entry.type) {
      case "step.upserted":
        return [{ ...entry, step: { ...entry.step, subagentSessionId } }];
      case "step.delta_appended":
        return [{ ...entry, subagentSessionId }];
      default:
        return [];
    }
  });
}
