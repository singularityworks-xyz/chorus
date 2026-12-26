import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import { copyTextToClipboard } from "../utils/copy-text-to-clipboard";

export function ActivityCopy({ label, text }: { label: string; text: string }) {
  const [status, setStatus] = useState<"copied" | "error" | "idle">("idle");
  const Icon = status === "copied" ? CheckIcon : CopyIcon;

  async function copy() {
    try {
      await copyTextToClipboard(text, navigator.clipboard);
      setStatus("copied");
    } catch {
      setStatus("error");
    }
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      {status === "error" && (
        <span className="text-rose-200 text-xs" role="alert">
          Could not copy. Select the text to copy it.
        </span>
      )}
      <button
        aria-label={status === "copied" ? `${label} copied` : `Copy ${label}`}
        className="nodrag inline-flex min-h-8 shrink-0 items-center gap-1 rounded-xs px-1.5 text-white/65 text-xs hover:bg-white/8 hover:text-white focus-visible:outline-sky-300"
        onClick={copy}
        type="button"
      >
        <Icon aria-hidden="true" className="size-3" />
        {status === "copied" ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
