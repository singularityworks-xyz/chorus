import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useId } from "react";
import { cn } from "@/lib/utils";

export interface ActivityDisclosures {
  isOpen(id: string): boolean;
  toggle(id: string): void;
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
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        className="nodrag inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-xs px-1 text-left align-top text-white/80 text-xs hover:bg-white/5 focus-visible:outline-sky-300"
        onClick={onToggle}
        type="button"
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 text-white/55 transition-transform motion-reduce:transition-none",
            open && "rotate-90"
          )}
        />
        {label}
      </button>
      {open && <div id={id}>{children}</div>}
    </div>
  );
}
