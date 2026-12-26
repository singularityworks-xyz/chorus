import {
  type AgentRunContext,
  type AgentStep,
  getLegacyActivityMessageId,
  mergeAgentStep,
  type WorkspaceBoard,
  type WorkspaceEvent,
} from "@chorus/contracts";
import type { NormalizedAgentEvent } from "@chorus/oc-adapter";
import { toWorkspaceEvents } from "../../workspace/projector";
import { BoardTaskCommandError } from "../errors";
import {
  assertBoardOpen,
  assertCheckoutAuthorized,
  type BoardTaskRuntime,
  requireBoardTask,
  sameDirectory,
} from "../runtime";
import { boardDirectory } from "../session-directory";

const MESSAGE_FETCH_BATCH_SIZE = 8;

type RecoveryPlan = Map<string, AgentStep>;
type RecoveryScope = Parameters<typeof toWorkspaceEvents>[1];

function recoveryTargets(run: AgentRunContext): RecoveryPlan {
  return new Map(
    run.steps.filter(getLegacyActivityMessageId).map((step) => [step.id, step])
  );
}

function stillHasRun(
  board: WorkspaceBoard,
  taskId: string,
  run: AgentRunContext
): boolean {
  const review = (board.columns.approve ?? []).filter(
    (task) => task.outcome === "awaiting_review"
  );
  return [...review, ...(board.columns.done ?? [])].some(
    (task) => task.id === taskId && task.run === run
  );
}

function matchingRecoveryEvents(
  scope: RecoveryScope,
  targets: RecoveryPlan,
  source: NormalizedAgentEvent[],
  timestamp: number
): WorkspaceEvent[] {
  const updates: WorkspaceEvent[] = [];
  for (const activity of source) {
    for (const event of toWorkspaceEvents(activity, scope)) {
      if (event.type !== "step.upserted") {
        continue;
      }
      const previous = targets.get(event.step.id);
      if (
        !previous ||
        event.step.kind !== previous.kind ||
        !event.step.turnId
      ) {
        continue;
      }
      const restored = mergeAgentStep(event.step, {
        ...previous,
        tool: previous.tool ?? event.step.tool,
      });
      updates.push({
        ...event,
        recovered: true,
        step: restored,
        ts: timestamp,
      });
    }
  }
  return updates;
}

async function readTaskParts({
  runtime,
  directory,
  targets,
  sessionId,
}: {
  runtime: BoardTaskRuntime;
  directory: string;
  targets: RecoveryPlan;
  sessionId: string;
}) {
  const messageIds = new Set<string>();
  for (const step of targets.values()) {
    const messageId = getLegacyActivityMessageId(step);
    if (messageId) {
      messageIds.add(messageId);
    }
  }
  const ids = [...messageIds];
  const parts: NormalizedAgentEvent[] = [];
  let incomplete = false;
  for (let index = 0; index < ids.length; index += MESSAGE_FETCH_BATCH_SIZE) {
    const batch = await Promise.allSettled(
      ids
        .slice(index, index + MESSAGE_FETCH_BATCH_SIZE)
        .map((messageId) =>
          runtime.bridge.sessionMessageActivity(sessionId, messageId, directory)
        )
    );
    for (const result of batch) {
      if (result.status === "fulfilled") {
        parts.push(...result.value);
      } else {
        incomplete = true;
      }
    }
  }
  return { incomplete, parts };
}

export async function recoverRunActivity(
  runtime: BoardTaskRuntime,
  boardId: string,
  taskId: string
) {
  assertBoardOpen(runtime, boardId);
  const { board, task } = requireBoardTask(runtime, boardId, taskId);
  const run = task.run;
  const sessionId = run?.sessionId ?? task.runId;
  if (!(run && sessionId && stillHasRun(board, taskId, run))) {
    return { recovered: 0 };
  }

  const targets = recoveryTargets(run);
  if (!targets.size) {
    return { recovered: 0 };
  }

  const directory = boardDirectory(board);
  await assertCheckoutAuthorized(runtime, directory);
  const session = await runtime.bridge.getSession({
    engineDirectory: directory,
    sessionID: sessionId,
  });
  if (
    session.id !== sessionId ||
    !sameDirectory(session.directory, directory)
  ) {
    throw new BoardTaskCommandError(
      "session_history_unavailable",
      "Run history is unavailable in this checkout."
    );
  }

  const { incomplete, parts } = await readTaskParts({
    directory,
    runtime,
    sessionId,
    targets,
  });
  const events = matchingRecoveryEvents(
    { boardId, taskId },
    targets,
    parts,
    Date.now()
  );
  const commit = await runtime.workspaceStore.applyBoardEventsIf(
    boardId,
    events,
    (current) => stillHasRun(current, taskId, run)
  );
  if (incomplete) {
    throw new BoardTaskCommandError(
      "session_history_unavailable",
      "Some run activity could not be recovered. Try again."
    );
  }
  return { recovered: commit?.events.length ?? 0 };
}
