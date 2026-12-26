import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { cn } from "@/lib/utils";

export interface ActivityDisclosures {
  isOpen(id: string): boolean;
  toggle(id: string): void;
}

export function ActivityPanel({
  children,
  id,
  open,
}: {
  children: ReactNode;
  id: string;
  open: boolean;
}) {
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) {
    setHasOpened(true);
  }

  return (
    <div
      className={cn(
        "grid min-w-0 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
      )}
      id={id}
      inert={!open}
    >
      <div className="min-h-0 min-w-0 overflow-clip">
        {(open || hasOpened) && children}
      </div>
    </div>
  );
}

export function ActivityDisclosure({
  children,
  className,
  label,
  onToggle,
  open,
}: {
  children: ReactNode;
  className?: string;
  label: ReactNode;
  onToggle: () => void;
  open: boolean;
}) {
  const id = useId();
  return (
    <div className={cn("min-w-0", className)}>
      <button
        aria-controls={id}
        aria-expanded={open}
        className="nodrag inline-flex min-h-6 max-w-full items-center gap-1 rounded-xs px-0.5 text-left align-top text-white/80 text-xs hover:bg-white/5 focus-visible:outline-sky-300"
        onClick={onToggle}
        type="button"
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-2.5 shrink-0 text-white/55 transition-transform motion-reduce:transition-none",
            open && "rotate-90"
          )}
        />
        {label}
      </button>
      <ActivityPanel id={id} open={open}>
        {children}
      </ActivityPanel>
    </div>
  );
}
