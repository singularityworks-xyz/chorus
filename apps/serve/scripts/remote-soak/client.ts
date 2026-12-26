import { isDeepStrictEqual } from "node:util";
import {
  applyEventToBoard,
  REMOTE_INGRESS_HEADER,
  type ServerMessage,
  serverMessageSchema,
  type WorkspaceBoard,
} from "@chorus/contracts";
import { SECURE_SESSION_COOKIE, SESSION_COOKIE } from "../../src/auth/session";
import type { Latencies } from "./metrics";

interface MirrorOptions {
  cookie: string;
  delivery: Latencies;
  local: boolean;
  replay: Latencies;
  url: string;
  workspaceId: string;
}

export class Mirror {
  #socket?: WebSocket;
  #board?: WorkspaceBoard;
  #seq = 0;
  #error?: string;
  readonly #options: MirrorOptions;
  constructor(options: MirrorOptions) {
    this.#options = options;
  }

  async connect() {
    const { url, workspaceId, cookie, replay, local } = this.#options;
    const started = performance.now();
    const resume = this.#seq > 0;
    let head: number | undefined;
    let caughtUp = false;
    const socket = new WebSocket(url, {
      headers: {
        cookie: `${local ? SESSION_COOKIE : SECURE_SESSION_COOKIE}=${cookie}`,
        ...(!local && { [REMOTE_INGRESS_HEADER]: "cloudflare" }),
      },
    });
    this.#socket = socket;
    socket.onopen = () =>
      socket.send(
        JSON.stringify({ type: "hello", since: this.#seq, workspaceId })
      );
    socket.onerror = () => {
      this.#error = "socket error";
    };
    socket.onclose = (event) => {
      if (this.#socket === socket) {
        this.#error = `unexpected close ${event.code}`;
      }
    };
    socket.onmessage = (message) => {
      if (this.#socket !== socket) {
        return;
      }
      try {
        const frame = serverMessageSchema.parse(
          JSON.parse(String(message.data))
        );
        if (frame.type === "ping") {
          socket.send(JSON.stringify({ type: "pong" }));
          return;
        }
        if (frame.type === "ready" && frame.workspaceId === workspaceId) {
          head = frame.head;
          return;
        }
        this.#apply(frame, caughtUp);
        if (!caughtUp && this.#board && head === this.#seq) {
          caughtUp = true;
          if (resume) {
            replay.record(performance.now() - started);
          }
        }
      } catch {
        this.#error = "invalid frame";
      }
    };
    while (!caughtUp) {
      this.assertHealthy();
      if (performance.now() - started > 10_000) {
        throw new Error("socket catchup timed out");
      }
      await Bun.sleep(5);
    }
  }

  #apply(frame: ServerMessage, caughtUp: boolean) {
    if (frame.type === "snapshot" && !this.#board) {
      this.#board = frame.data.boards[0];
      this.#seq = frame.seq;
    } else if (
      frame.type === "event" &&
      this.#board &&
      frame.boardId === this.#board.boardId &&
      frame.fromSeq === this.#seq + 1 &&
      frame.event.type === "board.moved"
    ) {
      this.#board = applyEventToBoard(this.#board, frame.event);
      this.#seq = frame.seq;
      if (caughtUp) {
        this.#options.delivery.record(Date.now() - frame.ts);
      }
    } else {
      this.#error = "unexpected frame or sequence gap";
      return;
    }
  }

  assertHealthy() {
    if (this.#error) {
      throw new Error(this.#error);
    }
  }

  matches(board: WorkspaceBoard, seq: number) {
    this.assertHealthy();
    return seq === this.#seq && isDeepStrictEqual(this.#board, board);
  }

  disconnect() {
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close(1000, "controlled disconnect");
  }
}
