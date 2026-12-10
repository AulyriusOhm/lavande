import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarPlus,
  Check,
  Clock,
  Copy,
  CornerUpLeft,
  ListTodo,
  Loader2,
  MapPin,
  SendHorizontal,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { AnchoredMenu, MenuItem, type MenuAction } from "@/components/anchored-menu";
import type { MailSelectionContext } from "@/components/mail-body";
import { Badge, DButton, DIconButton } from "@/desktop/ui";
import type { PreparedAction, SelectionAiPlan } from "@/lib/selection-actions";
import { dueToneFor, formatDueDate } from "@/lib/tasks";
import { useEscapeLayer } from "@/desktop/escape";
import { useBackLayer } from "@/lib/back";
import { cn } from "@/lib/utils";

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DUE_TONES = { late: "rose", soon: "amber", soft: "accent", none: "neutral" } as const;

const PROMPT_SUGGESTIONS = [
  "Réponds que je suis disponible et ajoute le RDV à l'agenda",
  "Ajoute une tâche de suivi dans la planification",
  "Prépare une réponse polie pour décliner",
];

/** Menu contextuel au clic droit sur une sélection de texte dans un mail. */
export function SelectionContextMenu({
  selection,
  readOnly,
  calendarEnabled,
  planningEnabled,
  onCopy,
  onAddCalendar,
  onAddTask,
  onOpenPrompt,
  onClose,
}: {
  selection: MailSelectionContext;
  readOnly: boolean;
  calendarEnabled: boolean;
  planningEnabled: boolean;
  onCopy: (text: string) => void;
  onAddCalendar: (text: string) => void;
  onAddTask: (text: string) => void;
  onOpenPrompt: (text: string) => void;
  onClose: () => void;
}) {
  const actions: MenuAction[] = [
    {
      label: "Copier",
      icon: Copy,
      run: () => onCopy(selection.text),
    },
  ];

  if (!readOnly) {
    if (calendarEnabled) {
      actions.push({
        label: "Ajouter à l'agenda (IA)",
        icon: CalendarPlus,
        run: () => onAddCalendar(selection.text),
      });
    }
    if (planningEnabled) {
      actions.push({
        label: "Ajouter à la planification (IA)",
        icon: ListTodo,
        run: () => onAddTask(selection.text),
      });
    }
    actions.push({
      label: "Demander à l'IA…",
      icon: Sparkles,
      run: () => onOpenPrompt(selection.text),
    });
  }

  return (
    <AnchoredMenu
      ancre={{ x: selection.x, y: selection.y }}
      onClose={onClose}
      label="Actions sur la sélection"
      width={264}
    >
      <div className="mb-1 border-b border-line px-2.5 py-1.5">
        <p className="truncate text-[11px] font-semibold text-ink-muted">
          « {selection.text.replace(/\s+/g, " ").slice(0, 72)}
          {selection.text.length > 72 ? "…" : ""} »
        </p>
      </div>
      {actions.map((action) => (
        <MenuItem key={action.label} action={action} compact onSelect={onClose} />
      ))}
    </AnchoredMenu>
  );
}

