"use client";

import {
  boardTaskRedirectInputSchema,
  MAX_REDIRECT_LENGTH,
} from "@chorus/contracts";
import { useContext, useRef, useState } from "react";
import { WorkspaceContext } from "@/features/workspace/workspace-context";
import { requireAcceptedCommand } from "../command-client";

const uncertain =
  "Could not confirm delivery. Check task activity before sending again.";

export function TaskRedirect({
  boardId,
  taskId,
  disabled,
}: {
  boardId: string;
  taskId: string;
  disabled: boolean;
}) {
  const session = useContext(WorkspaceContext);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const inFlight = useRef(false);
  const offline = session?.sessionStatus !== "live";
  const blocked = disabled || pending || offline;

  async function send() {
    const parsed = boardTaskRedirectInputSchema.safeParse({ text });
    if (!parsed.success || blocked || inFlight.current) {
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/boards/${encodeURIComponent(boardId)}/tasks/${encodeURIComponent(taskId)}/redirect`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(parsed.data),
          signal: AbortSignal.timeout(15_000),
        }
      );
      await requireAcceptedCommand(response, { fallback: uncertain });
      setText("");
      setSent(true);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.name === "Error"
          ? cause.message
          : uncertain
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  if (sent) {
    return (
      <p className="px-2 py-1 text-emerald-300 text-xs" role="status">
        Instruction sent.{" "}
        <button
          className="nodrag underline"
          onClick={() => setSent(false)}
          type="button"
        >
          Send another
        </button>
      </p>
    );
  }
  return (
    <form
      className="nodrag nowheel grid gap-2 px-1 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        return send();
      }}
    >
      <label className="grid gap-1 text-white/80 text-xs">
        Redirect instruction
        <textarea
          className="min-h-16 w-full resize-y rounded-sm border border-white/15 bg-black/25 p-2 pointer-coarse:text-base text-sm text-white outline-sky-300"
          disabled={pending}
          maxLength={MAX_REDIRECT_LENGTH}
          onChange={(event) => {
            setText(event.currentTarget.value);
            setError(null);
          }}
          placeholder="What should the agent change?"
          rows={2}
          value={text}
        />
      </label>
      {error && (
        <p className="text-rose-200 text-xs" role="alert">
          {error}
        </p>
      )}
      {offline && (
        <p className="text-white/60 text-xs" role="status">
          Waiting for the board to reconnect
        </p>
      )}
      <button
        className="min-h-8 pointer-coarse:min-h-11 justify-self-end rounded-sm bg-sky-300/15 px-2 text-sky-200 text-xs hover:bg-sky-300/25 disabled:opacity-50"
        disabled={blocked || !text.trim()}
        type="submit"
      >
        {pending ? "Sending…" : "Send instruction"}
      </button>
    </form>
  );
}
