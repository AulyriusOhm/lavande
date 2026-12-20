import type { FolderLabel } from "@/lib/mail";
import { accentContrast } from "@/lib/theme";
import { cn } from "@/lib/utils";

/**
 * Pastilles des libellés colorés (ex. libellés Gmail) portés par un fil ou un
 * message. Utilise la couleur de fond et de texte annoncées par Gmail, avec
 * contraste calculé en repli.
 */
export function FolderLabelPills({
  labels,
  max,
  compact = false,
  className,
}: {
  labels?: FolderLabel[] | null;
  max?: number;
  compact?: boolean;
  className?: string;
}) {
  if (!labels || labels.length === 0) return null;
  const visible = typeof max === "number" ? labels.slice(0, max) : labels;
  const extra = labels.length - visible.length;

  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1", className)}>
      {visible.map((label) => {
        const bg = label.color;
        const fg = label.textColor || accentContrast(bg);
        return (
          <span
            key={label.path}
            data-gmail-label={label.path}
            title={label.name}
            style={{ backgroundColor: bg, color: fg }}
            className={cn(
              "inline-flex max-w-[130px] shrink-0 items-center truncate rounded-full font-bold",
              compact ? "px-1.5 py-[1px] text-[9.5px] leading-[1.45]" : "px-2 py-0.5 text-[10.5px] leading-tight",
            )}
          >
            <span className="truncate">{label.name}</span>
          </span>
        );
      })}
      {extra > 0 ? (
        <span
          className={cn(
            "inline-flex shrink-0 items-center rounded-full bg-surface-2 font-bold text-ink-muted",
            compact ? "px-1.5 py-[1px] text-[9.5px] leading-[1.45]" : "px-2 py-0.5 text-[10.5px] leading-tight",
          )}
        >
          +{extra}
        </span>
      ) : null}
    </span>
  );
}
