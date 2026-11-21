import { GitForkIcon, TerminalIcon, WrenchIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ActivityCopy } from "./activity-copy";
import {
  ActivityDisclosure,
  type ActivityDisclosures,
} from "./activity-disclosure";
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
        input: Object.keys(args).length
          ? JSON.stringify(args, null, 2)
          : undefined,
      };
    }
  } catch {
    return { input };
  }
  return { input: input.trim() === "{}" ? undefined : input };
}

function toolData(step: AgentStep) {
  const { tool } = step;
  const legacy = splitToolInput(tool?.input);
  return {
    command:
      tool?.command ??
      legacy.command ??
      (step.kind === "command" ? step.content : undefined),
    input: legacy.input,
    output:
      tool?.output ?? (step.kind === "command" ? undefined : step.content),
  };
}

function ToolText({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <dt className="flex min-h-8 items-center justify-between gap-2 font-medium text-white/70 text-xs">
        {label}
        {label === "Command" && <ActivityCopy label="command" text={text} />}
      </dt>
      <dd>
        <pre
          className={cn(
            "wrap-anywhere whitespace-pre-wrap rounded-xs bg-black/25 px-2 py-1.5 font-mono text-[0.7rem] leading-relaxed",
            label === "Error" ? "text-rose-200" : "text-white/85"
          )}
        >
          <code>{text}</code>
        </pre>
      </dd>
    </div>
  );
}

export function ToolDetails({ step }: { step: AgentStep }) {
  const { tool } = step;
  const { command, input, output } = toolData(step);
  const details: [label: string, value: string | undefined][] = [
    ["Input", input],
    ["Output", output],
    ["Error", tool?.error],
  ];
  const context: [label: string, value: string | undefined][] = [
    ["Directory", tool?.cwd],
    ["Exit code", tool?.exitCode?.toString()],
    [
      "Duration",
      tool?.durationMs === undefined ? undefined : `${tool.durationMs} ms`,
    ],
  ];
  if (
    !(
      command ||
      details.some(([, value]) => value) ||
      context.some(([, value]) => value)
    )
  ) {
    return (
      <p className="text-white/60 text-xs">
        {step.status === "running"
          ? "Waiting for tool details…"
          : "The tool sent no details."}
      </p>
    );
  }
  return (
    <dl className="min-w-0 space-y-1.5">
      {command && <ToolText label="Command" text={command} />}
      {context.map(
        ([label, value]) =>
          value && (
            <div
              className="flex flex-wrap items-baseline gap-x-2 text-xs"
              key={label}
            >
              <dt className="text-white/60">{label}</dt>
              <dd className="wrap-anywhere font-mono text-white/80">{value}</dd>
            </div>
          )
      )}
      {details.map(
        ([label, value]) =>
          value && <ToolText key={label} label={label} text={value} />
      )}
    </dl>
  );
}

export function ToolActivityRow({
  children,
  disclosures,
  step,
}: {
  children?: ReactNode;
  disclosures: ActivityDisclosures;
  step: AgentStep;
}) {
  const { tool } = step;
  const { command } = toolData(step);
  const ToolIcon =
    command || step.kind === "command" || tool?.name === "bash"
      ? TerminalIcon
      : WrenchIcon;
  const Icon = children ? GitForkIcon : ToolIcon;
  const label =
    tool?.name ?? (step.kind === "command" ? "Command" : "Tool call");
  const preview =
    command?.trimStart().split("\n", 1)[0] || tool?.title || step.summary;

  return (
    <ActivityDisclosure
      label={
        <>
          <Icon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-sky-200/75"
          />
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0 font-medium text-white/90">
              {children ? "Subagent" : label}
            </span>
            <span
              className={cn(
                "min-w-0 truncate text-white/65",
                command && "font-mono"
              )}
              title={preview}
            >
              {preview}
            </span>
          </span>
          {tool && (
            <span
              className={cn(
                "shrink-0 text-[0.68rem]",
                step.status === "error" ? "text-rose-200" : "text-white/60"
              )}
            >
              {toolStates[tool.state]}
            </span>
          )}
        </>
      }
      onToggle={() => disclosures.toggle(step.id)}
      open={disclosures.isOpen(step.id)}
    >
      {children && (
        <div className="ml-2.5 min-w-0 border-white/12 border-l pl-1.5">
          {children}
        </div>
      )}
      <div className="min-w-0 pb-1.5 pl-5">
        <ToolDetails step={step} />
      </div>
    </ActivityDisclosure>
  );
}
