import type {
  BoardTaskCommandResponse,
  BoardTaskRedirectInput,
} from "@chorus/contracts";
import { BoardTaskCommandError } from "../errors";
import {
  assertBoardOpen,
  assertCheckoutAuthorized,
  type BoardTaskRuntime,
  requireBoardTask,
  withBoardOperation,
} from "../runtime";
import { boardDirectory } from "../session-directory";

function requireRunningTask(
  runtime: BoardTaskRuntime,
  boardId: string,
  taskId: string
) {
  assertBoardOpen(runtime, boardId);
  const { board, task } = requireBoardTask(runtime, boardId, taskId);
  const sessionId = board.session.sessionId;
  if (
    !sessionId ||
    board.session.state !== "active" ||
    board.session.currentTaskId !== taskId ||
    task.run?.sessionId !== sessionId ||
    !board.columns.in_progress?.some((entry) => entry.id === taskId) ||
    task.pendingApproval ||
    task.pendingApprovals?.length
  ) {
    throw new BoardTaskCommandError(
      "task_not_running",
      "This task is no longer running or needs your review. Check the board before sending an instruction."
    );
  }
  const model = task.promptInput?.model;
  if (!model) {
    throw new BoardTaskCommandError(
      "task_prompt_missing",
      "The original task model is unavailable."
    );
  }
  const agent =
    task.promptInput?.reviewMode === "manual"
      ? "plan"
      : task.promptInput?.agent;
  return {
    directory: boardDirectory(board),
    sessionId,
    model,
    agent: task.reviewApproved ? "build" : agent,
  };
}

export function redirectTask(
  runtime: BoardTaskRuntime,
  boardId: string,
  taskId: string,
  input: BoardTaskRedirectInput
): Promise<BoardTaskCommandResponse> {
  return withBoardOperation(runtime, boardId, async () => {
    const target = requireRunningTask(runtime, boardId, taskId);
    await assertCheckoutAuthorized(runtime, target.directory);
    await runtime.bridge.subscribeDirectory(target.directory);
    // Engine events can complete a task while its checkout is being validated.
    const current = requireRunningTask(runtime, boardId, taskId);
    if (
      current.sessionId !== target.sessionId ||
      current.directory !== target.directory
    ) {
      throw new BoardTaskCommandError(
        "task_session_missing",
        "The task changed sessions. Refresh the board."
      );
    }
    try {
      await runtime.bridge.promptSessionAsync({
        agent: current.agent,
        directory: current.directory,
        model: current.model,
        sessionID: current.sessionId,
        text: `Redirect instruction: ${input.text}`,
      });
    } catch {
      throw new BoardTaskCommandError(
        "prompt_dispatch_failed",
        "Could not confirm delivery. Check task activity before sending again."
      );
    }
    return {
      boardId,
      taskId,
      sessionId: current.sessionId,
      status: "accepted",
      timestamp: Date.now(),
    };
  });
}
