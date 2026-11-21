"use client";

import {
  BrainIcon,
  CircleAlertIcon,
  MessageSquareIcon,
  ShieldCheckIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { copyTextToClipboard } from "../utils/copy-text-to-clipboard";
import { AgentMarkdown } from "./agent-markdown";
import { ChangesBlock } from "./file-edits";
import type { GroupedStep } from "./group-steps";
import type { AgentStep } from "./types";

const toolStates: Record<NonNullable<AgentStep["tool"]>["state"], string> = {
  completed: "Completed",
  error: "Failed",
  pending: "Queued",
  running: "Running",
};

function splitToolInput(input: string | undefined) {
  if (!input) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(input);
    if (
      parsed &&
      typeof parsed === "object" &&
      "command" in parsed &&
      typeof parsed.command === "string" &&
      parsed.command.trim()
    ) {
      const { command, ...args } = parsed;
      return {
        command,
        input:
          Object.keys(args).length > 0
            ? JSON.stringify(args, null, 2)
            : undefined,
      };
    }
  } catch {
    return { input };
  }
  return { input };
}

function ToolDetails({ step }: { step: AgentStep }) {
  const { tool } = step;
  const { command, input } = splitToolInput(tool?.input);
  const details = [
    ["Command", command],
    ["Input", input],
    ["Output", tool?.output ?? step.content],
    ["Error", tool?.error],
  ];
  return (
    <dl className="ml-5 space-y-2">
      {details.map(([label, value]) =>
        value ? (
          <div key={label}>
            <dt className="mb-1 font-medium text-[0.68rem] text-white/65">
              {label}
            </dt>
            <dd
              className={cn(
                "wrap-anywhere whitespace-pre-wrap rounded-xs bg-black/20 p-2 font-mono text-[0.7rem] leading-relaxed",
                label === "Error" ? "text-rose-200" : "text-white/78"
              )}
            >
              {label === "Command" ? <code>{value}</code> : value}
            </dd>
          </div>
        ) : null
      )}
    </dl>
  );
}

function ToolCallRow({ step }: { step: AgentStep }) {
  const { tool } = step;
  const Icon =
    step.kind === "command" || tool?.name === "bash"
      ? TerminalIcon
      : WrenchIcon;
  const status = tool ? toolStates[tool.state] : undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
        <Icon
          aria-hidden="true"
          className="size-3.5 shrink-0 self-center text-amber-300"
        />
        <span className="font-medium text-amber-200">
          {tool?.name ?? (step.kind === "command" ? "Command" : "Tool call")}
        </span>
        <span className="wrap-anywhere min-w-0 flex-1 text-white/80">
          {tool ? tool.title : step.summary}
        </span>
        {status && (
          <span
            className={
              step.status === "error" ? "text-rose-200" : "text-white/55"
            }
          >
            {status}
          </span>
        )}
      </div>
      <ToolDetails step={step} />
    </div>
  );
}

function TextStepRow({
  group,
  isActive,
}: {
  group: Extract<GroupedStep, { kind: "thinking" | "response" }>;
  isActive: boolean;
}) {
  const [copyState, setCopyState] = useState<"copied" | "error" | "idle">(
    "idle"
  );
  const step = group.sourceSteps[0];
  const approval = step.approvalKind ?? legacyApprovalKind(step.id);
  const failed = group.status === "error";
  const isThinking = group.kind === "thinking";
  let Icon = isThinking ? BrainIcon : MessageSquareIcon;
  let label = isThinking ? "Reasoning transcript" : "Response";
  if (approval) {
    Icon = ShieldCheckIcon;
    label = group.summary;
  } else if (failed) {
    Icon = CircleAlertIcon;
    label = "Error";
  }
  const content = approval
    ? ""
    : group.content || (isThinking ? "" : group.summary);

  async function copy() {
    try {
      await copyTextToClipboard(content, navigator.clipboard);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 text-xs">
        <Icon
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0",
            failed ? "text-rose-300" : "text-sky-200/75"
          )}
        />
        <span
          className={cn(
            "font-medium",
            failed ? "text-rose-200" : "text-white/85"
          )}
        >
          {label}
        </span>
        {isActive && group.status === "running" && !approval && (
          <>
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-sky-300 motion-safe:animate-pulse"
            />
            <span className="sr-only">Live</span>
          </>
        )}
        {group.kind === "response" && !approval && !failed && content && (
          <button
            aria-label="Copy response"
            className="ml-auto rounded-xs px-1.5 py-1 text-white/60 hover:bg-white/8 hover:text-white focus-visible:outline-sky-300"
            onClick={copy}
            type="button"
          >
            {copyState === "copied" ? "Copied" : "Copy"}
          </button>
        )}
      </div>
      {content && (
        <AgentMarkdown className="ml-5 text-white/78" content={content} />
      )}
      {isThinking && !content && (
        <p className="ml-5 text-white/60 text-xs">
          {isActive && group.status === "running"
            ? "Waiting for reasoning text…"
            : "No reasoning text was recorded."}
        </p>
      )}
      {copyState === "error" && (
        <p className="ml-5 text-rose-200 text-xs" role="alert">
          Could not copy the response. Select and copy the text.
        </p>
      )}
    </div>
  );
}

function legacyApprovalKind(stepId: string) {
  if (stepId.startsWith("permission.asked-")) {
    return "permission";
  }
  if (stepId.startsWith("question.asked-")) {
    return "question";
  }
}

export function GroupedStepRow({
  group,
  isActive,
}: {
  group: GroupedStep;
  isActive: boolean;
}) {
  switch (group.kind) {
    case "thinking":
    case "response":
      return <TextStepRow group={group} isActive={isActive} />;
    case "file_edit":
      return (
        <div className="space-y-1.5">
          <ChangesBlock step={group.step} />
          {group.step.tool && <ToolDetails step={group.step} />}
        </div>
      );
    case "tool_call":
    case "command":
      return <ToolCallRow step={group.step} />;
    default:
      return group satisfies never;
  }
}
