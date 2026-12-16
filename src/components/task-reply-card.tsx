import { Check, ChevronRight, CornerUpLeft, ListChecks, Sparkles, UserPlus, X } from "lucide-react";
import { columnLabelFor } from "@/lib/kanban";
import { usePrefs } from "@/lib/prefs";
import type { TaskReplyUpdate } from "@/lib/task-reply-updates";
import { stateMeta, type Task, type TaskState } from "@/lib/tasks";
import { cn } from "@/lib/utils";

/**
 * Pilule compacte indiquant dans l'en-tête d'un mail le statut actuel de la
 * tâche de planification qui lui est liée (ex. « Planif · En cours », « Planif · Fait »).
 */
export function TaskStatusPill({
  task,
  onClick,
  className,
}: {
  task: Task;
  onClick?: () => void;
  className?: string;
}) {
  const { kanban } = usePrefs();
  const meta = stateMeta(task.state);
  const label = columnLabelFor(kanban, task.state);
  const content = (
    <>
      <ListChecks className="size-3 shrink-0" strokeWidth={2.4} />
      <span className={cn("size-1.5 shrink-0 rounded-full", meta.dot)} aria-hidden />
      <span className="truncate">
        Planif · {label}
        {task.assignee ? ` · ${task.assignee}` : ""}
      </span>
    </>
  );

  const classes = cn(
    "inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] leading-none font-bold transition-colors",
    meta.chip,
    onClick && "focus-ring cursor-pointer hover:brightness-95 dark:hover:brightness-110",
    className,
  );

  if (onClick) {
    return (
      <button
        type="button"
        data-testid="mail-task-status-pill"
        onClick={onClick}
        title={`Tâche liée : ${task.title} (${label})`}
        className={classes}
      >
        {content}
      </button>
    );
  }

  return (
    <span
      data-testid="mail-task-status-pill"
      title={`Tâche liée : ${task.title} (${label})`}
      className={classes}
    >
      {content}
    </span>
  );
}

/**
 * Carte de proposition manuelle en 1 clic lorsqu'une réponse par mail a eu lieu
 * après la création d'une tâche liée. Utilisée dans le lecteur de mail (PC/mobile)
 * et dans la fiche détail d'une tâche (PC/mobile).
 */
