import { expect, test } from "bun:test";
import { findTaskInColumns } from "@chorus/contracts";
import {
  agentEvent,
  createStoreAt,
  createTempDir,
  mutation,
  seedActiveBoard,
} from "./test-support";

const child = "child-session";
const parent = "sess-1";

test("keeps verified child activity and lifecycle separate from the owning task", async () => {
  const directory = createTempDir("chorus-subagent-");
  const store = createStoreAt(directory);
  await store.load();
  const boardId = await seedActiveBoard(store);
  const startedAt = Date.now();
  await store.applyBoardEvents(boardId, [
    {
      boardId,
      reviewMode: "manual",
      ts: startedAt,
      type: "board.review_mode_set",
    },
  ]);
  await store.applyAgentEvent(
    agentEvent({
      activity: "thinking",
      partID: "root-reasoning",
      text: "Root reasoning",
      timestamp: startedAt,
    })
  );
  expect(
    await store.applyAgentEvent(
      agentEvent({
        sessionID: "old-child",
        subagent: {
          createdAt: startedAt - 1,
          parentSessionId: parent,
          title: "Previous task",
        },
        type: "session.created",
      })
    )
  ).toBeNull();
  await store.applyAgentEvent(
    agentEvent({
      sessionID: child,
      subagent: {
        createdAt: startedAt + 1,
        parentSessionId: parent,
        title: "Inspect tests",
      },
      type: "session.created",
    })
  );
  await store.applyAgentEvent(
    agentEvent({
      delta: "Only child output",
      messageID: "child-turn",
      partID: "child-part",
      sessionID: child,
    })
  );
  const childIdle = await store.applyAgentEvent(
    agentEvent({
      activity: "idle",
      sessionID: child,
      type: "session.idle",
    })
  );

  expect(childIdle).toBeNull();
  expect(store.getBoard(boardId)).toMatchObject({
    session: { currentTaskId: "task-1", state: "active" },
    columns: {
      in_progress: [
        {
          run: {
            steps: [
              { content: "Root reasoning", status: "running" },
              {
                kind: "subagent",
                subagent: { parentSessionId: parent, sessionId: child },
              },
              {
                content: "Only child output",
                subagentSessionId: child,
                turnId: "child-turn",
              },
            ],
          },
        },
      ],
    },
  });

  await store.applyAgentEvent(
    agentEvent({
      activity: "writing",
      messageID: "root-turn",
      partID: "root-result",
      text: "Root result",
    })
  );
  await store.applyAgentEvent(
    agentEvent({ activity: "idle", type: "session.idle" })
  );
  const restarted = createStoreAt(directory);
  await restarted.load();
  const board = restarted.getBoard(boardId);
  expect(board?.columns.approve[0]?.plan).toBe("Root result");
  expect(
    board?.columns.approve[0]?.run?.steps.some(
      (step) => step.subagentSessionId === child
    )
  ).toBe(true);

  await restarted.applyBoardEvents(boardId, [
    {
      boardId,
      plan: "Root result",
      reviewApproved: true,
      taskId: "task-1",
      ts: Date.now(),
      type: "board.task_plan_updated",
    },
    {
      boardId,
      session: { currentTaskId: "task-1", sessionId: parent, state: "active" },
      ts: Date.now(),
      type: "board.session_patched",
    },
  ]);
  const implementationChild = await restarted.applyAgentEvent(
    agentEvent({
      sessionID: "implementation-child",
      subagent: {
        createdAt: Date.now(),
        parentSessionId: parent,
        title: "Check implementation",
      },
      type: "session.created",
    })
  );
  expect(implementationChild?.events).toHaveLength(1);

  await restarted.applyBoardEvents(boardId, [
    {
      boardId,
      column: "in_progress",
      task: {
        id: "task-2",
        label: "Next task",
        labelVariant: "primary-light",
        title: "Next task",
      },
      taskId: "task-2",
      ts: Date.now(),
      type: "card.created",
    },
  ]);
  await restarted.applyMutation(
    mutation("board.session.patch", {
      boardId,
      session: { currentTaskId: "task-2", sessionId: parent, state: "active" },
    })
  );
  const head = restarted.headSeq();
  expect(
    await restarted.applyAgentEvent(
      agentEvent({
        delta: "Unscoped reuse",
        messageID: "later-turn",
        partID: "later-part",
        sessionID: child,
      })
    )
  ).toBeNull();
  expect(restarted.headSeq()).toBe(head);
  const updated = restarted.getBoard(boardId);
  expect(
    updated && findTaskInColumns(updated.columns, "task-2")?.run
  ).toBeUndefined();
});
