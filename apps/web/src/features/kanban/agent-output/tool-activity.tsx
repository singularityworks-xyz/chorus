import {
  BookOpenIcon,
  FilePenLineIcon,
  GitForkIcon,
  SearchIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ActivityCopy } from "./activity-copy";
import {
  ActivityDisclosure,
  type ActivityDisclosures,
} from "./activity-disclosure";
import { describeTool } from "./tool-presentation";
import type { AgentStep } from "./types";

const toolIcons = new Map([
  ["apply_patch", FilePenLineIcon],
  ["bash", TerminalIcon],
  ["edit", FilePenLineIcon],
  ["glob", SearchIcon],
  ["grep", SearchIcon],
  ["read", BookOpenIcon],
  ["task", GitForkIcon],
  ["websearch", SearchIcon],
  ["write", FilePenLineIcon],
]);

function ToolDetails({
  command,
  step,
  target,
}: {
  command?: string;
  step: AgentStep;
  target?: string;
}) {
  const { error, exitCode } = step.tool ?? {};
  return (
    <div className="min-w-0 space-y-1.5 pb-2 pl-5 text-white/65 text-xs">
      {command && (
        <div className="flex items-start gap-1.5 rounded-sm bg-black/25 p-1.5">
          <pre className="wrap-anywhere min-w-0 flex-1 whitespace-pre-wrap px-1 py-1 font-mono text-[0.7rem] text-white/85">
            <code>{command}</code>
          </pre>
          <ActivityCopy label="command" text={command} />
        </div>
      )}
      {target && <p className="wrap-anywhere">{target}</p>}
      {exitCode !== undefined && <p>Exit code {exitCode}</p>}
      {error && <p className="wrap-anywhere text-rose-200">{error}</p>}
    </div>
  );
}

export function FileEditToolDetails({ step }: { step: AgentStep }) {
  const { command } = describeTool(step);
  if (!(command || step.tool?.error || step.tool?.exitCode !== undefined)) {
    return null;
  }
  return <ToolDetails command={command} step={step} />;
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
  const { command, label, name, target } = describeTool(step);
  const Icon = children
    ? GitForkIcon
    : (toolIcons.get(name ?? "") ?? (command ? TerminalIcon : WrenchIcon));
  const failed = step.status === "error";
  const running = step.status === "running";
  const hasDetails =
    command || target || step.tool?.error || step.tool?.exitCode !== undefined;
  const row = (
    <>
      <Icon
        aria-hidden="true"
        className={cn("size-3.5 shrink-0", failed && "text-rose-300")}
      />
      <span className="min-w-0 truncate" title={label}>
        {label}
      </span>
      {failed && <span className="shrink-0 text-rose-300">Failed</span>}
      {running && (
        <span className="shrink-0 text-sky-200/85">
          {step.tool?.state === "pending" ? "Queued" : "Running"}
        </span>
      )}
    </>
  );

  if (!(children || hasDetails)) {
    return (
      <div className="flex min-h-6 min-w-0 items-center gap-1 pl-4 text-white/80 text-xs">
        {row}
      </div>
    );
  }

  return (
    <ActivityDisclosure
      label={row}
      onToggle={() => disclosures.toggle(step.id)}
      open={disclosures.isOpen(step.id)}
    >
      {children && (
        <div className="ml-2.5 min-w-0 border-white/12 border-l pl-1.5">
          {children}
        </div>
      )}
      {hasDetails && (
        <ToolDetails command={command} step={step} target={target} />
      )}
    </ActivityDisclosure>
  );
}
