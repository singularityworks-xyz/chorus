import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  ActivityDisclosure,
  type ActivityDisclosures,
} from "./activity-disclosure";
import type { ActivityTurn } from "./activity-turns";
import { GroupedStepRow } from "./step-rows";

export function ActivityTurnRow({
  disclosures,
  isActive,
  linked,
  number,
  turn,
}: {
  disclosures: ActivityDisclosures;
  isActive: boolean;
  linked: ReadonlyMap<string, ReactNode>;
  number: number;
  turn: ActivityTurn;
}) {
  const count = turn.groups.length;
  const label = turn.id.startsWith("history:")
    ? "Earlier activity"
    : `Turn ${number}`;
  const live = isActive && turn.status === "running";
  const status = turn.status === "error" ? "Has errors" : undefined;

  return (
    <ActivityDisclosure
      label={
        <>
          <span className="min-w-0 flex-1 truncate font-medium text-white/90">
            {label}
          </span>
          <span className="shrink-0 text-[0.68rem] text-white/60">
            {count} {count === 1 ? "entry" : "entries"}
          </span>
          {(live || status) && (
            <span
              className={cn(
                "shrink-0 text-[0.68rem]",
                live ? "text-sky-200" : "text-rose-200"
              )}
            >
              {live ? "Live" : status}
            </span>
          )}
        </>
      }
      onToggle={() => disclosures.toggle(turn.id)}
      open={disclosures.isOpen(turn.id)}
    >
      <ol className="ml-2.5 min-w-0 border-white/12 border-l pl-1.5">
        {turn.groups.map((group) => (
          <li key={"id" in group ? group.id : group.step.id}>
            <GroupedStepRow
              disclosures={disclosures}
              group={group}
              isActive={isActive}
            >
              {"step" in group ? linked.get(group.step.id) : undefined}
            </GroupedStepRow>
          </li>
        ))}
      </ol>
    </ActivityDisclosure>
  );
}
