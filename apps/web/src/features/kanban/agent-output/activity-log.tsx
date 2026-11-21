"use client";

import { ArrowDownIcon } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useActivityDisclosures } from "./activity-disclosure-state";
import { ActivityTurnRow } from "./activity-turn-row";
import { groupActivityTurns } from "./activity-turns";
import type { AgentStep } from "./types";

const FOLLOW_DISTANCE_PX = 48;

export function isNearLatestScrollPosition({
  clientHeight,
  scrollHeight,
  scrollTop,
}: Pick<HTMLDivElement, "clientHeight" | "scrollHeight" | "scrollTop">) {
  return scrollHeight - scrollTop - clientHeight <= FOLLOW_DISTANCE_PX;
}

export function ActivityLog({
  id,
  isActive,
  steps,
  storageKey,
}: {
  id: string;
  isActive: boolean;
  steps: AgentStep[];
  storageKey?: string;
}) {
  const viewport = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const followsLatest = useRef(isActive);
  const [showJump, setShowJump] = useState(false);
  const disclosures = useActivityDisclosures(storageKey);
  const turns = useMemo(() => groupActivityTurns(steps), [steps]);
  const hasReasoning = steps.some(
    (step) => step.kind === "thinking" && step.content?.trim()
  );

  useLayoutEffect(() => {
    const scrollArea = viewport.current;
    if (isActive && turns.length && followsLatest.current && scrollArea) {
      scrollArea.scrollTop = scrollArea.scrollHeight;
    }
  }, [isActive, turns]);

  useLayoutEffect(() => {
    const scrollArea = viewport.current;
    const entries = content.current;
    if (!(isActive && scrollArea && entries)) {
      return;
    }
    const observer = new ResizeObserver(() => {
      const nearLatest = isNearLatestScrollPosition(scrollArea);
      followsLatest.current = nearLatest;
      setShowJump(!nearLatest);
    });
    observer.observe(entries);
    observer.observe(scrollArea);
    return () => observer.disconnect();
  }, [isActive]);

  return (
    <div className="min-w-0 border-white/10 border-t">
      <section
        aria-label="Run activity log"
        className="nodrag nowheel max-h-[min(20rem,45dvh)] overflow-y-auto overscroll-contain px-2 py-1 outline-none focus-visible:ring-1 focus-visible:ring-sky-300/70 focus-visible:ring-inset"
        id={id}
        onScroll={(event) => {
          const nearLatest = isNearLatestScrollPosition(event.currentTarget);
          followsLatest.current = nearLatest;
          setShowJump(!nearLatest);
        }}
        ref={viewport}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Give keyboard users a scroll target even when no entry has a control.
        tabIndex={0}
      >
        <div ref={content}>
          {turns.length ? (
            <ol className="divide-y divide-white/8">
              {turns.map((turn, index) => (
                <li key={turn.id}>
                  <ActivityTurnRow
                    disclosures={disclosures}
                    isActive={isActive}
                    number={index + 1}
                    turn={turn}
                  />
                </li>
              ))}
            </ol>
          ) : (
            <p className="px-1.5 py-2 text-white/65 text-xs">
              {isActive
                ? "Waiting for the agent to send details…"
                : "No activity details are available."}
            </p>
          )}
          {!(isActive || hasReasoning) && (
            <p className="px-1.5 py-2 text-white/65 text-xs">
              No provider reasoning text is available for this run.
            </p>
          )}
        </div>
      </section>
      {isActive && showJump && (
        <div className="flex justify-end border-white/8 border-t px-2 py-1">
          <button
            className="nodrag inline-flex min-h-8 items-center gap-1 rounded-xs px-1.5 text-sky-200/85 text-xs transition-colors hover:bg-white/8 focus-visible:outline-sky-300"
            onClick={() => {
              if (viewport.current) {
                followsLatest.current = true;
                viewport.current.scrollTop = viewport.current.scrollHeight;
                setShowJump(false);
                viewport.current.focus({ preventScroll: true });
              }
            }}
            type="button"
          >
            <ArrowDownIcon aria-hidden="true" className="size-3.5" />
            Jump to latest
          </button>
        </div>
      )}
    </div>
  );
}
