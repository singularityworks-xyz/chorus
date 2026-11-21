"use client";

import { ActivityIcon, ChevronDownIcon, SquareIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { abortBoardTask } from "../task-abort-client";
import { ActivityLog } from "./activity-log";
import { getActivityStatus, thinkingLabels } from "./activity-status";
import type { AgentRunContext, AgentStep } from "./types";
import { useActivityRecovery } from "./use-activity-recovery";

const EMPTY_AGENT_STEPS: AgentStep[] = [];
const THINKING_LABEL_INTERVAL_MS = 2700;

interface AgentOutputCardProps {
  boardId: string;
  isActive: boolean;
  run?: AgentRunContext;
  taskId: string;
}

function LiveStatus({
  id,
  isStopping,
  steps,
}: {
  id: string;
  isStopping: boolean;
  steps: AgentStep[];
}) {
  const [index, setIndex] = useState(0);
  const status = getActivityStatus(steps, thinkingLabels[index], isStopping);
  const isThinking = status === thinkingLabels[index];

  useEffect(() => {
    if (
      !isThinking ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const timer = window.setInterval(
      () => setIndex((current) => (current + 1) % thinkingLabels.length),
      THINKING_LABEL_INTERVAL_MS
    );
    return () => window.clearInterval(timer);
  }, [isThinking]);

  return (
    <span className="min-w-0 flex-1 truncate" id={id} title={status}>
      {status}
    </span>
  );
}

export function AgentOutputCard({
  boardId,
  isActive,
  run,
  taskId,
}: AgentOutputCardProps) {
  const logId = useId();
  const statusId = useId();
  const steps = run?.steps ?? EMPTY_AGENT_STEPS;
  const [expanded, setExpanded] = useState(false);
  const recovery = useActivityRecovery({ boardId, isActive, steps, taskId });
  const [aborting, setAborting] = useState(false);
  const [stopAccepted, setStopAccepted] = useState(false);
  const [abortError, setAbortError] = useState<string | null>(null);
  const abortInFlight = useRef(false);
  const stopping = aborting || stopAccepted;

  async function handleAbort() {
    if (abortInFlight.current || stopAccepted) {
      return;
    }
    abortInFlight.current = true;
    setAborting(true);
    setAbortError(null);
    try {
      await abortBoardTask(boardId, taskId);
      setStopAccepted(true);
    } catch (error) {
      setAbortError(
        error instanceof Error
          ? error.message
          : "Could not stop this task. Refresh the board and try again."
      );
    } finally {
      abortInFlight.current = false;
      setAborting(false);
    }
  }

  return (
    <div className="min-w-0 rounded-sm border border-white/10 bg-white/3">
      <div className="flex min-w-0 items-center gap-1 pr-1.5">
        <button
          aria-controls={expanded ? logId : undefined}
          aria-describedby={isActive ? statusId : undefined}
          aria-expanded={expanded}
          aria-label={expanded ? "Hide run activity" : "Show run activity"}
          className="nodrag flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xs px-2.5 text-left font-medium text-white/82 text-xs transition-colors hover:bg-white/5 focus-visible:outline-sky-300"
          onClick={() => {
            if (!expanded) {
              recovery.recover();
            }
            setExpanded(!expanded);
          }}
          type="button"
        >
          <ActivityIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0",
              isActive
                ? "text-sky-300 motion-safe:animate-pulse"
                : "text-white/55"
            )}
          />
          {isActive ? (
            <LiveStatus id={statusId} isStopping={stopping} steps={steps} />
          ) : (
            <span className="min-w-0 flex-1 truncate">Run activity</span>
          )}
          {!isActive && (
            <span className="shrink-0 text-[0.68rem] text-white/55">
              {steps.length} {steps.length === 1 ? "event" : "events"}
            </span>
          )}
          <ChevronDownIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 text-white/65 transition-transform motion-reduce:transition-none",
              expanded && "rotate-180"
            )}
          />
        </button>
        {isActive && (
          <button
            className="nodrag flex min-h-8 shrink-0 items-center gap-1 rounded-xs px-1.5 font-medium text-rose-300 text-xs transition-colors hover:bg-rose-500/10 focus-visible:outline-rose-300 disabled:cursor-wait disabled:opacity-50"
            disabled={stopping}
            onClick={handleAbort}
            title="Interrupt agent"
            type="button"
          >
            <SquareIcon aria-hidden="true" className="size-2.5" />
            Stop
          </button>
        )}
      </div>

      {expanded && (
        <>
          <ActivityLog
            id={logId}
            isActive={isActive}
            steps={steps}
            storageKey={`chorus.activity:${JSON.stringify([boardId, taskId])}`}
          />
          {(recovery.state === "loading" || recovery.state === "failed") && (
            <p
              className="border-white/10 border-t px-2.5 py-2 text-white/65 text-xs"
              role="status"
            >
              {recovery.state === "loading"
                ? "Checking saved run details…"
                : "Could not check saved run details. Reopen activity to retry."}
            </p>
          )}
        </>
      )}
      {isActive && abortError && (
        <p
          className="border-rose-500/20 border-t px-2.5 py-2 text-rose-200 text-xs"
          role="alert"
        >
          {abortError}
        </p>
      )}
    </div>
  );
}
