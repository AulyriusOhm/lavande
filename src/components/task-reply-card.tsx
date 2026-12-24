import { Check, ChevronDown, ChevronRight, CornerUpLeft, ListChecks, Sparkles, UserPlus, X } from "lucide-react";
import { ReaderActionMenu, type ReaderMenuAction } from "@/desktop/reader-action-menu";
import { columnLabelFor } from "@/lib/kanban";
import { usePrefs } from "@/lib/prefs";
import type { TaskReplyUpdate } from "@/lib/task-reply-updates";
import { stateMeta, type Task, type TaskState } from "@/lib/tasks";
import { cn } from "@/lib/utils";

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
  variant?: "desktop" | "mobile" | "reader" | "reader-menu";
  showTaskTitle?: boolean;
  onApplyState: (state: TaskState) => void;
  onApplyAssignee?: (assignee: string) => void;
  onDismiss: () => void;
  onOpenMail?: () => void;
  className?: string;
}) {
  const { kanban } = usePrefs();
  if (variant === "reader" || variant === "reader-menu") {
    const status = columnLabelFor(kanban, task.state);
    const actions: ReaderMenuAction[] = update.suggestedStates.map((state, index) => {
      const label = columnLabelFor(kanban, state);
      return {
        label,
        accessibleLabel: `Changer le statut : ${label}`,
        testId: index === 0 ? "task-reply-apply-primary" : `task-reply-apply-${state}`,
        run: () => onApplyState(state),
      };
    });
    const assignee = update.suggestAssignee;
    if (assignee && onApplyAssignee) {
      actions.push({
        label: `Assigner à ${assignee}`,
        testId: "task-reply-assign-colleague",
        run: () => onApplyAssignee(assignee),
      });
    }
    const inline = variant === "reader";
    const dismiss = (
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Ignorer cette proposition"
        title="Ignorer pour cette réponse"
        className="focus-ring grid size-8 shrink-0 place-items-center rounded-lg text-ink-muted hover:bg-surface-2 hover:text-ink"
      >
        <X className="size-4" />
      </button>
    );
    return (
      <section
        data-testid="task-reply-card"
        data-task-id={task.id}
        aria-label="Actualisation suggérée de la planification"
        className={cn(
          inline
            ? "mt-3 space-y-2 rounded-xl border border-accent-ring/60 bg-accent-soft px-3 py-2.5"
            : "flex items-center gap-3 border-b border-line px-1 py-3.5",
          className,
        )}
      >
        {inline ? (
          <>
            <p className="text-[12px] font-bold text-accent-ink [overflow-wrap:anywhere]">Tâche liée · {task.title}</p>
            {update.aiRefined && <p className="text-xs text-ink-soft">Suggestion IA · {update.reason}</p>}
            <div role="group" aria-label="Changer le statut" className="flex flex-wrap items-center gap-1.5">
              <span className="mr-auto text-[11.5px] text-ink-soft">Changer le statut</span>
              {actions.map((action) => (
                <button
                  key={action.testId}
                  type="button"
                  data-testid={action.testId}
                  aria-label={action.accessibleLabel}
                  onClick={action.run}
                  className="focus-ring min-h-7 rounded-lg border border-line bg-surface px-2.5 text-xs font-bold text-accent-ink [overflow-wrap:anywhere] hover:border-accent-ring"
                >
                  {action.label}
                </button>
              ))}
              {dismiss}
            </div>
          </>
        ) : (
          <>
            <ListChecks className="size-4 shrink-0 text-accent-ink" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-bold text-ink" title={task.title}>{task.title}</p>
              <p className="truncate text-[11.5px] text-ink-muted">
                {update.badgeLabel}{update.replyTime && ` · ${update.replyTime}`}{update.aiRefined && " · Suggestion IA"}
              </p>
            </div>
            <ReaderActionMenu
              label={`Changer le statut : ${status}`}
              title="Changer le statut"
              actions={actions}
              description={
                <div className="px-2.5 py-1.5 text-xs text-ink-muted">
                  <p className="font-bold text-ink">Changer le statut</p>
                  {update.reason}
                </div>
              }
              className="h-9 max-w-48 gap-2 rounded-lg bg-accent-soft px-3 text-xs font-bold text-accent-ink"
            >
              <span className="truncate">{status}</span>
              <ChevronDown className="size-3 shrink-0" />
            </ReaderActionMenu>
            {dismiss}
          </>
        )}
      </section>
    );
  }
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
        {!mobile && <span className="text-xs font-semibold text-ink-muted">Changer le statut</span>}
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
              aria-label={`Changer le statut : ${label}`}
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
              <span>{label}</span>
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
