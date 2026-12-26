import { expect, test } from "bun:test";
import { BoardTaskService } from "../board-task-service";
import {
  createManualReviewTask,
  createRunningTask,
  makeMockBridge,
  makeWorkspaceStore,
  seedBoard,
} from "../test-support";

async function setup(createTask = createRunningTask) {
  const bridge = makeMockBridge();
  const store = makeWorkspaceStore("chorus-redirect-");
  await store.load();
  const boardId = await seedBoard(store, { state: "uninitialized" });
  const service = new BoardTaskService(bridge, store);
  const task = await createTask(service, store, boardId);
  bridge.promptSessionAsync.mockClear();
  return { bridge, store, service, ...task };
}

test("redirect stays on the running task, checkout and original model", async () => {
  const { bridge, boardId, taskId, sessionId, store, service } = await setup();
  const before = store.getSnapshot();
  const model =
    store.getBoard(boardId)?.columns.in_progress[0]?.promptInput?.model;
  expect(model).toBeDefined();
  await expect(
    service.redirectTask(boardId, taskId, { text: "Focus on tests" })
  ).resolves.toMatchObject({ boardId, taskId, sessionId, status: "accepted" });
  expect(bridge.promptSessionAsync).toHaveBeenCalledTimes(1);
  expect(bridge.promptSessionAsync).toHaveBeenCalledWith(
    expect.objectContaining({
      directory: "/tmp/repo",
      model,
      sessionID: sessionId,
      text: "Redirect instruction: Focus on tests",
    })
  );
  expect(store.getSnapshot()).toEqual(before);
});

test("a stale redirect cannot reach a finished task or another session", async () => {
  const { bridge, boardId, taskId, service, store } = await setup();
  await store.applyBoardEvents(boardId, [
    { boardId, ts: Date.now(), type: "session.idle" },
  ]);
  await expect(
    service.redirectTask(boardId, taskId, { text: "Change it" })
  ).rejects.toMatchObject({ code: "task_not_running" });
  expect(bridge.promptSessionAsync).not.toHaveBeenCalled();
});

test("a redirect cannot bypass manual review", async () => {
  const { bridge, boardId, taskId, service } = await setup(
    createManualReviewTask
  );
  await expect(
    service.redirectTask(boardId, taskId, { text: "Change it" })
  ).rejects.toMatchObject({ code: "task_not_running" });
  expect(bridge.promptSessionAsync).not.toHaveBeenCalled();
});

test("a task that finishes during subscription receives no redirect", async () => {
  const { bridge, boardId, taskId, service, store } = await setup();
  bridge.subscribeDirectory.mockImplementationOnce(async () => {
    await store.applyBoardEvents(boardId, [
      { boardId, ts: Date.now(), type: "session.idle" },
    ]);
    return undefined;
  });
  await expect(
    service.redirectTask(boardId, taskId, { text: "Change it" })
  ).rejects.toMatchObject({ code: "task_not_running" });
  expect(bridge.promptSessionAsync).not.toHaveBeenCalled();
});
