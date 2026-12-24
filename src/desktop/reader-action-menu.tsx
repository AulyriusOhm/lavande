import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useEscapeLayer } from "@/desktop/escape";
import { cn } from "@/lib/utils";

export type ReaderMenuAction = {
  label: string;
  accessibleLabel?: string;
  icon?: ReactNode;
  testId?: string;
  run: () => void;
};

export function ReaderActionMenu({
  label, title, children, actions, description, className,
}: {
  label: string;
  title: string;
  children: ReactNode;
  actions: ReaderMenuAction[];
  description?: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  useEscapeLayer(open, close);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const popup = menu.current;
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 120;
    const up = below < popup.scrollHeight && above > below;
    popup.style[up ? "bottom" : "top"] = "calc(100% + 4px)";
    popup.style.maxHeight = `${Math.max(100, up ? above : below)}px`;
    popup.querySelector("button")?.focus({ preventScroll: true });
  }, [open]);

  return (
    <div
      ref={root}
      className="relative min-w-0"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cn("focus-ring flex h-8 items-center justify-center rounded-lg text-ink-soft hover:bg-surface-2 aria-expanded:bg-accent-soft", className)}
      >
        {children}
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={title}
          className="absolute right-0 z-40 flex w-52 flex-col gap-0.5 overflow-y-auto rounded-xl border border-line bg-surface p-1.5 shadow-lg"
          onKeyDown={(event) => {
            const items = Array.from(event.currentTarget.querySelectorAll("button"));
            const current = items.indexOf(document.activeElement as HTMLButtonElement);
            let next: number;
            switch (event.key) {
              case "Home": next = 0; break;
              case "End": next = items.length - 1; break;
              case "ArrowUp": next = (current + items.length - 1) % items.length; break;
              case "ArrowDown": next = (current + 1) % items.length; break;
              default: return;
            }
            event.preventDefault();
            event.stopPropagation();
            items[next]?.focus();
          }}
        >
          {description}
          {actions.map((action) => (
            <button
              key={action.testId ?? action.label}
              role="menuitem"
              type="button"
              tabIndex={-1}
              data-testid={action.testId}
              aria-label={action.accessibleLabel}
              onClick={() => {
                close();
                action.run();
              }}
              className="focus-ring flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] font-semibold text-ink-soft hover:bg-surface-2 focus:bg-surface-2"
            >
              {action.icon}
              <span className="min-w-0 [overflow-wrap:anywhere]">{action.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
