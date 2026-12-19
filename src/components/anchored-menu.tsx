import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useEscapeLayer } from "@/desktop/escape";

const MARGIN = 8;

export type MenuAction = {
  label: string;
  icon: LucideIcon;
  run: () => void;
  danger?: boolean;
};

export function handleMenuKeyDown(
  panel: HTMLElement | null,
  event: React.KeyboardEvent<HTMLDivElement>,
) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = Array.from(panel?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
  if (items.length === 0) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  const base = index < 0 ? (event.key === "ArrowDown" ? -1 : 0) : index;
  items[(base + step + items.length) % items.length]?.focus();
}

export function MenuItem({
  action,
  compact,
  onSelect,
}: {
  action: MenuAction;
  compact: boolean;
  onSelect?: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        action.run();
        onSelect?.();
      }}
      className={cn(
        "focus-ring flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left leading-snug font-semibold transition-colors hover:bg-surface-2 focus-visible:-outline-offset-2",
        compact ? "min-h-9 text-[12.5px]" : "min-h-11 text-[13px]",
        action.danger ? "text-red-600 dark:text-red-300" : "text-ink-soft hover:text-ink",
      )}
    >
      <action.icon className="size-4 shrink-0" strokeWidth={2.2} />
      <span className="min-w-0 wrap-anywhere">{action.label}</span>
    </button>
  );
}

export function AnchoredMenu({
  ancre,
  onClose,
  label,
  children,
  width = 236,
}: {
  ancre: { x: number; y: number };
  onClose: () => void;
  label: string;
  children: React.ReactNode;
  width?: number;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [clamped, setClamped] = useState<{ x: number; y: number } | null>(null);

  useEscapeLayer(true, onClose);

  useEffect(() => {
    panelRef.current
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]')
      ?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const position = () => {
      setClamped({
        x: Math.max(MARGIN, Math.min(ancre.x, window.innerWidth - panel.offsetWidth - MARGIN)),
        y: Math.max(MARGIN, Math.min(ancre.y, window.innerHeight - panel.offsetHeight - MARGIN)),
      });
    };
    position();
    window.addEventListener("resize", position);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
    observer?.observe(panel);
    return () => {
      window.removeEventListener("resize", position);
      observer?.disconnect();
    };
  }, [ancre.x, ancre.y]);

  useEffect(() => {
    const outside = (event: Event) => {
      if (event.target instanceof Node && panelRef.current?.contains(event.target)) return;
      onClose();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("lavande:iframe-pointerdown", onClose);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("lavande:iframe-pointerdown", onClose);
    };
  }, [onClose]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      onClose();
      return;
    }
    handleMenuKeyDown(panelRef.current, event);
  };

  return (
    <motion.div
      ref={panelRef}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.12 }}
      style={{ left: (clamped ?? ancre).x, top: (clamped ?? ancre).y, width }}
      className="fixed z-[80] max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] space-y-0.5 overflow-y-auto overscroll-contain rounded-[14px] border border-line bg-surface p-1 shadow-[0_8px_32px_-12px_var(--scrim)]"
    >
      {children}
    </motion.div>
  );
}
