import { expect, test } from "bun:test";
import { createLogger } from "@chorus/logger";
import {
  OpenCodeAdapter,
  type SessionMessageWithParts,
  type SessionStatus,
} from "@chorus/oc-adapter";
import { subscribeToAgentEvents } from "../../../server/bootstrap/agent-events";
import { SessionWatchdog } from "../../../tasks/session-watchdog";
import {
  createStore,
  seedActiveBoard,
} from "../../../workspace/store/test-support";
import { OpenCodeBridge } from "../bridge";

const sessionID = "sess-1";
const directory = "/tmp/repo";

function user(id: string, agent = "build"): SessionMessageWithParts {
  return {
    info: {
      id,
      sessionID,
      role: "user",
      time: { created: 10 },
      agent,
      model: { providerID: "fixture", modelID: "fixture" },
    },
    parts: [],
  };
}

function assistant(
  parentID: string,
  finished: boolean
): SessionMessageWithParts {
  const id = `assistant-${parentID}`;
  return {
    info: {
      id,
      sessionID,
      parentID,
      role: "assistant",
      time: { created: 20, completed: finished ? 30 : undefined },
      finish: finished ? "stop" : undefined,
      agent: "build",
      mode: "build",
      providerID: "fixture",
      modelID: "fixture",
      path: { cwd: directory, root: directory },
      cost: 0,
      tokens: {
        input: 0,
        output: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
    },
    parts: [
      finished
        ? {
            id: "answer",
            sessionID,
            messageID: id,
            type: "text",
            text: "Answer",
          }
        : {
            id: "thought",
            sessionID,
            messageID: id,
            type: "reasoning",
            text: "Working",
            time: { start: 21 },
          },
    ],
  };
}

async function recover(
  messages: SessionMessageWithParts[],
  status?: SessionStatus,
  pending?: "permission" | "question",
  previousPlan = false
) {
  const store = createStore();
  await store.load();
  const boardId = await seedActiveBoard(store);
  const adapter = OpenCodeAdapter.from({ directory });
  adapter.events.subscribe = (_callback, options) => {
    options?.onStatus?.("connected");
    return Promise.resolve({ stop: () => undefined });
  };
  let reads = 0;
  adapter.sessions.messages = () => {
    reads += 1;
    return Promise.resolve(
      previousPlan && reads === 1
        ? [user("plan", "plan"), assistant("plan", true)]
        : messages
    );
  };
  const statuses: Record<string, SessionStatus> = {};
  if (status) {
    statuses[sessionID] = status;
  }
  adapter.sessions.status = async () => statuses;
  adapter.permissions.list = async () =>
    pending === "permission"
      ? [
          {
            id: "approval-1",
            sessionID,
            permission: "edit",
            patterns: [],
            always: [],
            metadata: {},
          },
        ]
      : [];
  adapter.questions.list = async () =>
    pending === "question"
      ? [{ id: "question-1", sessionID, questions: [] }]
      : [];
  const done = Promise.withResolvers<void>();
  const bridge = new OpenCodeBridge(
    "http://127.0.0.1:4096",
    directory,
    undefined,
    {
      engineProvider: {
        adapterForDirectory: async () => adapter,
        markReconciled: () => done.resolve(),
        markSessionActivity: () => undefined,
        markSubscribed: () => undefined,
        setEvictionHandler: () => undefined,
      },
    }
  );
  const watchdog = new SessionWatchdog(bridge, { onTimeout: () => undefined });
  try {
    bridge.setRecoverySessionProvider(
      () => [sessionID],
      () => previousPlan
    );
    subscribeToAgentEvents({
      bridge,
      logger: createLogger({ env: "development" }),
      watchdog,
      workspaceStore: store,
    });
    await bridge.subscribeDirectory(directory);
    await done.promise;
    return {
      reads,
      board: store.getBoard(boardId),
      active: bridge.getStatus().activeSessions,
      watching: watchdog.getStatus().activeSessions,
    };
  } finally {
    watchdog.dispose();
    bridge.stop();
  }
}

test.each([
  "idle",
  "missing",
] as const)("an interrupted execution with %s engine status cannot reuse its completed plan", async (status) => {
  const { board, active, watching } = await recover(
    [
      user("plan"),
      assistant("plan", true),
      user("build"),
      assistant("build", false),
    ],
    status === "idle" ? { type: "idle" } : undefined
  );
  expect(board?.columns.done[0]?.outcome).toBe("failed");
  expect(board?.columns.done[0]?.errorMessage).toContain("Retry");
  expect(
    board?.columns.done[0]?.run?.steps.map((step) => step.content)
  ).toEqual(["Working", expect.stringContaining("Retry")]);
  expect(board?.session.currentTaskId).toBeUndefined();
  expect([active, watching]).toEqual([0, 0]);
});

test.each([
  "permission",
  "question",
] as const)("a pending %s survives an absent engine status", async (pending) => {
  const { board, active } = await recover(
    [user("build"), assistant("build", false)],
    undefined,
    pending
  );
  expect(board?.columns.approve[0]?.pendingApproval?.kind).toBe(pending);
  expect(board?.session.currentTaskId).toBe("task-1");
  expect(active).toBe(1);
});

test("an idle completed turn restores success and stops its watchdog", async () => {
  const { board, active, watching } = await recover([
    user("build"),
    assistant("build", true),
  ]);
  expect(board?.columns.done[0]?.outcome).toBe("succeeded");
  expect([active, watching]).toEqual([0, 0]);
});

test("an incomplete busy turn re-arms its watchdog", async () => {
  const { board, active, watching } = await recover(
    [user("build"), assistant("build", false)],
    { type: "busy" }
  );
  expect(board?.columns.in_progress[0]?.id).toBe("task-1");
  expect([active, watching]).toEqual([1, 1]);
});

test("an unfinished prompt cannot inherit an older assistant response", async () => {
  const { board } = await recover([
    user("first"),
    assistant("first", true),
    user("new"),
  ]);
  expect(board?.columns.done[0]?.outcome).toBe("failed");
  expect(
    board?.columns.done[0]?.run?.steps.some((step) => step.content === "Answer")
  ).toBe(false);
});

test("reconnecting during approval cannot finish the build with the old plan", async () => {
  const { board, reads } = await recover(
    [user("build"), assistant("build", false)],
    undefined,
    undefined,
    true
  );
  expect(board?.columns.done[0]?.outcome).toBe("failed");
  expect(reads).toBe(2);
});

test("a completed implementation still recovers after the plan becomes stale", async () => {
  const { board, reads } = await recover(
    [user("build"), assistant("build", true)],
    undefined,
    undefined,
    true
  );
  expect(board?.columns.done[0]?.outcome).toBe("succeeded");
  expect(reads).toBe(2);
});
