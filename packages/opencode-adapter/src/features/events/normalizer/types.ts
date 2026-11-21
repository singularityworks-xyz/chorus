import type { Message, Part } from "@opencode-ai/sdk/v2";

export type NormalizedActivity =
  | "writing"
  | "thinking"
  | "waiting_for_approval"
  | "waiting_for_question"
  | "error"
  | "idle";

export interface FileDiffInfo {
  additions?: number;
  after?: string;
  before?: string;
  deletions?: number;
  filePath: string;
}

export interface QuestionOption {
  description: string;
  label: string;
}

export interface QuestionInfo {
  custom?: boolean;
  header: string;
  multiple?: boolean;
  options: QuestionOption[];
  question: string;
}

export interface NormalizedAgentEvent {
  activity?: NormalizedActivity;
  delta?: string;
  error?: string;
  fileDiff?: FileDiffInfo;
  messageID?: string;
  partComplete?: boolean;
  partID?: string;
  partType?: "text" | "reasoning" | "tool";
  permission?: string;
  permissionID?: string;
  questionID?: string;
  questions?: QuestionInfo[];
  sessionID?: string;
  sourceEventId?: string;
  subagent?: {
    createdAt: number;
    parentSessionId: string;
    title: string;
  };
  text?: string;
  timestamp: number;
  tool?: NormalizedToolCall;
  type: string;
}

export interface NormalizedToolCall {
  childSessionId?: string;
  command?: string;
  cwd?: string;
  durationMs?: number;
  error?: string;
  exitCode?: number;
  input?: string;
  name: string;
  output?: string;
  state: Extract<Part, { type: "tool" }>["state"]["status"];
  title?: string;
}

export interface SessionMessageWithParts {
  info: Message;
  parts: Part[];
}
