"use client";

import { ArrowDownIcon } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { groupSteps } from "./group-steps";
import { GroupedStepRow } from "./step-rows";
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
}: {
  id: string;
  isActive: boolean;
  steps: AgentStep[];
}) {
  const viewport = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const followsLatest = useRef(isActive);
  const [showJump, setShowJump] = useState(false);
  const groups = useMemo(() => groupSteps(steps), [steps]);

  useLayoutEffect(() => {
    const scrollArea = viewport.current;
    const entries = content.current;
    if (!(isActive && scrollArea && entries)) {
      return;
    }
    const scrollToLatest = () => {
      if (followsLatest.current) {
        scrollArea.scrollTop = scrollArea.scrollHeight;
      }
    };
    const observer = new ResizeObserver(scrollToLatest);
    observer.observe(entries);
    observer.observe(scrollArea);
    scrollToLatest();
    return () => observer.disconnect();
  }, [isActive]);

  return (
    <div className="relative min-w-0 border-white/10 border-t">
      <section
        aria-label="Run activity log"
        className="nodrag nowheel max-h-72 overflow-y-auto overscroll-contain px-3 py-2.5 outline-none focus-visible:ring-1 focus-visible:ring-sky-300/70 focus-visible:ring-inset"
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
          {groups.length === 0 ? (
            <p className="py-1 text-white/60 text-xs">
              Waiting for the agent to send its first update…
            </p>
          ) : (
            <ol className="space-y-3">
              {groups.map((group) => (
                <li
                  key={
                    group.kind === "thinking" || group.kind === "response"
                      ? group.id
                      : group.step.id
                  }
                >
                  <GroupedStepRow group={group} isActive={isActive} />
                </li>
              ))}
            </ol>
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
