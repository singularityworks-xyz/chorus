"use client";

import { ActivityIcon, ChevronRightIcon, SquareIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { abortBoardTask } from "../task-abort-client";
import { ActivityPanel } from "./activity-disclosure";
import { ActivityLog } from "./activity-log";
import {
  getActivityStatus,
  getActivitySummary,
  thinkingLabels,
} from "./activity-status";
import { TaskRedirect } from "./task-redirect";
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

function ActivityLabel({
  isActive,
  isStopping,
  statusId,
  steps,
  summary,
}: {
  isActive: boolean;
  isStopping: boolean;
  statusId: string;
  steps: AgentStep[];
  summary: string;
}) {
  if (isActive) {
    return <LiveStatus id={statusId} isStopping={isStopping} steps={steps} />;
  }
  return (
    <span className="min-w-0 flex-1 truncate" title={summary}>
      {summary}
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
  const redirectId = useId();
  const statusId = useId();
  const steps = run?.steps ?? EMPTY_AGENT_STEPS;
  const activitySummary = getActivitySummary(steps);
  const [redirectOpen, setRedirectOpen] = useState(false);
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

  const activityHeader = (
    <div className="flex min-w-0 items-center gap-1">
      <button
        aria-controls={logId}
        aria-describedby={isActive ? statusId : undefined}
        aria-expanded={expanded}
        aria-label={expanded ? "Hide run activity" : "Show run activity"}
        className="nodrag inline-flex min-h-7 min-w-0 max-w-full items-center gap-1.5 rounded-xs px-1 text-left font-medium text-white/82 text-xs transition-colors hover:bg-white/5 focus-visible:outline-sky-300"
        onClick={() => {
          if (!expanded) {
            recovery.recover();
          }
          setExpanded(!expanded);
        }}
        type="button"
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 text-white/65 transition-transform motion-reduce:transition-none",
            expanded && "rotate-90"
          )}
        />
        <ActivityIcon
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0",
            isActive
              ? "text-sky-300 motion-safe:animate-pulse"
              : "text-white/55"
          )}
        />
        <ActivityLabel
          isActive={isActive}
          isStopping={stopping}
          statusId={statusId}
          steps={steps}
          summary={activitySummary}
        />
        {!isActive && (
          <span className="shrink-0 text-[0.68rem] text-white/55">
            {steps.length} {steps.length === 1 ? "event" : "events"}
          </span>
        )}
      </button>
      {isActive && run?.sessionId && (
        <button
          aria-controls={redirectId}
          aria-expanded={redirectOpen}
          aria-label={redirectOpen ? "Close redirect" : "Redirect"}
          className="nodrag ml-auto min-h-7 pointer-coarse:min-h-11 shrink-0 rounded-xs px-1.5 font-medium text-sky-200 text-xs hover:bg-sky-300/10 disabled:opacity-50"
          disabled={stopping}
          onClick={() => setRedirectOpen(!redirectOpen)}
          type="button"
        >
          {redirectOpen ? "Close" : "Redirect"}
        </button>
      )}
      {isActive && (
        <button
          className="nodrag inline-flex min-h-7 pointer-coarse:min-h-11 shrink-0 items-center gap-1 rounded-xs px-1.5 font-medium text-rose-300 text-xs transition-colors hover:bg-rose-500/10 focus-visible:outline-rose-300 disabled:cursor-wait disabled:opacity-50"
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
  );

  return (
    <div className="min-w-0">
      {activityHeader}
      {isActive && run?.sessionId && (
        <div hidden={!redirectOpen} id={redirectId}>
          <TaskRedirect
            boardId={boardId}
            disabled={stopping}
            key={taskId}
            taskId={taskId}
          />
        </div>
      )}
      <ActivityPanel id={logId} open={expanded}>
        <ActivityLog
          isActive={isActive}
          isOpen={expanded}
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
      </ActivityPanel>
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
