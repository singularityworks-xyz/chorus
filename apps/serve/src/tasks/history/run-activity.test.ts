import { expect, test } from "bun:test";
import type { AgentStep } from "@chorus/contracts";
import { BoardTaskService } from "../board-task-service";
import { makeMockBridge, makeWorkspaceStore, seedBoard } from "../test-support";

const command = "  git status --short\ngit diff --stat\n";
const sessionID = "sess-123";
const startedAt = 10;

function legacyToolStep(messageID: string, partID: string): AgentStep {
  return {
    id: `part-msg-${messageID}-${partID}`,
    kind: "tool_call",
    status: "done",
    summary: "Inspect worktree",
    tool: { name: "bash", state: "completed", input: "{}" },
  };
}

async function seedCompletedTasks() {
  const store = makeWorkspaceStore();
  await store.load();
  const boardId = await seedBoard(store, { sessionId: "currently-attached" });
  for (const suffix of ["1", "2"]) {
    const taskId = `task-${suffix}`;
    await store.applyBoardEvents(boardId, [
      {
        boardId,
        column: "done",
        task: {
          id: taskId,
          label: "Activity",
          labelVariant: "success-light",
          outcome: "succeeded",
          runId: sessionID,
          run: {
            elapsed: "0m 42s",
            model: "test",
            sessionId: sessionID,
            startedAt,
            steps: [legacyToolStep(`msg_${suffix}`, `prt_${suffix}`)],
            taskTitle: "Activity",
          },
          title: "Activity",
        },
        taskId,
        ts: startedAt,
        type: "card.created",
      },
    ]);
  }
  return { boardId, store };
}

test("recovers exact input only for the selected saved part and can repeat safely", async () => {
  const { boardId, store } = await seedCompletedTasks();
  const bridge = makeMockBridge();
  bridge.sessionMessageActivity.mockResolvedValue(
    ["1", "2"].map((suffix) => ({
      activity: "writing",
      messageID: `msg_${suffix}`,
      partID: `prt_${suffix}`,
      sessionID,
      timestamp: startedAt,
      tool: { command, name: "bash", state: "completed", output: "path" },
      type: "message.part.updated",
    }))
  );
  const service = new BoardTaskService(bridge, store);

  expect(await service.recoverRunActivity(boardId, "task-1")).toEqual({
    recovered: 1,
  });
  expect(bridge.sessionMessageActivity).toHaveBeenCalledTimes(1);
  expect(bridge.sessionMessageActivity).toHaveBeenCalledWith(
    sessionID,
    "msg_1",
    "/tmp/repo"
  );
  const done = store.getBoard(boardId)?.columns.done;
  expect(done?.find((task) => task.id === "task-1")).toMatchObject({
    outcome: "succeeded",
    runId: sessionID,
    run: {
      elapsed: "0m 42s",
      steps: [{ turnId: "msg_1", tool: { command, output: "path" } }],
    },
  });
  expect(done?.find((task) => task.id === "task-2")?.run?.steps[0]).toEqual(
    legacyToolStep("msg_2", "prt_2")
  );
  const head = store.headSeq();
  expect(await service.recoverRunActivity(boardId, "task-1")).toEqual({
    recovered: 0,
  });
  expect(store.headSeq()).toBe(head);
});

test("rejects recovery when the stored session belongs to a different checkout", async () => {
  const { boardId, store } = await seedCompletedTasks();
  const bridge = makeMockBridge();
  bridge.getSession.mockResolvedValue({
    id: sessionID,
    directory: "/tmp/another-repo",
  });
  const service = new BoardTaskService(bridge, store);

  await expect(service.recoverRunActivity(boardId, "task-1")).rejects.toThrow(
    "Run history is unavailable in this checkout."
  );
  expect(bridge.sessionMessageActivity).not.toHaveBeenCalled();
});

test("retries historical activity after a temporary provider failure", async () => {
  const { boardId, store } = await seedCompletedTasks();
  const bridge = makeMockBridge();
  bridge.sessionMessageActivity
    .mockRejectedValueOnce(new Error("temporarily unavailable"))
    .mockResolvedValueOnce([
      {
        activity: "writing",
        messageID: "msg_1",
        partID: "prt_1",
        sessionID,
        timestamp: startedAt,
        tool: { command, name: "bash", state: "completed" },
        type: "message.part.updated",
      },
    ]);
  const service = new BoardTaskService(bridge, store);

  await expect(service.recoverRunActivity(boardId, "task-1")).rejects.toThrow(
    "Some run activity could not be recovered."
  );
  expect(await service.recoverRunActivity(boardId, "task-1")).toEqual({
    recovered: 1,
  });
});
