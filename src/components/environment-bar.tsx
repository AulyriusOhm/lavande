import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Clock, Layers, RotateCcw } from "lucide-react";
import {
  ALL_ENVIRONMENTS,
  environmentToneStyle,
  formatTransitionTime,
} from "@/lib/environments";
import { usePrefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";

/**
 * Barre supérieure fine (PC — proposition 3) : affichée uniquement lorsque les
 * environnements sont activés. Si aucune bascule automatique n'est active,
 * aucun indicateur d'horaire n'est affiché.
 */
export function DesktopEnvironmentBar() {
  const {
    environments,
    resolvedEnvironment,
    selectEnvironment,
    resumeEnvironmentSchedule,
  } = usePrefs();

  if (!environments.enabled || environments.items.length === 0) return null;

  const { id: activeId, auto, overridden, nextTransitionAt } = resolvedEnvironment;
  const nextLabel = nextTransitionAt !== null ? formatTransitionTime(nextTransitionAt) : null;

  return (
    <div
      role="region"
      aria-label="Environnements"
      data-testid="desktop-environment-bar"
      className="flex h-9 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface/90 px-3.5 backdrop-blur-md"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-bold text-ink-muted">
        <Layers className="size-3.5 shrink-0 text-accent-ink" strokeWidth={2.2} />
        <span className="hidden truncate sm:inline">Environnement</span>
      </div>

      <div
        role="group"
        aria-label="Choisir un environnement"
        className="no-scrollbar flex max-w-full items-center gap-0.5 overflow-x-auto rounded-full border border-line bg-surface-2/80 p-0.5"
      >
        {environments.items.map((env) => {
          const active = activeId === env.id;
          const style = environmentToneStyle(env.tone);
          return (
            <button
              key={env.id}
              type="button"
              aria-pressed={active}
              onClick={() => selectEnvironment(env.id)}
              className={cn(
                "focus-ring inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-bold whitespace-nowrap transition-colors",
                active
                  ? cn("border shadow-[0_1px_4px_rgba(27,21,35,0.08)]", style.chip)
                  : "border border-transparent text-ink-soft hover:text-ink",
              )}
            >
              <span aria-hidden className={cn("size-1.5 rounded-full", style.dot)} />
              {env.name}
            </button>
          );
        })}
        <button
          type="button"
          aria-pressed={activeId === ALL_ENVIRONMENTS}
          onClick={() => selectEnvironment(ALL_ENVIRONMENTS)}
          className={cn(
            "focus-ring inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-[11px] font-bold whitespace-nowrap transition-colors",
            activeId === ALL_ENVIRONMENTS
              ? "border border-accent-ring bg-accent-soft text-accent-ink shadow-[0_1px_4px_rgba(27,21,35,0.08)]"
              : "border border-transparent text-ink-soft hover:text-ink",
          )}
        >
          Tous
        </button>
      </div>

      <div className="flex min-w-0 items-center justify-end gap-1.5">
        {auto && !overridden ? (
          <span
            data-testid="env-auto-badge"
            className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-bold whitespace-nowrap text-emerald-800 dark:text-emerald-300"
          >
            <Clock className="size-3 shrink-0" strokeWidth={2.4} />
            Auto{nextLabel ? ` · ${nextLabel}` : ""}
          </span>
        ) : null}
        {auto && overridden ? (
          <button
            type="button"
            data-testid="env-override-badge"
            onClick={resumeEnvironmentSchedule}
            title="Revenir à l'environnement prévu par le planning"
            className="focus-ring inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/14 px-2 py-0.5 text-[10px] font-bold whitespace-nowrap text-amber-800 transition-colors hover:bg-amber-500/20 dark:text-amber-300"
          >
            <RotateCcw className="size-3 shrink-0" strokeWidth={2.4} />
            Manuel{nextLabel ? ` · ${nextLabel}` : ""}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Pilule compacte dans l'en-tête (Mobile — proposition 1) : masquée tant que
 * les environnements ne sont pas activés.
 */
export function MobileEnvironmentPill({ className }: { className?: string }) {
  const {
    environments,
    resolvedEnvironment,
    selectEnvironment,
    resumeEnvironmentSchedule,
  } = usePrefs();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!environments.enabled || environments.items.length === 0) return null;

  const { id: activeId, env, auto, overridden, nextTransitionAt } = resolvedEnvironment;
  const style = env ? environmentToneStyle(env.tone) : null;
  const label = env ? env.name : "Tous";
  const nextLabel = nextTransitionAt !== null ? formatTransitionTime(nextTransitionAt) : null;

  return (
    <div ref={rootRef} className={cn("relative shrink-0", className)}>
      <button
        type="button"
        data-testid="mobile-environment-pill"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Environnement : ${label}`}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "focus-ring inline-flex min-h-9 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-bold transition-colors",
          style ? style.chip : "border-accent-ring bg-accent-soft text-accent-ink",
        )}
      >
        <span
          aria-hidden
          className={cn("size-2 shrink-0 rounded-full", style ? style.dot : "bg-accent")}
        />
        <span className="max-w-[92px] truncate">{label}</span>
        <ChevronDown
          className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")}
          strokeWidth={2.5}
        />
      </button>

      {open ? (
        <div
          role="menu"
          aria-label="Choisir un environnement"
          className="absolute right-0 z-40 mt-1.5 w-52 rounded-2xl border border-line bg-surface p-1.5 shadow-[0_18px_38px_-14px_rgba(27,21,35,0.28)]"
        >
          {environments.items.map((item) => {
            const active = activeId === item.id;
            const itemStyle = environmentToneStyle(item.tone);
            return (
              <button
                key={item.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  selectEnvironment(item.id);
                  setOpen(false);
                }}
                className={cn(
                  "flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] font-bold transition-colors",
                  active ? cn(itemStyle.activeBg, itemStyle.activeText) : "text-ink hover:bg-surface-2",
                )}
              >
                <span aria-hidden className={cn("size-2 shrink-0 rounded-full", itemStyle.dot)} />
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                {active ? <Check className="size-3.5 shrink-0" strokeWidth={2.8} /> : null}
              </button>
            );
          })}

          <button
            type="button"
            role="menuitemradio"
            aria-checked={activeId === ALL_ENVIRONMENTS}
            onClick={() => {
              selectEnvironment(ALL_ENVIRONMENTS);
              setOpen(false);
            }}
            className={cn(
              "mt-0.5 flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] font-bold transition-colors",
              activeId === ALL_ENVIRONMENTS
                ? "bg-accent-soft text-accent-ink"
                : "text-ink-soft hover:bg-surface-2 hover:text-ink",
            )}
          >
            <Layers className="size-3.5 shrink-0" strokeWidth={2.2} />
            <span className="min-w-0 flex-1 truncate">Tous</span>
            {activeId === ALL_ENVIRONMENTS ? (
              <Check className="size-3.5 shrink-0" strokeWidth={2.8} />
            ) : null}
          </button>

          {auto ? (
            <div className="mt-1.5 border-t border-line pt-1.5 px-2 pb-0.5">
              {overridden ? (
                <button
                  type="button"
                  onClick={() => {
                    resumeEnvironmentSchedule();
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-1.5 rounded-lg py-1 text-[11px] font-bold text-amber-800 hover:underline dark:text-amber-300"
                >
                  <RotateCcw className="size-3 shrink-0" strokeWidth={2.4} />
                  Reprendre auto{nextLabel ? ` (${nextLabel})` : ""}
                </button>
              ) : (
                <p className="flex items-center gap-1.5 text-[10.5px] font-semibold text-ink-muted">
                  <Clock className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" strokeWidth={2.4} />
                  Bascule auto{nextLabel ? ` · ${nextLabel}` : ""}
                </p>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
