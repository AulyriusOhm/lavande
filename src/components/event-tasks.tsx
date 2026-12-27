import { useCallback, useLayoutEffect, useRef } from "react";
import { clampIsoDay, type CalendarEvent } from "@/lib/calendar";
import { addDaysISO } from "@/lib/calendar-views";
import { demoReadOnly } from "@/lib/demo-mode";
import { ALL_ENVIRONMENTS } from "@/lib/environments";
import { usePlanning } from "@/lib/planning-store";
import { usePrefs } from "@/lib/prefs";
import { suggestionId } from "@/lib/sync/merge";
import { dueToneFor, formatDueDate, isoToday, sortTasks, type Task } from "@/lib/tasks";

const FOLLOW = { key: "follow", label: "Faire le suivi", offset: 1 } as const;
const ACTIONS = [{ key: "prepare", label: "Préparer", offset: -1 }, FOLLOW] as const;

function workingDay(date: string, offset: number) {
  let day = addDaysISO(date, offset);
  while ([0, 6].includes(new Date(`${day}T12:00:00`).getDay())) day = addDaysISO(day, offset);
  return day;
}

function eventTask(event: CalendarEvent, action: typeof ACTIONS[number], environment?: string): Task {
  const target = workingDay(event.date, action.offset);
  const today = isoToday();
  const dueDate = target < today ? today : target;
  return {
    id: `event-task:${suggestionId(event.id, action.key)}`,
    title: `${action.label} : ${event.title}`,
    state: "todo",
    meta: `agenda · ${event.date}${event.start ? ` · ${event.start}` : ""}`,
    dueDate,
    due: formatDueDate(dueDate),
    dueTone: dueToneFor(dueDate),
    ...(event.mailId ? { mailId: event.mailId } : {}),
    ...(environment ? { environment } : {}),
  };
}

function useEventTasks() {
  const { tasks, setTasks } = usePlanning();
  const { planningEnabled, environments, resolvedEnvironment } = usePrefs();
  const environment = environments.enabled && resolvedEnvironment.id !== ALL_ENVIRONMENTS
    ? resolvedEnvironment.id : undefined;
  const enabled = planningEnabled && !demoReadOnly;
  function add(task: Task) {
    if (!enabled) return;
    setTasks((current) => current.some((item) => item.id === task.id) ? current : sortTasks([task, ...current]));
  }
  return { tasks, add, environment, enabled };
}

export function useEventFollowUp(notify: (message: string) => void) {
  const { createEventConfirmed } = usePlanning();
  const { enabled, environment, add } = useEventTasks();
  const generation = useRef(0);
  const cancel = useCallback(() => { generation.current += 1; }, []);
  useLayoutEffect(() => cancel, [cancel, enabled]);

  async function save(event: CalendarEvent | (() => Promise<CalendarEvent>)) {
    const request = ++generation.current;
    let saved: CalendarEvent;
    try {
      if (typeof event === "function") saved = await event();
      else {
        await createEventConfirmed(event);
        saved = event;
      }
    } catch (error) {
      if (request !== generation.current) return false;
      throw error;
    }
    if (request !== generation.current) return false;
    try {
      add(eventTask(saved, FOLLOW, environment));
      notify("Rendez-vous créé · suivi demandé");
    } catch {
      notify("Rendez-vous créé, mais suivi non enregistré. Réessayez depuis le rendez-vous.");
    }
    return true;
  }
  return { save: enabled ? save : undefined, cancel };
}

export function FollowUpOption({ checked, disabled, onChange }: {
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="mb-2 flex min-h-11 cursor-pointer items-center gap-2 text-[12px] font-semibold text-ink">
      <input type="checkbox" className="size-4 shrink-0 accent-accent" checked={checked} disabled={disabled}
        onChange={(event) => onChange(event.target.checked)} />
      Ajouter aussi une tâche de suivi liée au mail dans Planification (jour ouvré suivant, au plus tôt aujourd’hui)
    </label>
  );
}

export function EventTasks({ event }: { event: CalendarEvent }) {
  const { tasks, add, environment, enabled } = useEventTasks();
  if (!enabled || !event.id || clampIsoDay(event.date) !== event.date) return null;
  return (
    <section aria-label="Tâches du rendez-vous" className="mt-4 rounded-2xl border border-line bg-surface p-3">
      <p className="text-[12px] font-bold text-ink">Ajouter à Planification</p>
      <p className="mt-1 text-[11px] text-ink-muted">
        Tâches indépendantes{event.mailId ? ", liées au mail d’origine" : ""}. Aucun envoi.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {ACTIONS.map((action) => {
          const task = eventTask(event, action, environment);
          const existing = tasks.some((item) => item.id === task.id);
          if (!existing && action.offset < 0 && event.date < isoToday()) return null;
          return (
            <button
              key={action.key}
              type="button"
              disabled={existing}
              onClick={() => add(task)}
              className="min-h-11 rounded-xl bg-accent-soft px-3 text-[11.5px] font-bold text-accent-ink disabled:bg-surface-2 disabled:text-ink-muted"
            >
              {action.label} · {existing ? "déjà ajouté" : task.due}
            </button>
          );
        })}
      </div>
    </section>
  );
}
