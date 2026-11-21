import { type ReactNode, useEffect, useRef } from "react";

const COMPOSER_CLEARANCE = "--chorus-composer-clearance";

export function ComposerDock({
  children,
  hint,
}: {
  children: ReactNode;
  hint?: ReactNode;
}) {
  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dock = dockRef.current;
    if (!dock) {
      return;
    }
    const rootStyle = document.documentElement.style;
    const updateClearance = () => {
      const space =
        dock.offsetHeight + Number.parseFloat(getComputedStyle(dock).bottom);
      rootStyle.setProperty(COMPOSER_CLEARANCE, `${space}px`);
    };
    const observer = new ResizeObserver(updateClearance);
    observer.observe(dock);
    updateClearance();
    return () => {
      observer.disconnect();
      rootStyle.removeProperty(COMPOSER_CLEARANCE);
    };
  }, []);

  return (
    <div
      className="pointer-events-none fixed right-0 bottom-2 left-0 z-40 flex justify-center px-3 pb-[env(safe-area-inset-bottom)] md:bottom-8 md:px-4"
      ref={dockRef}
    >
      <div className="pointer-events-none w-full max-w-3xl">
        {hint}
        {children}
      </div>
    </div>
  );
}
