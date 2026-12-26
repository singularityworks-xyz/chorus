import { useState } from "react";
import type { ActivityDisclosures } from "./activity-disclosure";

function readDisclosures(storageKey: string | undefined): Set<string> {
  if (!(storageKey && typeof window !== "undefined")) {
    return new Set();
  }
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : undefined;
    if (Array.isArray(parsed)) {
      return new Set(
        parsed.filter((id): id is string => typeof id === "string")
      );
    }
  } catch {
    return new Set();
  }
  return new Set();
}

export function useActivityDisclosures(
  storageKey?: string
): ActivityDisclosures {
  const [open, setOpen] = useState(() => readDisclosures(storageKey));
  return {
    isOpen: (id) => open.has(id),
    toggle(id) {
      const next = new Set(open);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      setOpen(next);
      if (storageKey) {
        try {
          window.sessionStorage.setItem(storageKey, JSON.stringify([...next]));
        } catch {
          // Keep the disclosure usable when the browser blocks session storage.
        }
      }
    },
  };
}