export function TaskReplyCard({
  task,
  update,
  variant = "desktop",
  showTaskTitle = false,
  onApplyState,
  onApplyAssignee,
  onDismiss,
  onOpenMail,
  className,
}: {
  task: Task;
  update: TaskReplyUpdate;
  variant?: "desktop" | "mobile";
  /** Affiche le titre de la tâche (utile dans le lecteur de mail). */
  showTaskTitle?: boolean;
  onApplyState: (state: TaskState) => void;
  onApplyAssignee?: (assignee: string) => void;
  onDismiss: () => void;
  onOpenMail?: () => void;
  className?: string;
}) {
  const { kanban } = usePrefs();
  const mobile = variant === "mobile";
  const btnHeight = mobile ? "min-h-11 px-3.5 py-2 text-[12.5px]" : "min-h-9 px-3 py-1.5 text-[12px]";

  return (
    <section
      data-testid="task-reply-card"
      data-task-id={task.id}
      aria-label="Actualisation suggérée de la planification"
      className={cn(
        "space-y-3 rounded-2xl border p-3.5 transition-colors sm:p-4",
        mobile ? "border-line bg-surface pb-1 sm:pb-1" : "border-accent-ring/55 bg-accent-soft/35",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden
          className={cn("mt-0.5 grid size-7 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent-ink", mobile && "hidden")}
        >
          {update.aiRefined ? (
            <Sparkles className="size-3.5" strokeWidth={2.4} />
          ) : (
            <CornerUpLeft className="size-3.5" strokeWidth={2.4} />
          )}
        </span>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={mobile ? "text-[13px] font-bold text-ink" : "inline-flex items-center rounded-full bg-surface px-2 py-0.5 text-[10.5px] leading-tight font-extrabold text-accent-ink shadow-[0_1px_2px_rgba(0,0,0,0.04)]"}>
              {update.badgeLabel}
            </span>
            {update.replyTime ? (
              <span className="text-[11px] font-semibold text-ink-muted tabular-nums">
                {update.replyTime}
              </span>
            ) : null}
            {update.aiRefined ? (
              <span className="inline-flex items-center gap-1 text-[10.5px] font-bold text-accent-ink/85">
                <Sparkles className="size-3" strokeWidth={2.2} />
                Suggestion IA
              </span>
            ) : null}
          </div>

          {showTaskTitle ? (
            <p className="break-words text-[12.5px] leading-snug font-extrabold text-ink">
              Tâche : {task.title}
            </p>
          ) : null}

          <p className="break-words text-[12.5px] leading-relaxed font-medium text-ink-soft">
            {mobile && showTaskTitle && !update.aiRefined ? "Mettre à jour le statut de la tâche ?" : update.reason}
          </p>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Ignorer cette proposition"
          title="Ignorer pour cette réponse"
          className={cn(
            "focus-ring grid shrink-0 place-items-center rounded-xl text-ink-muted transition-colors hover:bg-surface/80 hover:text-ink",
            mobile ? "size-11 -mr-1.5 -mt-1.5" : "size-8 -mr-1 -mt-1",
          )}
        >
          <X className="size-4" strokeWidth={2.2} />
        </button>
      </div>

      {update.replyPreview && !showTaskTitle ? (
        <p className="line-clamp-2 break-words rounded-xl border border-line/70 bg-surface/85 px-3 py-2 text-[12px] leading-relaxed text-ink-muted">
          « {update.replyPreview} »
        </p>
      ) : null}

      <div className={mobile ? "flex flex-col" : "flex flex-wrap items-center gap-2 pt-0.5"}>
        {update.suggestedStates.map((targetState, index) => {
          const isPrimary = index === 0;
          const label = columnLabelFor(kanban, targetState);
          if (mobile) {
            return (
              <button
                key={targetState}
                type="button"
                data-testid={isPrimary ? "task-reply-apply-primary" : `task-reply-apply-${targetState}`}
                onClick={() => onApplyState(targetState)}
                className="focus-row flex min-h-11 items-center gap-2.5 border-t border-line py-2 text-left text-[13px] font-semibold text-ink active:bg-surface-2"
              >
                <span className={cn("size-2 shrink-0 rounded-full", stateMeta(targetState).dot)} />
                <span className="min-w-0 break-words">{label}</span>
                <ChevronRight className="ml-auto size-4 shrink-0 text-ink-muted" />
              </button>
            );
          }
          return (
            <button
              key={targetState}
              type="button"
              data-testid={isPrimary ? "task-reply-apply-primary" : `task-reply-apply-${targetState}`}
              onClick={() => onApplyState(targetState)}
              className={cn(
                "focus-ring inline-flex items-center gap-1.5 rounded-xl font-bold transition-all",
                btnHeight,
                isPrimary
                  ? "bg-accent text-accent-contrast shadow-[0_8px_20px_-10px_var(--accent)] hover:brightness-105"
                  : "border border-line bg-surface text-ink-soft hover:border-accent-ring hover:text-ink",
              )}
            >
              {isPrimary ? (
                update.aiRefined ? (
                  <Sparkles className="size-3.5 shrink-0" strokeWidth={2.4} />
                ) : (
                  <Check className="size-3.5 shrink-0" strokeWidth={2.8} />
                )
              ) : null}
              <span>Passer en {label}</span>
            </button>
          );
        })}

        {update.suggestAssignee && onApplyAssignee ? (
          <button
            type="button"
            data-testid="task-reply-assign-colleague"
            onClick={() => onApplyAssignee(update.suggestAssignee!)}
            className={cn(
              "focus-ring inline-flex items-center gap-1.5 rounded-xl border border-line bg-surface font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-ink",
              btnHeight,
            )}
          >
            <UserPlus className="size-3.5 shrink-0" strokeWidth={2.2} />
            <span>Assigner à {update.suggestAssignee}</span>
          </button>
        ) : null}

        {onOpenMail ? (
          <button
            type="button"
            onClick={onOpenMail}
            className={cn(
              "focus-ring inline-flex items-center gap-1.5 rounded-xl font-semibold text-ink-muted transition-colors hover:bg-surface/80 hover:text-ink",
              btnHeight,
            )}
          >
            <span>Voir le fil</span>
          </button>
        ) : null}
      </div>
    </section>
  );
}
