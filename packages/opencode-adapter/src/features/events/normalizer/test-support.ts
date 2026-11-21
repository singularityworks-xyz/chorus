import type { Event as OpencodeEvent } from "@opencode-ai/sdk/v2";

export function assistantMessageUpdated(
  sessionID: string,
  messageID: string
): Extract<OpencodeEvent, { type: "message.updated" }> {
  return {
    id: `evt-${messageID}`,
    type: "message.updated",
    properties: {
      sessionID,
      info: {
        agent: "build",
        cost: 0,
        id: messageID,
        mode: "build",
        modelID: "fixture",
        parentID: "user-fixture",
        path: { cwd: "/tmp/fixture", root: "/tmp/fixture" },
        providerID: "fixture-provider",
        role: "assistant",
        sessionID,
        time: { created: 1234 },
        tokens: {
          cache: { read: 0, write: 0 },
          input: 0,
          output: 0,
          reasoning: 0,
        },
      },
    },
  };
}
