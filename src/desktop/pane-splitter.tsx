import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** Pas des flèches du clavier, en pixels. */
const KEY_STEP = 16;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

type PaneSplitterProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  orientation?: "vertical" | "horizontal";
  onChange: (value: number) => void;
  onCommit: (value: number) => void;
  onReset: () => void;
  onDraggingChange?: (dragging: boolean) => void;
};

/** Poignée entre deux panneaux (verticale entre colonnes ou horizontale entre lignes) : glisser, flèches, double-clic pour revenir au défaut. */
export function PaneSplitter({
  label,
  value,
  min,
  max,
  orientation = "vertical",
  onChange,
  onCommit,
  onReset,
  onDraggingChange,
}: PaneSplitterProps) {
  const horizontal = orientation === "horizontal";
  const origin = useRef<{ coord: number; value: number } | null>(null);
  const latest = useRef(value);
  const [dragging, setDragging] = useState(false);

  const emit = (next: number) => {
    latest.current = clamp(next, min, max);
    onChange(latest.current);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    origin.current = { coord: horizontal ? event.clientY : event.clientX, value };
    latest.current = value;
    setDragging(true);
    onDraggingChange?.(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const from = origin.current;
    if (!from) return;
    const coord = horizontal ? event.clientY : event.clientX;
    emit(from.value + coord - from.coord);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const from = origin.current;
    if (!from) return;
    origin.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    setDragging(false);
    onDraggingChange?.(false);
    if (latest.current !== from.value) onCommit(latest.current);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = horizontal
      ? event.key === "ArrowUp"
        ? -KEY_STEP
        : event.key === "ArrowDown"
          ? KEY_STEP
          : 0
      : event.key === "ArrowLeft"
        ? -KEY_STEP
        : event.key === "ArrowRight"
          ? KEY_STEP
          : 0;
    if (step === 0) return;
    event.preventDefault();
    emit(value + step);
    onCommit(latest.current);
  };

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={`${Math.round(value)} pixels`}
      tabIndex={0}
      data-splitter={label}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
      className={cn(
        "focus-ring group relative flex touch-none items-center justify-center",
        horizontal ? "h-3 w-full shrink-0 cursor-row-resize bg-surface-2/80" : "cursor-col-resize",
      )}
    >
      <span
        aria-hidden
        className={cn(
          horizontal ? "h-px w-full" : "h-full w-px",
          "bg-line transition-colors duration-150 group-hover:bg-accent-ring group-focus-visible:bg-accent",
          dragging && "bg-accent",
        )}
      />
      <span
        aria-hidden
        className={cn(
          horizontal
            ? "absolute left-1/2 h-[3px] w-10 -translate-x-1/2 rounded-full bg-ink-muted/35"
            : "absolute top-1/2 h-8 w-[3px] -translate-y-1/2 rounded-full bg-transparent",
          "transition-colors duration-150 group-hover:bg-accent group-focus-visible:bg-accent",
          dragging && "bg-accent",
        )}
      />
    </div>
  );
}
