import { GitForkIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  ActivityDisclosure,
  type ActivityDisclosures,
} from "./activity-disclosure";
import type { ActivitySession } from "./activity-sessions";
import { ActivityTurnRow } from "./activity-turn-row";

export function ActivitySessionRows({
  disclosures,
  isActive,
  session,
}: {
  disclosures: ActivityDisclosures;
  isActive: boolean;
  session: ActivitySession;
}) {
  const linked = new Map<string, ReactNode>();
  const unlinked: ReactNode[] = [];
  for (const child of session.children) {
    const dispatch = child.toolStepId
      ? session.turns
          .flatMap((turn) => turn.groups)
          .find(
            (group) => "step" in group && group.step.id === child.toolStepId
          )
      : undefined;
    const content = (
      <ActivitySessionRows
        disclosures={disclosures}
        isActive={
          isActive &&
          (!dispatch ||
            ("step" in dispatch && dispatch.step.status === "running"))
        }
        session={child}
      />
    );
    if (child.toolStepId) {
      linked.set(child.toolStepId, content);
    } else {
      unlinked.push(
        <li key={child.id}>
          <ActivityDisclosure
            label={
              <>
                <GitForkIcon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-sky-200/75"
                />
                <span
                  className="min-w-0 flex-1 truncate font-medium text-white/90"
                  title={child.title}
                >
                  {child.title}
                </span>
              </>
            }
            onToggle={() => disclosures.toggle(`subagent:${child.id}`)}
            open={disclosures.isOpen(`subagent:${child.id}`)}
          >
            {content}
          </ActivityDisclosure>
        </li>
      );
    }
  }

  if (!(session.turns.length || session.children.length)) {
    return (
      <p className="px-1.5 py-2 text-white/65 text-xs">
        No activity details are available.
      </p>
    );
  }

  return (
    <ol className="min-w-0 divide-y divide-white/8">
      {session.turns.map((turn, index) => (
        <li key={turn.id}>
          <ActivityTurnRow
            disclosures={disclosures}
            isActive={isActive}
            linked={linked}
            number={index + 1}
            turn={turn}
          />
        </li>
      ))}
      {unlinked}
    </ol>
  );
}
