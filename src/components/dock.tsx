import { memo } from "react";
import { CalendarDays, CalendarPlus, ListChecks, Mail, Plus, Settings, SquarePen } from "lucide-react";
import { haptic } from "@/lib/haptics";
import { isNativeShell } from "@/lib/native";
import { usePrefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";

export const TABS = [
  { id: "inbox", label: "Boîte", title: "Courrier", icon: Mail },
  { id: "calendar", label: "Agenda", title: "Agenda", icon: CalendarDays },
  { id: "planning", label: "Planif.", title: "Planification", icon: ListChecks },
  { id: "settings", label: "Réglages", title: "Réglages", icon: Settings },
] as const;

export type TabId = (typeof TABS)[number]["id"];

export function enabledTabs(calendarEnabled: boolean, planningEnabled: boolean) {
  return TABS.filter(
    ({ id }) => (id !== "calendar" || calendarEnabled) && (id !== "planning" || planningEnabled),
  );
}

export const Dock = memo(function Dock({
  active,
  onChange,
  onCompose,
  onNewTask,
  onNewEvent,
  readOnly = false,
}: {
  active: TabId;
  onChange: (id: TabId) => void;
  onCompose: () => void;
  onNewTask: () => void;
  onNewEvent: () => void;
  readOnly?: boolean;
}) {
  const { calendarEnabled, planningEnabled } = usePrefs();
  const tabs = enabledTabs(calendarEnabled, planningEnabled);
  const fab = {
    inbox: { icon: SquarePen, label: "Nouveau message", run: onCompose },
    planning: { icon: Plus, label: "Nouvelle tâche", run: onNewTask },
    calendar: { icon: CalendarPlus, label: "Nouveau rendez-vous", run: onNewEvent },
    settings: null,
  }[active];

  return (
    <div className="relative z-20 shrink-0 bg-surface pb-[max(0px,env(safe-area-inset-bottom,0px)_-_var(--safe-bottom))]">
      <nav aria-label="Navigation principale" className="flex h-[68px] justify-center border-t border-line">
        <div className="flex w-full max-w-[520px]">
          {tabs.map(({ id, label, title, icon: Icon }) => {
            const isActive = active === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onChange(id)}
                aria-label={label}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "focus-row flex min-w-0 flex-1 flex-col items-center justify-center gap-[5px] text-[11px] leading-[15px]",
                  isActive ? "font-[750] text-accent dark:text-accent-ink" : "font-semibold text-ink-muted hover:text-ink-soft",
                )}
              >
                <Icon aria-hidden="true" className="size-[22px]" strokeWidth={isActive ? 2.2 : 1.8} />
                <span className="max-w-full truncate">{title}</span>
              </button>
            );
          })}
        </div>
      </nav>
      {!readOnly && fab && (
        <button
          type="button"
          aria-label={fab.label}
          onClick={() => {
            haptic("medium");
            fab.run();
          }}
          className={cn(
            "focus-ring absolute right-[19px] bottom-[calc(100%+18px)] grid size-[54px] place-items-center overflow-hidden rounded-[18px]",
            "bg-accent bg-linear-to-br from-white/15 to-transparent text-accent-contrast",
            !isNativeShell() &&
              "shadow-[0_5px_18px_color-mix(in_oklab,var(--accent)_36%,transparent)] motion-safe:transition-transform motion-safe:active:scale-90",
          )}
        >
          <fab.icon aria-hidden="true" className="size-[22px]" strokeWidth={1.9} />
        </button>
      )}
    </div>
  );
});
