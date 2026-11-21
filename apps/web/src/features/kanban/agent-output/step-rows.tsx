import {
  BrainIcon,
  CircleAlertIcon,
  MessageSquareIcon,
  ShieldCheckIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ActivityCopy } from "./activity-copy";
import {
  ActivityDisclosure,
  type ActivityDisclosures,
} from "./activity-disclosure";
import { AgentMarkdown } from "./agent-markdown";
import { ChangesBlock } from "./file-edits";
import type { GroupedStep } from "./group-steps";
import { FileEditToolDetails, ToolActivityRow } from "./tool-activity";

function legacyApprovalKind(stepId: string) {
  if (stepId.startsWith("permission.asked-")) {
    return "permission";
  }
  if (stepId.startsWith("question.asked-")) {
    return "question";
  }
}

function TextStepRow({
  disclosures,
  group,
  isActive,
}: {
  disclosures: ActivityDisclosures;
  group: Extract<GroupedStep, { kind: "thinking" | "response" }>;
  isActive: boolean;
}) {
  const step = group.sourceSteps[0];
  const approval = step.approvalKind ?? legacyApprovalKind(step.id);
  if (approval) {
    return (
      <div className="flex min-h-7 items-center gap-1.5 pl-5 text-white/80 text-xs">
        <ShieldCheckIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-sky-200/75"
        />
        <span>{group.summary}</span>
      </div>
    );
  }

  const failed = group.status === "error";
  const isThinking = group.kind === "thinking";
  const TextIcon = isThinking ? BrainIcon : MessageSquareIcon;
  const textLabel = isThinking ? "Reasoning transcript" : "Response";
  const Icon = failed ? CircleAlertIcon : TextIcon;
  const label = failed ? "Error" : textLabel;
  const content = group.content || group.summary;

  return (
    <ActivityDisclosure
      label={
        <>
          <Icon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0",
              failed ? "text-rose-300" : "text-sky-200/75"
            )}
          />
          <span
            className={cn(
              "min-w-0 flex-1 font-medium",
              failed ? "text-rose-200" : "text-white/90"
            )}
          >
            {label}
          </span>
          {isActive && group.status === "running" && (
            <span className="shrink-0 text-[0.68rem] text-sky-200">Live</span>
          )}
        </>
      }
      onToggle={() => disclosures.toggle(group.id)}
      open={disclosures.isOpen(group.id)}
    >
      <div className="min-w-0 space-y-1 pb-1.5 pl-5">
        <AgentMarkdown className="text-white/85" content={content} />
        <div className="flex justify-end">
          <ActivityCopy
            label={isThinking ? "reasoning transcript" : "response"}
            text={content}
          />
        </div>
      </div>
    </ActivityDisclosure>
  );
}

export function GroupedStepRow({
  children,
  disclosures,
  group,
  isActive,
}: {
  children?: ReactNode;
  disclosures: ActivityDisclosures;
  group: GroupedStep;
  isActive: boolean;
}) {
  switch (group.kind) {
    case "thinking":
    case "response":
      return (
        <TextStepRow
          disclosures={disclosures}
          group={group}
          isActive={isActive}
        />
      );
    case "file_edit":
      return (
        <ChangesBlock disclosures={disclosures} step={group.step}>
          {group.step.tool && <FileEditToolDetails step={group.step} />}
        </ChangesBlock>
      );
    case "tool_call":
    case "command":
      return (
        <ToolActivityRow disclosures={disclosures} step={group.step}>
          {children}
        </ToolActivityRow>
      );
    default:
      return group satisfies never;
  }
}
