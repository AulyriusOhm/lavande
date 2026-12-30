import { useState } from "react";
import { Mail } from "lucide-react";
import type { NewTaskDraft, Task, TaskState } from "@/lib/tasks";
import { TASK_STATES, dueToneFor, formatDueDate, isoEndOfWeek, isoToday } from "@/lib/tasks";
import { ALL_ENVIRONMENTS, environmentToneStyle } from "@/lib/environments";
import { columnLabelFor, visibleKanbanStates } from "@/lib/kanban";
import { primaryMyName } from "@/lib/team";
import { usePrefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { AssigneePicker } from "@/components/assignee-picker";
import { DChip, TextArea, TextInput } from "@/desktop/ui";

const ISO_DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const DESKTOP_LABEL = "block text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase";
const MOBILE_LABEL = "block text-[10px] font-bold tracking-[0.14em] text-ink-muted uppercase";
const DESKTOP_INPUT_CLASS =
  "focus-ring h-10 w-full rounded-[14px] border border-line bg-surface px-3.5 text-[13px] font-semibold text-ink placeholder:font-medium placeholder:text-ink-muted";

export function LinkedMailBanner({
  mailFrom,
  mailSubject,
  variant = "mobile",
  className,
}: {
  mailFrom?: string;
  mailSubject?: string;
  variant?: "desktop" | "mobile";
  className?: string;
}) {
  const desktop = variant === "desktop";
  return (
    <div
      className={cn(
        "flex items-start border border-accent-ring/50 px-3 py-2",
        desktop
          ? "gap-2.5 rounded-[16px] bg-accent-soft/45"
          : "gap-2 rounded-2xl bg-accent-soft/50",
        className,
      )}
    >
      <Mail className="mt-0.5 size-3.5 shrink-0 text-accent-ink" strokeWidth={2.4} />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="text-[10px] font-bold tracking-[0.14em] text-accent-ink uppercase">
          Mail lié
        </p>
        {mailFrom ? (
          <p className={cn("mt-0.5 truncate font-bold text-ink", desktop ? "text-[12px]" : "text-[11.5px]")}>
            {mailFrom}
          </p>
        ) : null}
        {mailSubject ? (
          <p className={cn("truncate font-medium text-ink-soft", desktop ? "text-[11.5px]" : "text-[11px]")}>
            {mailSubject}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function useNewTaskForm({
  variant,
  draft,
  onCreate,
}: {
  variant: "desktop" | "mobile";
  draft?: NewTaskDraft;
  onCreate: (task: Task) => void;
}) {
  const prefs = usePrefs();
  const { environments, resolvedEnvironment, kanban } = prefs;
  const desktop = variant === "desktop";
  const initialDue = draft?.dueDate && ISO_DAY.test(draft.dueDate)
    ? draft.dueDate
    : desktop && !draft
      ? isoToday(1)
      : isoToday(0);
  const initialEnv =
    draft?.environment ??
    (environments.enabled && resolvedEnvironment.id !== ALL_ENVIRONMENTS
      ? resolvedEnvironment.id
      : "");
  const initialAssignee =
    draft?.assignee ?? (kanban.defaultAssignee === "me" ? (primaryMyName(prefs) ?? "") : "");

  const [title, setTitle] = useState(draft?.title ?? "");
  const [description, setDescription] = useState(draft?.description ?? "");
  const [state, setState] = useState<TaskState>(kanban.defaultState);
  const [dueDate, setDueDate] = useState(initialDue);
  const [assignee, setAssignee] = useState(initialAssignee);
  const [environment, setEnvironment] = useState(initialEnv);

  const valid = title.trim().length > 0;
  const submit = () => {
    if (!valid) return;
    onCreate({
      id: `${desktop ? "t" : "n"}-${Date.now()}`,
      title: title.trim(),
      meta: draft?.mailFrom ? `mail · ${draft.mailFrom}` : "manuel",
      state,
      due: dueDate ? formatDueDate(dueDate) : "sans échéance",
      dueTone: dueDate ? dueToneFor(dueDate) : "none",
      dueDate: dueDate || undefined,
      description: description.trim() || undefined,
      assignee: assignee.trim() || undefined,
      ...(environments.enabled && environment ? { environment } : {}),
      ...(draft?.mailId ? { mailId: draft.mailId } : {}),
    });
  };

  return {
    environments,
    kanban,
    title,
    setTitle,
    description,
    setDescription,
    state,
    setState,
    dueDate,
    setDueDate,
    assignee,
    setAssignee,
    environment,
    setEnvironment,
    valid,
    submit,
  };
}

export function NewTaskFormFields({
  variant,
  draft,
  form,
}: {
  variant: "desktop" | "mobile";
  draft?: NewTaskDraft;
  form: ReturnType<typeof useNewTaskForm>;
}) {
  const desktop = variant === "desktop";
  const labelCls = desktop ? DESKTOP_LABEL : MOBILE_LABEL;
  const idPrefix = desktop ? "new-task" : "task";
  const {
    environments,
    kanban,
    title,
    setTitle,
    description,
    setDescription,
    state,
    setState,
    dueDate,
    setDueDate,
    assignee,
    setAssignee,
    environment,
    setEnvironment,
    submit,
  } = form;

  const mobilePill = (active: boolean) =>
    cn(
      "inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] font-bold transition-all",
      active
        ? "bg-accent text-accent-contrast shadow-[0_6px_16px_-8px_var(--accent)]"
        : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
    );

  const states = desktop ? visibleKanbanStates(kanban) : TASK_STATES;
  const dueShortcuts = desktop
    ? [
        { label: "Aujourd'hui", value: isoToday() },
        { label: "Demain", value: isoToday(1) },
        { label: "Sans échéance", value: "" },
      ]
    : [
        { label: "Aujourd'hui", value: isoToday(0) },
        { label: "Demain", value: isoToday(1) },
        { label: "Cette semaine", value: isoEndOfWeek() },
        { label: "Sans échéance", value: "" },
      ];

  const descriptionField = (
    <>
      <label className={cn(labelCls, desktop ? "mt-4" : "mt-3")} htmlFor={`${idPrefix}-description`}>
        Description
      </label>
      {desktop ? (
        <TextArea
          id={`${idPrefix}-description`}
          className="mt-1.5 block h-[58px] sm:h-20"
          value={description}
          placeholder="Contexte, liens, pièces jointes…"
          onChange={(event) => setDescription(event.target.value)}
        />
      ) : (
        <textarea
          id={`${idPrefix}-description`}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="Description, contexte, liens…"
          className="mt-1.5 h-24 w-full resize-none rounded-2xl border border-line bg-surface px-3.5 py-3 text-[12.5px] leading-relaxed font-medium text-ink outline-none placeholder:text-ink-soft focus:border-accent-ring"
        />
      )}
    </>
  );

  return (
    <>
      {draft?.mailId ? (
        <LinkedMailBanner
          variant={variant}
          mailFrom={draft.mailFrom}
          mailSubject={draft.mailSubject}
          className={desktop ? "mt-3" : "mb-3"}
        />
      ) : null}

      <label className={cn(labelCls, desktop && "mt-3")} htmlFor={`${idPrefix}-title`}>
        Intitulé
      </label>
      {desktop ? (
        <TextInput
          id={`${idPrefix}-title`}
          data-initial-focus
          className="mt-1.5"
          value={title}
          placeholder="Relancer Marc pour les accès serveur"
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            // Ne pas activer aussi la carte qui reçoit le focus après la création.
            event.preventDefault();
            submit();
          }}
        />
      ) : (
        <input
          id={`${idPrefix}-title`}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Intitulé de la tâche"
          data-initial-focus
          className="mt-1.5 w-full rounded-2xl border border-line bg-surface px-3.5 py-3 text-[14px] font-bold tracking-tight text-ink outline-none placeholder:font-semibold placeholder:text-ink-soft focus:border-accent-ring"
        />
      )}

      {!desktop ? descriptionField : null}

      {desktop ? (
        <>
          <label className={cn(labelCls, "mt-4")} htmlFor={`${idPrefix}-due`}>
            Échéance
          </label>
          <div className="mt-1.5 flex items-center gap-2">
            <TextInput
              id={`${idPrefix}-due`}
              type="date"
              className="min-w-0 flex-1"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
            />
            <span className="shrink-0 rounded-full bg-surface-2 px-2.5 py-1 text-[10.5px] font-bold text-ink-soft">
              {dueDate ? formatDueDate(dueDate) : "sans échéance"}
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {dueShortcuts.map((shortcut) => (
              <DChip
                key={shortcut.label}
                active={dueDate === shortcut.value}
                onClick={() => setDueDate(shortcut.value)}
              >
                {shortcut.label}
              </DChip>
            ))}
          </div>
        </>
      ) : (
        <>
          <p className={cn(labelCls, "mt-4 mb-2")}>Échéance</p>
          <div className="flex flex-wrap gap-1.5">
            {dueShortcuts.map((shortcut) => (
              <button
                key={shortcut.label}
                type="button"
                aria-pressed={dueDate === shortcut.value}
                onClick={() => setDueDate(shortcut.value)}
                className={cn("focus-ring", mobilePill(dueDate === shortcut.value))}
              >
                {shortcut.label}
              </button>
            ))}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <label className="text-[10.5px] font-semibold text-ink-muted" htmlFor={`${idPrefix}-due`}>
              Choisir une date
            </label>
            <input
              id={`${idPrefix}-due`}
              type="date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              className="rounded-2xl border border-line bg-surface px-2.5 py-2 text-[12px] font-bold text-ink outline-none focus:border-accent-ring"
            />
          </div>
          <p className="mt-1.5 text-[10.5px] font-semibold text-ink-muted">
            {dueDate ? `Échéance retenue : ${formatDueDate(dueDate)}` : "Aucune échéance"}
          </p>
        </>
      )}

      <label className={cn(labelCls, "mt-4")} htmlFor={`${idPrefix}-assignee`}>
        Assignée à
      </label>
      <AssigneePicker
        id={`${idPrefix}-assignee`}
        listId={`${idPrefix}-team-members`}
        variant={variant}
        value={assignee}
        onChange={setAssignee}
        inputClassName={
          desktop
            ? cn(DESKTOP_INPUT_CLASS, "mt-1.5")
            : "mt-1.5 w-full rounded-2xl border border-line bg-surface px-3.5 py-3 text-[13px] font-bold tracking-tight text-ink outline-none placeholder:font-semibold placeholder:text-ink-soft focus:border-accent-ring"
        }
      />

      <p className={cn(labelCls, desktop ? "mt-4" : "mt-4 mb-2")}>État</p>
      <div
        className={
          desktop
            ? "mt-1.5 flex flex-wrap gap-1 max-sm:max-w-[320px] sm:gap-1.5"
            : "flex flex-wrap gap-1.5 pb-4"
        }
      >
        {states.map((entry) => {
          const active = entry.id === state;
          const dot = (
            <span className={cn("size-1.5 rounded-full", active ? "bg-accent-contrast/80" : entry.dot)} />
          );
          return desktop ? (
            <DChip
              key={entry.id}
              active={active}
              className="max-w-full max-sm:h-7 max-sm:px-2"
              onClick={() => setState(entry.id)}
            >
              {dot}
              <span className="truncate">{columnLabelFor(kanban, entry.id)}</span>
            </DChip>
          ) : (
            <button
              key={entry.id}
              type="button"
              aria-pressed={active}
              onClick={() => setState(entry.id)}
              className={mobilePill(active)}
            >
              {dot}
              {columnLabelFor(kanban, entry.id)}
            </button>
          );
        })}
      </div>

      {environments.enabled ? (
        <>
          <p className={cn(labelCls, desktop ? "mt-4" : "mt-2 mb-2")}>Environnement</p>
          <div className={desktop ? "mt-1.5 flex flex-wrap gap-1.5" : "flex flex-wrap gap-1.5 pb-4"}>
            {desktop ? (
              <DChip active={!environment} onClick={() => setEnvironment("")}>
                Commun
              </DChip>
            ) : (
              <button
                type="button"
                aria-pressed={!environment}
                onClick={() => setEnvironment("")}
                className={mobilePill(!environment)}
              >
                Commun
              </button>
            )}
            {environments.items.map((env) => {
              const active = environment === env.id;
              const style = environmentToneStyle(env.tone);
              const dot = (
                <span className={cn("size-1.5 rounded-full", active ? "bg-accent-contrast/80" : style.dot)} />
              );
              return desktop ? (
                <DChip
                  key={env.id}
                  active={active}
                  className="max-w-full"
                  onClick={() => setEnvironment(env.id)}
                >
                  {dot}
                  <span className="truncate">{env.name}</span>
                </DChip>
              ) : (
                <button
                  key={env.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setEnvironment(env.id)}
                  className={mobilePill(active)}
                >
                  {dot}
                  {env.name}
                </button>
              );
            })}
          </div>
        </>
      ) : null}

      {desktop ? descriptionField : null}
    </>
  );
}
