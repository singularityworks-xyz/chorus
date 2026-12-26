import { getLegacyActivityMessageId } from "@chorus/contracts";
import { useRef, useState } from "react";
import type { AgentStep } from "./types";

type RecoveryState = "idle" | "loading" | "done" | "failed";

export function useActivityRecovery({
  boardId,
  isActive,
  steps,
  taskId,
}: {
  boardId: string;
  isActive: boolean;
  steps: AgentStep[];
  taskId: string;
}) {
  const [state, setState] = useState<RecoveryState>("idle");
  const inFlight = useRef(false);

  async function recover() {
    if (
      inFlight.current ||
      isActive ||
      state === "done" ||
      !steps.some(getLegacyActivityMessageId)
    ) {
      return;
    }
    inFlight.current = true;
    setState("loading");
    try {
      const response = await fetch(
        `/api/boards/${encodeURIComponent(boardId)}/tasks/${encodeURIComponent(taskId)}/activity/recover`,
        { method: "POST", signal: AbortSignal.timeout(15_000) }
      );
      setState(response.ok ? "done" : "failed");
    } catch {
      setState("failed");
    } finally {
      inFlight.current = false;
    }
  }

  return { recover, state };
}
