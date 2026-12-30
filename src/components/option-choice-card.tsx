import type { ReactNode } from "react";
import { Card } from "@/components/ui/primitives";
import { BlurFade } from "@/components/ui/blur-fade";
import { SectionLabel, Surface } from "@/desktop/ui";
import { cn } from "@/lib/utils";

export function OptionChoiceCard<T extends string>({
  variant,
  title,
  subtitle,
  options,
  value,
  onChange,
  hint,
  isDisabled,
  delay,
  children,
}: {
  variant: "desktop" | "mobile";
  title: string;
  subtitle?: string;
  options: readonly { readonly id: T; readonly label: string; readonly hint: string }[];
  value: T;
  onChange: (id: T) => void;
  hint?: string;
  isDisabled?: (id: T) => boolean;
  delay?: number;
  children?: ReactNode;
}) {
  const desktop = variant === "desktop";
  const resolvedHint = hint ?? options.find((option) => option.id === value)?.hint;
  const gridCols = options.length === 3 ? "grid-cols-3" : "grid-cols-2";

  const buttons = (
    <div className={cn(desktop ? `mt-2 grid ${gridCols} gap-1.5` : "mt-2.5 flex gap-1.5")}>
      {options.map((option) => {
        const selected = value === option.id;
        const unavailable = Boolean(isDisabled?.(option.id));
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={selected}
            aria-disabled={isDisabled ? unavailable : undefined}
            disabled={unavailable}
            onClick={() => onChange(option.id)}
            className={cn(
              desktop
                ? "focus-ring flex h-10 items-center justify-center rounded-[14px] text-[12px] font-bold transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-55"
                : "focus-ring min-h-11 flex-1 rounded-xl px-1 text-[11.5px] font-bold transition-colors disabled:opacity-40",
              selected
                ? desktop
                  ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                  : "bg-accent text-accent-contrast"
                : desktop
                  ? "border border-line bg-surface text-ink-soft hover:text-ink"
                  : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );

  if (desktop) {
    return (
      <Surface className="mt-3 p-4">
        <SectionLabel>{title}</SectionLabel>
        {buttons}
        {resolvedHint ? (
          <p className="mt-1.5 text-[12.5px] leading-snug font-medium text-ink-muted">{resolvedHint}</p>
        ) : null}
        {children}
      </Surface>
    );
  }

  const card = (
    <Card className="mx-5 mt-3 p-3.5">
      <p className="text-[12.5px] font-bold text-ink">{title}</p>
      {subtitle ? <p className="text-[10.5px] font-medium text-ink-muted">{subtitle}</p> : null}
      {buttons}
      {resolvedHint ? (
        <p className="mt-2 text-[12px] leading-relaxed font-medium text-ink-muted">{resolvedHint}</p>
      ) : null}
      {children}
    </Card>
  );

  return delay !== undefined ? <BlurFade delay={delay}>{card}</BlurFade> : card;
}
