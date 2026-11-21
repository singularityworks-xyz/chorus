import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

const plugins = [remarkGfm];
const markdownClass = [
  "min-w-0 wrap-anywhere text-xs leading-relaxed",
  "[&>*+*]:mt-2 [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold",
  "[&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-4 [&_ol]:pl-4",
  "[&_blockquote]:border-white/20 [&_blockquote]:border-l-2 [&_blockquote]:pl-2",
  "[&_code]:rounded-sm [&_code]:bg-white/8 [&_code]:px-0.5 [&_code]:font-mono",
  "[&_pre]:whitespace-pre-wrap [&_pre]:rounded-sm [&_pre]:bg-black/25 [&_pre]:p-2 [&_pre_code]:bg-transparent [&_pre_code]:px-0",
  "[&_a]:text-sky-300 [&_a]:underline [&_a]:underline-offset-2",
  "[&_table]:w-full [&_table]:table-fixed [&_th]:text-left",
  "[&_th]:border [&_td]:border [&_th]:border-white/10 [&_td]:border-white/10 [&_th]:p-1 [&_td]:p-1",
].join(" ");

export const AgentMarkdown = memo(function AgentMarkdown({
  className,
  content,
}: {
  className?: string;
  content: string;
}) {
  return (
    <div className={cn(markdownClass, className)}>
      <ReactMarkdown remarkPlugins={plugins}>{content}</ReactMarkdown>
    </div>
  );
});