/** Barre de prompt rapide IA (avec extrait sélectionné optionnel). */
export function SelectionPromptBar({
  excerpt,
  busy,
  error,
  injectionWarning,
  onSubmit,
  onCancel,
  onClose,
}: {
  excerpt?: string;
  busy: boolean;
  error: string | null;
  injectionWarning?: boolean;
  onSubmit: (prompt: string) => void;
  onCancel: () => void;
  onClose: () => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [injectionConfirmed, setInjectionConfirmed] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEscapeLayer(true, onClose);
  useBackLayer(true, onClose);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = (raw?: string) => {
    const value = (raw ?? prompt).trim();
    if (!value || busy) return;
    if (injectionWarning && !injectionConfirmed) return;
    onSubmit(value);
  };

  return (
    <div
      role="region"
      aria-label="Prompt IA multi-actions"
      data-testid="selection-prompt-bar"
      className="border-b border-line bg-surface-2/85 px-5 py-3 backdrop-blur"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <Sparkles className="size-3.5 text-accent-ink" strokeWidth={2.5} />
            <span className="text-[11px] font-bold tracking-[0.14em] text-accent-ink uppercase">
              Assistant IA sur ce mail
            </span>
          </div>
          {excerpt ? (
            <p className="mt-1.5 line-clamp-2 rounded-lg border border-line bg-surface/80 px-2.5 py-1.5 text-[11.5px] font-medium text-ink-soft">
              « {excerpt} »
            </p>
          ) : null}
        </div>
        <DIconButton label="Fermer le prompt IA" onClick={onClose} className="size-7 max-sm:min-h-11 max-sm:min-w-11">
          <X className="size-3.5" />
        </DIconButton>
      </div>

      {injectionWarning && !injectionConfirmed ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2">
          <AlertTriangle className="size-3.5 shrink-0 text-amber-700 dark:text-amber-300" />
          <p className="min-w-0 flex-1 text-[11.5px] font-semibold text-ink">
            Ce mail présente un risque d'injection de prompt. Continuer quand même ?
          </p>
          <button
            type="button"
            onClick={() => setInjectionConfirmed(true)}
            className="focus-ring inline-flex h-7 items-center rounded-lg bg-amber-600 px-2.5 text-[11px] font-bold text-white transition-colors hover:bg-amber-700"
          >
            Autoriser pour ce mail
          </button>
        </div>
      ) : null}

      <div className="mt-2 flex items-end gap-2">
        <textarea
          ref={inputRef}
          rows={2}
          value={prompt}
          disabled={busy}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            } else if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
          placeholder="Ex. : réponds que je valide jeudi, ajoute une tâche pour envoyer le devis et mets le RDV à 14h dans l'agenda…"
          className="focus-ring min-h-[52px] flex-1 resize-none rounded-xl border border-line bg-surface px-3 py-2 text-[12.5px] font-medium text-ink placeholder:text-ink-muted/80 disabled:opacity-60"
        />
        {busy ? (
          <DButton variant="ghost" size="sm" onClick={onCancel} className="h-9 shrink-0">
            <Loader2 className="size-3.5 animate-spin" />
            Annuler
          </DButton>
        ) : (
          <button
            type="button"
            disabled={!prompt.trim() || (injectionWarning && !injectionConfirmed)}
            onClick={() => submit()}
            className="focus-ring inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-[12px] font-bold text-accent-contrast transition-colors hover:bg-accent-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            <SendHorizontal className="size-3.5" />
            Préparer
          </button>
        )}
      </div>

      {!prompt.trim() && !busy ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {PROMPT_SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              onClick={() => setPrompt(suggestion)}
              className="focus-ring rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-ink-soft transition-colors hover:border-accent-ring hover:text-ink"
            >
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-2 text-[11.5px] font-semibold text-red-600 dark:text-red-300">
          {error}
        </p>
      ) : (
        <p className="mt-2 flex items-center gap-1.5 text-[10.5px] font-semibold text-ink-muted">
          <ShieldCheck className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
          L'IA prépare uniquement des brouillons et éléments pré-remplis : rien n'est envoyé ni enregistré sans ta validation.
        </p>
      )}
    </div>
  );
}

/** Bandeau discret pendant une extraction IA mono-action (ex. clic droit → + Agenda IA). */
export function SelectionAiBusyBanner({
  label,
  onCancel,
}: {
  label: string;
  onCancel: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="selection-ai-busy"
      className="flex items-center gap-2.5 border-b border-accent-ring/40 bg-accent-soft/60 px-5 py-2"
    >
      <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-ink" />
      <p className="min-w-0 flex-1 truncate text-[12px] font-bold text-accent-ink">{label}</p>
      <button
        type="button"
        onClick={onCancel}
        className="focus-ring rounded-full px-2 py-0.5 text-[11px] font-bold text-ink-soft transition-colors hover:bg-surface hover:text-ink"
      >
        Annuler
      </button>
    </div>
  );
}

