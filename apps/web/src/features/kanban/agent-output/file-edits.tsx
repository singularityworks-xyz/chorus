"use client";

import { BorderlessFileView, InlineDiffView } from "@chorus/monaco";
import { FilePenLineIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import {
  ActivityDisclosure,
  type ActivityDisclosures,
} from "./activity-disclosure";
import type { AgentStep, AgentStepStatus } from "./types";

export function getFilePreviewContent(step: AgentStep) {
  return step.modifiedContent ?? step.content;
}

const FILE_CONTENT_UNAVAILABLE_MESSAGES: Record<AgentStepStatus, string> = {
  done: "The agent completed this edit without sending file contents.",
  error: "File contents are unavailable because this edit failed.",
  running: "Waiting for the agent to send file contents.",
};

export function FileContentUnavailable({
  status,
}: {
  status: AgentStepStatus;
}) {
  return (
    <p
      className="flex h-[200px] items-center justify-center px-4 text-center text-[0.7rem] text-white/40"
      role={status === "error" ? "alert" : "status"}
    >
      {FILE_CONTENT_UNAVAILABLE_MESSAGES[status]}
    </p>
  );
}

function inferLanguage(filePath?: string): string {
  if (!filePath) {
    return "plaintext";
  }
  const ext = filePath.split(".").pop()?.toLowerCase();
  const langMap: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    py: "python",
    rs: "rust",
    go: "go",
    rb: "ruby",
    java: "java",
    css: "css",
    scss: "scss",
    html: "html",
    json: "json",
    yaml: "yaml",
    yml: "yaml",
    md: "markdown",
    sh: "shell",
    bash: "shell",
    toml: "toml",
    xml: "xml",
    sql: "sql",
  };
  return ext ? (langMap[ext] ?? "plaintext") : "plaintext";
}

export function FileEditContents({
  canShowDiff,
  filePath,
  showDiff,
  step,
}: {
  canShowDiff: boolean;
  filePath: string;
  showDiff: boolean;
  step: AgentStep;
}) {
  if (
    showDiff &&
    canShowDiff &&
    step.originalContent !== undefined &&
    step.modifiedContent !== undefined
  ) {
    return (
      <InlineDiffView
        language={inferLanguage(filePath)}
        modified={step.modifiedContent}
        original={step.originalContent}
      />
    );
  }

  const fileContent = getFilePreviewContent(step);
  if (fileContent === undefined) {
    return <FileContentUnavailable status={step.status} />;
  }

  return (
    <BorderlessFileView
      filePath={filePath}
      height="200px"
      language={inferLanguage(filePath)}
      value={fileContent}
    />
  );
}

export function ChangesBlock({
  children,
  disclosures,
  step,
}: {
  children?: ReactNode;
  disclosures: ActivityDisclosures;
  step: AgentStep;
}) {
  const [showDiff, setShowDiff] = useState(false);
  const hasOriginal = step.originalContent !== undefined;
  const hasModified = step.modifiedContent !== undefined;
  const hasActualChanges =
    (step.linesAdded ?? 0) > 0 || (step.linesRemoved ?? 0) > 0;
  const canShowDiff = hasOriginal && hasModified && hasActualChanges;
  const failed = step.status === "error";
  const Icon = failed ? TriangleAlertIcon : FilePenLineIcon;
  const fileLabel = step.filePath ?? step.summary;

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
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span
              className={cn(
                "shrink-0 font-medium",
                failed ? "text-rose-200" : "text-white/90"
              )}
            >
              {failed ? "Edit failed" : "File edit"}
            </span>
            <span
              className="min-w-0 truncate font-mono text-white/65"
              title={fileLabel}
            >
              {fileLabel}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-[0.68rem]">
            {(step.linesAdded ?? 0) > 0 && (
              <span className="text-emerald-300">+{step.linesAdded}</span>
            )}
            {(step.linesRemoved ?? 0) > 0 && (
              <span className="text-rose-300">-{step.linesRemoved}</span>
            )}
          </span>
        </>
      }
      onToggle={() => disclosures.toggle(step.id)}
      open={disclosures.isOpen(step.id)}
    >
      <div className="min-w-0 space-y-2 pb-1.5 pl-5">
        {canShowDiff && (
          <button
            aria-pressed={showDiff}
            className="nodrag min-h-8 rounded-xs px-1.5 text-white/70 text-xs hover:bg-white/8 focus-visible:outline-sky-300"
            onClick={() => setShowDiff(!showDiff)}
            type="button"
          >
            {showDiff ? "Show file" : "Show diff"}
          </button>
        )}
        {step.filePath && (
          <div className="overflow-hidden rounded-xs border border-white/8 bg-black/25">
            <FileEditContents
              canShowDiff={canShowDiff}
              filePath={step.filePath}
              showDiff={showDiff}
              step={step}
            />
          </div>
        )}
        {children}
      </div>
    </ActivityDisclosure>
  );
}
