import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { Card } from "@/components/ui/primitives";
import { BlurFade } from "@/components/ui/blur-fade";
import { OfflineReadingSettings } from "@/components/offline-reading-settings";
import { SectionLabel, Surface, TextInput } from "@/desktop/ui";
import { PRELOAD_BODY_MAX, clampPreloadBodyCount } from "@/lib/decision";
import type { MailPreviewStyle } from "@/lib/prefs";
import { cn } from "@/lib/utils";

const PREVIEW_EXAMPLES: readonly {
  id: MailPreviewStyle;
  label: string;
  text: string;
}[] = [
  { id: "signaux", label: "Signaux", text: "Réponse attendue · Tâche détectée" },
  {
    id: "phrase",
    label: "Description rapide",
    text: "Avenant signé : confirmer le lancement de la phase 2 lundi.",
  },
];

export function PreviewStyleExamples({
  variant,
  value,
  onChange,
}: {
  variant: "desktop" | "mobile";
  value: MailPreviewStyle;
  onChange: (style: MailPreviewStyle) => void;
}) {
  const desktop = variant === "desktop";
  const body = (
    <>
      {desktop ? (
        <SectionLabel className="mt-3">Exemple — mail de Marc Delaunay</SectionLabel>
      ) : (
        <p className="text-[10px] font-bold tracking-[0.12em] text-ink-muted uppercase">
          Exemple — mail de Marc Delaunay
        </p>
      )}
      <p className={cn("mt-1 text-ink", desktop ? "text-[13px] font-semibold" : "text-[12px] font-bold")}>
        Devis signé — retour de ma part
      </p>
      {PREVIEW_EXAMPLES.map((sample) => {
        const selected = value === sample.id;
        return (
          <button
            key={sample.id}
            type="button"
            aria-pressed={selected}
            aria-label={desktop ? undefined : `${sample.label} — ${sample.text}`}
            onClick={() => onChange(sample.id)}
            className={cn(
              "mt-1.5 flex w-full items-baseline gap-1.5 border px-2.5 py-2 text-left transition-colors",
              desktop ? "rounded-[12px] duration-200" : "focus-ring rounded-xl",
              selected
                ? "border-transparent bg-accent-soft ring-1 ring-accent-ring/60"
                : desktop
                  ? "border-line bg-surface hover:border-accent-ring"
                  : "border-line bg-surface",
            )}
          >
            <span
              className={cn(
                "shrink-0 rounded-full bg-surface-2 px-1.5 py-0.5",
                desktop ? "text-[9.5px] font-extrabold text-ink-muted" : "text-[10px] font-bold text-ink-soft",
              )}
            >
              {sample.label}
            </span>
            <Sparkles className="size-3 shrink-0 text-accent-ink" strokeWidth={2.4} />
            <span className={cn("text-[12.5px] font-medium text-accent-ink", !desktop && "min-w-0 leading-snug")}>
              {sample.text}
            </span>
          </button>
        );
      })}
    </>
  );
  return desktop ? body : <div className="mt-3 rounded-2xl border border-line bg-surface-2/60 p-2.5">{body}</div>;
}

export function PreloadBodyCard({
  variant,
  count,
  onChange,
  readOnly,
}: {
  variant: "desktop" | "mobile";
  count: number;
  onChange: (count: number) => void;
  readOnly: boolean;
}) {
  const desktop = variant === "desktop";
  const hint =
    count === 0
      ? "Préchargement coupé : le corps est relu à l'ouverture."
      : `Le corps des ${count} mails les plus récents est chargé après la synchro : ouverture instantanée (0–${PRELOAD_BODY_MAX}).`;
  const inner = (
    <>
      <label className="grid gap-1">
        <span
          className={
            desktop
              ? "text-[10px] font-bold tracking-[0.14em] text-ink-muted uppercase"
              : "text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase"
          }
        >
          Corps des mails récents
        </span>
        {desktop ? (
          <TextInput
            aria-label="Nombre de mails récents dont le corps est préchargé"
            type="number"
            min={0}
            max={PRELOAD_BODY_MAX}
            value={count}
            onChange={(event) => onChange(clampPreloadBodyCount(Number(event.target.value)))}
          />
        ) : (
          <input
            aria-label="Nombre de mails récents dont le corps est préchargé"
            type="number"
            min={0}
            max={PRELOAD_BODY_MAX}
            value={count}
            onChange={(event) => onChange(clampPreloadBodyCount(Number(event.target.value)))}
            className="focus-ring h-11 w-full rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted"
          />
        )}
      </label>
      <p
        className={
          desktop
            ? "mt-1.5 text-[10.5px] font-semibold text-ink-muted"
            : "text-[12px] leading-relaxed font-medium text-ink-muted"
        }
      >
        {hint}
      </p>
      {!readOnly && <OfflineReadingSettings />}
    </>
  );
  return desktop ? (
    <Surface className="mt-3 p-4">{inner}</Surface>
  ) : (
    <Card className="mx-5 space-y-1.5 p-3.5">{inner}</Card>
  );
}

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