/** Carte récapitulative quand le LLM prépare plusieurs actions à valider. */
export function AiActionPlanPanel({
  plan,
  appliedIds,
  onApply,
  onDismissAction,
  onClose,
}: {
  plan: SelectionAiPlan;
  appliedIds: ReadonlySet<string>;
  onApply: (action: PreparedAction) => void;
  onDismissAction: (id: string) => void;
  onClose: () => void;
}) {
  useEscapeLayer(true, onClose);
  useBackLayer(true, onClose);

  return (
    <div
      role="region"
      aria-label="Actions préparées par l'IA"
      data-testid="ai-action-plan"
      className="border-b border-line bg-surface-2/80 px-5 py-3 backdrop-blur"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-[11px] font-bold tracking-[0.14em] text-accent-ink uppercase">
            <Sparkles className="size-3.5" strokeWidth={2.5} />
            Actions préparées ({plan.actions.length})
          </p>
          {plan.note ? (
            <p className="mt-1 text-[12px] leading-snug font-medium text-ink-soft">{plan.note}</p>
          ) : null}
        </div>
        <DIconButton label="Fermer les actions IA" onClick={onClose} className="size-7 max-sm:min-h-11 max-sm:min-w-11">
          <X className="size-3.5" />
        </DIconButton>
      </div>

      {plan.actions.length > 0 ? (
        <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {plan.actions.map((action) => {
            const done = appliedIds.has(action.id);
            return (
              <div
                key={action.id}
                data-testid={`ai-action-${action.kind}`}
                className={cn(
                  "flex flex-col justify-between rounded-2xl border bg-surface px-3 py-2.5",
                  done ? "border-emerald-500/35 bg-emerald-500/5" : "border-line",
                )}
              >
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-1.5">
                    {action.kind === "reply" ? (
                      <Badge tone="accent">
                        <CornerUpLeft className="size-3" />
                        {action.replyAll ? "Réponse à tous" : "Brouillon"}
                      </Badge>
                    ) : action.kind === "task" ? (
                      <Badge tone="amber">
                        <ListTodo className="size-3" />
                        Planification
                      </Badge>
                    ) : (
                      <Badge tone="sky">
                        <CalendarPlus className="size-3" />
                        Agenda
                      </Badge>
                    )}
                    <button
                      type="button"
                      onClick={() => onDismissAction(action.id)}
                      aria-label="Retirer cette proposition"
                      className="focus-ring grid size-6 place-items-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink"
                    >
                      <X className="size-3" />
                    </button>
                  </div>

                  {action.kind === "reply" ? (
                    <p className="mt-2 line-clamp-3 whitespace-pre-line text-[12px] leading-snug font-medium text-ink">
                      {action.body}
                    </p>
                  ) : null}

                  {action.kind === "task" ? (
                    <>
                      <p className="mt-2 text-[12.5px] leading-snug font-bold text-ink">
                        {action.draft.title}
                      </p>
                      {action.draft.description ? (
                        <p className="mt-1 line-clamp-2 text-[11.5px] font-medium text-ink-soft">
                          {action.draft.description}
                        </p>
                      ) : null}
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {action.draft.dueDate && ISO_DAY.test(action.draft.dueDate) ? (
                          <Badge tone={DUE_TONES[dueToneFor(action.draft.dueDate)]}>
                            <Clock className="size-3" />
                            {formatDueDate(action.draft.dueDate)}
                          </Badge>
                        ) : null}
                        {action.draft.assignee ? (
                          <span className="inline-flex items-center rounded-full bg-accent-soft px-2 py-0.5 text-[10.5px] font-bold text-accent-ink">
                            {action.draft.assignee}
                          </span>
                        ) : null}
                      </div>
                    </>
                  ) : null}

                  {action.kind === "calendar" ? (
                    <>
                      <p className="mt-2 text-[12.5px] leading-snug font-bold text-ink">
                        {action.draft.title}
                      </p>
                      <p className="mt-1 flex items-center gap-1 text-[11px] font-bold text-ink-muted tabular-nums">
                        <Clock className="size-3 shrink-0" />
                        <span>
                          {[
                            action.draft.date && ISO_DAY.test(action.draft.date)
                              ? formatDueDate(action.draft.date)
                              : action.draft.date,
                            [action.draft.start, action.draft.end].filter(Boolean).join(" → "),
                          ]
                            .filter(Boolean)
                            .join(" · ") || "Date à préciser"}
                        </span>
                      </p>
                      {action.draft.location ? (
                        <p className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-ink-muted">
                          <MapPin className="size-3 shrink-0" />
                          <span className="truncate">{action.draft.location}</span>
                        </p>
                      ) : null}
                      {action.draft.attendees?.length ? (
                        <p className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-ink-muted">
                          <Users className="size-3 shrink-0" />
                          <span className="truncate">{action.draft.attendees.join(", ")}</span>
                        </p>
                      ) : null}
                    </>
                  ) : null}
                </div>

                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <DButton
                    size="sm"
                    variant={done ? "ghost" : "soft"}
                    onClick={() => onApply(action)}
                    className="w-full justify-center"
                  >
                    {done ? <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" /> : null}
                    {action.kind === "reply"
                      ? done
                        ? "Rouvrir le brouillon"
                        : "Ouvrir le brouillon"
                      : action.kind === "task"
                        ? done
                          ? "Rouvrir la tâche"
                          : "Valider dans la planif"
                        : done
                          ? "Rouvrir le rendez-vous"
                          : "Valider dans l'agenda"}
                  </DButton>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      <p className="mt-2.5 flex items-center gap-1.5 text-[10.5px] font-semibold text-ink-muted">
        <ShieldCheck className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
        Aucune action n'est envoyée ni enregistrée automatiquement : chaque bouton ouvre le formulaire pré-rempli à valider.
      </p>
    </div>
  );
}
