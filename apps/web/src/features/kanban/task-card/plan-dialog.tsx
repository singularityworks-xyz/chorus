"use client";

import { Dialog } from "@base-ui/react/dialog";
import { ChorusMonaco } from "@chorus/monaco";
import { XIcon } from "lucide-react";

interface TaskPlanDialogProps {
  onChange(plan: string): void;
  plan: string;
}

export function TaskPlanDialog({ onChange, plan }: TaskPlanDialogProps) {
  return (
    <Dialog.Root>
      <Dialog.Trigger className="min-h-8 rounded-xs border border-white/10 bg-white/5 px-2 font-medium text-white/78 text-xs transition-colors hover:bg-white/10 focus-visible:outline-amber-200">
        Edit plan
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Popup className="fixed inset-0 z-[51] m-auto flex h-[80dvh] w-[80vw] flex-col rounded-lg border border-white/10 bg-[#0d0d0d] shadow-2xl outline-none max-md:h-dvh max-md:w-full max-md:rounded-none max-md:border-0">
          <div className="flex shrink-0 items-center justify-between border-white/10 border-b px-4 py-2.5">
            <Dialog.Title className="font-medium text-[0.8rem] text-amber-200">
              Implementation Plan
            </Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              className="flex size-10 items-center justify-center rounded-xs text-white/65 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-amber-200"
            >
              <XIcon aria-hidden="true" className="size-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            Edit the plan the agent will use when you approve the task.
          </Dialog.Description>
          <div className="min-h-0 flex-1 p-3">
            <ChorusMonaco
              filePath="plan.md"
              height="100%"
              language="markdown"
              onChange={(value) => onChange(value ?? "")}
              value={plan}
            />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
