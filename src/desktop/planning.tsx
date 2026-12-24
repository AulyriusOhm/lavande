import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  CornerUpLeft,
  Ellipsis,
  EyeOff,
  Columns3,
  ListChecks,
  Mail,
  Plus,
  Search,
  Sparkles,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import type { Mail as MailType } from "@/lib/mail";
import type { MailSuggestion, NewTaskDraft, Task, TaskState } from "@/lib/tasks";
export type { NewTaskDraft };
import {
  TASK_STATES,
  dueToneFor,
  formatDueDate,
  isoToday,
  sortTasks,
  stateMeta,
  taskFromSuggestion,
} from "@/lib/tasks";
import { capitalizeFirst } from "@/lib/calendar";
import { TaskReplyCard } from "@/components/task-reply-card";
import { useTaskReplyUpdates } from "@/lib/use-task-reply-updates";
import type { TaskReplyUpdate } from "@/lib/task-reply-updates";
import { insertAt } from "@/lib/draft";
import { useMailStore } from "@/lib/store";
import { usePlanning } from "@/lib/planning-store";
import { ALL_ENVIRONMENTS, environmentToneStyle } from "@/lib/environments";
import {
  columnLabelFor,
  columnWipLimit,
  visibleKanbanStates,
  type KanbanDensity,
  type KanbanSortMode,
} from "@/lib/kanban";
import { primaryMyName } from "@/lib/team";
import { usePrefs } from "@/lib/prefs";
import { sourceAccountLabel } from "@/lib/accounts";
import { useEscapeLayer } from "@/desktop/escape";
import { useFocusTrap } from "@/components/ui/modal-dialog";
import { cn } from "@/lib/utils";
import { Badge, DButton, DChip, DIconButton, PaneTitle, SectionLabel, TextArea, TextInput } from "@/desktop/ui";
import { SyncBadge } from "@/components/sync-badge";
import { DesktopEnvironmentBar } from "@/components/environment-bar";
import { AssigneePicker } from "@/components/assignee-picker";
import { BlurFade } from "@/components/ui/blur-fade";
import { Avatar } from "@/components/ui/primitives";
import { createTask } from "@/screens/new-task-sheet";

type Tone = "rose" | "amber" | "neutral";

const DUE_TONE: Record<Task["dueTone"], Tone> = {
  late: "rose",
  soon: "amber",
  soft: "neutral",
  none: "neutral",
};

const LABEL = "block text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase";
const FIELD = "mt-1.5";
const FILTER_CHIP =
  "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-bold transition-colors";

type Selection =
  | { kind: "task"; id: string }
  | { kind: "suggestion"; suggestion: MailSuggestion }
  | { kind: "local" }
  | null;
type QuickFilter = "all" | "late" | "mail";
type SortMode = KanbanSortMode;

const BOARD_MIN_HEIGHT = 260;
const SUGGESTIONS_HEIGHT = 110;

const DESKTOP_INPUT_CLASS =
  "focus-ring h-10 w-full rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted";

function matchesQuery(task: Task, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  if (task.title.toLowerCase().includes(needle)) return true;
  if (task.meta.toLowerCase().includes(needle)) return true;
  if (task.description?.toLowerCase().includes(needle)) return true;
  if (task.assignee?.toLowerCase().includes(needle)) return true;
  if (task.subtasks?.some((subtask) => subtask.title.toLowerCase().includes(needle))) return true;
  return false;
}

function orderColumnTasks(list: Task[], mode: SortMode): Task[] {
  if (mode === "auto") return list;
  const copy = [...list];
  if (mode === "title") {
    return copy.sort((a, b) => a.title.localeCompare(b.title, "fr"));
  }
  if (mode === "progress") {
    return copy.sort((a, b) => (b.progress ?? -1) - (a.progress ?? -1));
  }
  return copy.sort((a, b) => {
    const da = a.dueDate ?? "9999-12-31";
    const db = b.dueDate ?? "9999-12-31";
    return da.localeCompare(db) || a.title.localeCompare(b.title, "fr");
  });
}

export function DesktopPlanning({
  onNewTask,
  onOpenSync,
}: {
  onNewTask?: () => void;
  onOpenSync: () => void;
}) {
  const { tasks, setTasks, suggestions, addSuggestion, dismissSuggestion, notify, openMessage, accounts } =
    useMailStore();
  const prefs = usePrefs();
  const { environments, resolvedEnvironment, kanban } = prefs;
  const visibleStates = useMemo(() => visibleKanbanStates(kanban), [kanban]);
  const nextVisibleState = useMemo(() => {
    const map = new Map<TaskState, TaskState | null>();
    visibleStates.forEach((entry, idx) => {
      map.set(entry.id, visibleStates[idx + 1]?.id ?? null);
    });
    return map;
  }, [visibleStates]);
  const [selection, setSelection] = useState<Selection>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<TaskState | null>(null);
  const [assigneeFilter, setAssigneeFilter] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const { sync } = usePlanning();
  const controlsRef = useRef<HTMLDivElement>(null);
  const suggestionsRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(() => window.innerWidth < 1024);
  const [short, setShort] = useState(false);
  const [manualList, setManualList] = useState<boolean | null>(null);
  const listView = manualList ?? narrow;
  const [sortMode, setSortMode] = useState<SortMode>(kanban.defaultSort);
  const [manualSuggestions, setManualSuggestions] = useState<boolean | null>(null);
  const suggestionsOpen = manualSuggestions ?? (kanban.showSuggestions && !short);
  const [quickAddState, setQuickAddState] = useState<TaskState | null>(null);
  const [quickAddTitle, setQuickAddTitle] = useState("");
  const quickAddInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSortMode(kanban.defaultSort);
  }, [kanban.defaultSort]);

  useEffect(() => {
    setManualSuggestions(null);
  }, [kanban.showSuggestions]);

  useEffect(() => {
    const controls = controlsRef.current;
    const pane = controls?.parentElement;
    if (!controls || !pane || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setNarrow(pane.clientWidth < 1024);
      // Mesurer hors suggestions pour que leur repli ne déclenche pas leur réouverture.
      const fixedHeight = controls.scrollHeight - (suggestionsRef.current?.offsetHeight ?? 0);
      setShort(pane.clientHeight - fixedHeight < BOARD_MIN_HEIGHT + SUGGESTIONS_HEIGHT);
    });
    observer.observe(pane);
    observer.observe(controls);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (quickAddState) {
      quickAddInputRef.current?.focus();
    }
  }, [quickAddState]);

  const openTasks = tasks.filter((task) => task.state !== "done").length;
  const lateCount = tasks.filter((task) => task.state !== "done" && task.dueTone === "late").length;
  const mailLinkedCount = tasks.filter((task) => Boolean(task.mailId)).length;
  const assignees = useMemo(
    () => [...new Set(tasks.flatMap((task) => (task.assignee ? [task.assignee] : [])))],
    [tasks],
  );
  const activeAssignee =
    assigneeFilter !== null && assignees.includes(assigneeFilter) ? assigneeFilter : null;
  const taskSuggestions = suggestions.filter((suggestion) => suggestion.kind !== "event");
  const {
    mailIndex,
    updatesByTaskId,
    updatesList,
    applyReplyState,
    applyReplyAssignee,
    dismissReplyUpdate,
  } = useTaskReplyUpdates();
  const selectedTask = selection?.kind === "task" ? tasks.find((task) => task.id === selection.id) : undefined;
  const selectedSuggestion = selection?.kind === "suggestion" ? selection.suggestion : undefined;
  const linkedMail = selectedTask?.mailId ? (mailIndex.get(selectedTask.mailId) ?? null) : null;
  const selectedReplyUpdate = selectedTask ? (updatesByTaskId.get(selectedTask.id) ?? null) : null;
  const suggestionMail = selectedSuggestion?.mailId
    ? (mailIndex.get(selectedSuggestion.mailId) ?? null)
    : null;

  const filteredTasks = useMemo(
    () =>
      tasks.filter((task) => {
        if (activeAssignee !== null && task.assignee !== activeAssignee) return false;
        if (quickFilter === "late" && (task.state === "done" || task.dueTone !== "late")) return false;
        if (quickFilter === "mail" && !task.mailId) return false;
        if (searchQuery.trim() && !matchesQuery(task, searchQuery)) return false;
        return true;
      }),
    [tasks, activeAssignee, quickFilter, searchQuery],
  );

  useEscapeLayer(Boolean(selection), () => setSelection(null));
  useEscapeLayer(Boolean(quickAddState) && !selection, () => {
    setQuickAddState(null);
    setQuickAddTitle("");
  });

  const changeState = (id: string, state: TaskState) => {
    setTasks((current) => sortTasks(current.map((task) => (task.id === id ? { ...task, state } : task))));
  };

  const moveWithUndo = (task: Task, target: TaskState) => {
    if (task.state === target) return;
    const previous = task.state;
    changeState(task.id, target);
    notify(`Tâche déplacée · ${columnLabelFor(kanban, target)}`, {
      label: "Annuler",
      run: () => changeState(task.id, previous),
    });
  };

  const patchTask = (id: string, changes: Partial<Task>) => {
    setTasks((current) => current.map((task) => (task.id === id ? { ...task, ...changes } : task)));
  };

  const duplicateTask = (task: Task) => {
    const clone: Task = {
      ...task,
      id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: `${task.title} (copie)`,
      subtasks: task.subtasks?.map((subtask) => ({ ...subtask })),
    };
    setTasks((current) => createTask(current, clone));
    setSelection({ kind: "task", id: clone.id });
    notify("Tâche dupliquée");
  };

  const submitQuickAdd = (state: TaskState) => {
    const title = quickAddTitle.trim();
    if (!title) {
      setQuickAddState(null);
      return;
    }
    const envId =
      environments.enabled && resolvedEnvironment.id !== ALL_ENVIRONMENTS
        ? resolvedEnvironment.id
        : undefined;
    const defaultAssignee =
      activeAssignee ??
      (kanban.defaultAssignee === "me" ? primaryMyName(prefs) : undefined);
    const created: Task = {
      id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      meta: "manuel",
      state,
      due: "sans échéance",
      dueTone: "none",
      ...(defaultAssignee ? { assignee: defaultAssignee } : {}),
      ...(envId ? { environment: envId } : {}),
    };
    setTasks((current) => createTask(current, created));
    setQuickAddTitle("");
    setQuickAddState(null);
    notify(`Tâche ajoutée · ${columnLabelFor(kanban, state)}`);
  };

  const clearDoneTasks = () => {
    const doneTasks = tasks.filter((task) => task.state === "done");
    if (doneTasks.length === 0) return;
    const doneIds = new Set(doneTasks.map((task) => task.id));
    setTasks((current) => current.filter((task) => !doneIds.has(task.id)));
    if (selectedTask && doneIds.has(selectedTask.id)) setSelection(null);
    notify(
      doneTasks.length > 1
        ? `${doneTasks.length} tâches terminées effacées`
        : "Tâche terminée effacée",
      {
        label: "Annuler",
        run: () =>
          setTasks((current) => {
            const existing = new Set(current.map((entry) => entry.id));
            return sortTasks([...current, ...doneTasks.filter((entry) => !existing.has(entry.id))]);
          }),
      },
    );
  };

  const removeTask = (task: Task) => {
    const index = tasks.findIndex((entry) => entry.id === task.id);
    setTasks((current) => current.filter((entry) => entry.id !== task.id));
    setSelection(null);
    notify("Tâche supprimée", {
      label: "Annuler",
      run: () =>
        setTasks((current) =>
          current.some((entry) => entry.id === task.id) ? current : insertAt(current, index, task),
        ),
    });
  };

  const drop = (event: React.DragEvent<HTMLElement>, state: TaskState) => {
    event.preventDefault();
    setOver(null);
    const id = event.dataTransfer.getData("text/plain") || dragging;
    setDragging(null);
    const task = tasks.find((entry) => entry.id === id);
    if (!task || task.state === state) return;
    moveWithUndo(task, state);
  };

  const hasActiveSearchOrQuick = Boolean(searchQuery.trim()) || quickFilter !== "all";

  const controls = (
    <div ref={controlsRef} className="min-h-0 overflow-y-auto">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <PaneTitle hint={`${openTasks} ouverte${openTasks > 1 ? "s" : ""}`}>Planification</PaneTitle>
        <DButton variant="ghost" className="h-8.5" onClick={() => setManualList(!listView)}>
          {listView ? <Columns3 className="size-4" /> : <ListChecks className="size-4" />}
          {listView ? "Tableau" : "Liste"}
        </DButton>
        <DesktopEnvironmentBar variant="inline" className="max-w-full" />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Filtrer les tâches…"
              aria-label="Rechercher une tâche"
              className="focus-ring h-9 w-[clamp(170px,19vw,340px)] rounded-xl border border-line bg-reader-canvas pr-7 pl-8 text-xs font-medium text-ink placeholder:text-ink-muted"
            />
            {searchQuery ? (
              <button
                type="button"
                aria-label="Effacer la recherche"
                onClick={() => setSearchQuery("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-ink-muted hover:text-ink"
              >
                <X className="size-3" />
              </button>
            ) : null}
          </div>
          <select
            aria-label="Trier les tâches"
            value={sortMode}
            onChange={(event) => setSortMode(event.target.value as SortMode)}
            className="focus-ring h-9 cursor-pointer rounded-xl border border-line bg-surface px-2.5 text-xs font-semibold text-ink-soft hover:border-accent-ring"
          >
            <option value="auto">Tri : défaut</option>
            <option value="due">Tri : échéance</option>
            <option value="progress">Tri : progression</option>
            <option value="title">Tri : titre</option>
          </select>
          {sync.phase === "unconfigured" ? (
            <button
              type="button"
              className="focus-ring rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-bold text-ink-soft hover:border-accent-ring"
              aria-haspopup="dialog"
              onClick={() => setSelection({ kind: "local" })}
            >
              En local
            </button>
          ) : (
            <SyncBadge onOpen={onOpenSync} />
          )}
          {taskSuggestions.length > 0 ? (
            <button
              type="button"
              onClick={() => setManualSuggestions(!suggestionsOpen)}
              aria-expanded={suggestionsOpen}
              className="focus-ring inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-accent-soft px-3 text-[11px] font-extrabold text-accent-ink transition-colors hover:bg-accent-soft/80"
            >
              <Sparkles className="size-3" strokeWidth={2.8} />
              <span className="tabular-nums">{taskSuggestions.length} suggestion{taskSuggestions.length > 1 ? "s" : ""}</span>
              {suggestionsOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            </button>
          ) : null}
          {onNewTask ? (
            <DButton variant="primary" size="md" onClick={onNewTask}>
              <Plus className="size-3.5" strokeWidth={3} />
              Nouvelle tâche
            </DButton>
          ) : null}
        </div>
      </header>

      {updatesList.length > 0 ? (
        <div
          data-testid="planning-reply-banner"
          className="mx-4 mt-2.5 flex items-center justify-between gap-2.5 rounded-xl border border-accent-ring/55 bg-accent-soft/35 px-3 py-1.5"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-7 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent-ink">
              <CornerUpLeft className="size-3.5" strokeWidth={2.4} />
            </span>
            <p className="min-w-0 text-[12.5px] leading-snug font-bold text-ink">
              {updatesList.length === 1
                ? "1 tâche a reçu une réponse par mail"
                : `${updatesList.length} tâches ont reçu une réponse par mail`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSelection({ kind: "task", id: updatesList[0].taskId })}
            className="focus-ring inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-xl border border-accent-ring/60 bg-surface px-3 py-1 text-[11.5px] font-bold text-accent-ink transition-colors hover:border-accent-ring hover:bg-accent-soft/40"
          >
            Examiner
          </button>
        </div>
      ) : null}

      {taskSuggestions.length > 0 && suggestionsOpen ? (
        <div ref={suggestionsRef} className="flex gap-2.5 overflow-x-auto px-4 pt-2.5">
          {taskSuggestions.map((suggestion, index) => (
            <motion.article
              key={suggestion.id}
              data-testid="suggestion-card"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, delay: index * 0.05, ease: [0.22, 1, 0.36, 1] }}
              className="min-w-0 max-w-[420px] flex-[1_0_288px] rounded-[13px] border border-line bg-surface px-3 py-2.5 transition-colors hover:border-accent-ring"
            >
              <button
                type="button"
                onClick={() => setSelection({ kind: "suggestion", suggestion })}
                className="focus-ring block w-full cursor-pointer text-left"
              >
                <span className="flex items-center gap-1.5">
                  <span
                    data-testid="suggestion-account"
                    className="max-w-1/2 truncate px-1.5 text-[10.5px] font-extrabold text-accent-ink"
                  >
                    {sourceAccountLabel(accounts, suggestion.account)}
                  </span>
                  {suggestion.ai ? (
                    <span
                      data-testid="suggestion-ai"
                      title="Suggéré par l'IA"
                      className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-surface text-accent-ink"
                    >
                      <Sparkles className="size-2.5" strokeWidth={2.6} />
                      <span className="sr-only">Suggéré par l'IA</span>
                    </span>
                  ) : null}
                  <span className="truncate text-[11px] font-bold text-ink">{suggestion.from}</span>
                </span>
                <span className="mt-1 block truncate text-[13px] leading-tight font-extrabold tracking-[-0.02em] text-ink">
                  {suggestion.proposal}
                </span>
              </button>
              <div className="mt-2 flex items-center gap-1.5">
                <DButton
                  size="sm"
                  variant="soft"
                  onClick={() => addSuggestion(suggestion)}
                  aria-label={`Ajouter : ${suggestion.proposal}`}
                >
                  <Plus className="size-3.5" strokeWidth={3} />
                  Ajouter
                </DButton>
                {mailIndex.has(suggestion.mailId) ? (
                  <DIconButton
                    label={`Voir le mail d'origine : ${suggestion.subject}`}
                    className="size-8"
                    onClick={() => openMessage(suggestion.mailId)}
                  >
                    <Mail className="size-3.5" />
                  </DIconButton>
                ) : null}
                <DIconButton
                  label="Masquer la suggestion"
                  className="size-8"
                  onClick={() => dismissSuggestion(suggestion)}
                >
                  <EyeOff className="size-3.5" />
                </DIconButton>
                {suggestion.due ? (
                  <span data-testid="suggestion-due" className="ml-auto min-w-0">
                    <Badge tone={DUE_TONE[suggestion.dueTone]} className="block truncate">
                      {suggestion.due}
                    </Badge>
                  </span>
                ) : null}
              </div>
            </motion.article>
          ))}
        </div>
      ) : null}

      {(lateCount > 0 || mailLinkedCount > 0 || hasActiveSearchOrQuick) ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 px-4">
          {lateCount > 0 || quickFilter === "late" ? (
            <button
              type="button"
              data-testid="quick-filter-late"
              onClick={() => setQuickFilter((current) => (current === "late" ? "all" : "late"))}
              aria-pressed={quickFilter === "late"}
              className={cn(
                FILTER_CHIP,
                quickFilter === "late"
                  ? "bg-rose-600 text-white shadow-[0_6px_16px_-8px_rgb(225,29,72)]"
                  : "border border-rose-500/30 bg-rose-500/10 text-rose-700 hover:border-rose-500/50 dark:text-rose-300",
              )}
            >
              <Clock className="size-2.5" strokeWidth={2.8} />
              En retard ({lateCount})
            </button>
          ) : null}
          {mailLinkedCount > 0 || quickFilter === "mail" ? (
            <button
              type="button"
              data-testid="quick-filter-mail"
              onClick={() => setQuickFilter((current) => (current === "mail" ? "all" : "mail"))}
              aria-pressed={quickFilter === "mail"}
              className={cn(
                FILTER_CHIP,
                quickFilter === "mail"
                  ? "bg-accent text-accent-contrast shadow-[0_6px_16px_-8px_var(--accent)]"
                  : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
              )}
            >
              <Mail className="size-2.5" strokeWidth={2.8} />
              Avec mail ({mailLinkedCount})
            </button>
          ) : null}
          {hasActiveSearchOrQuick ? (
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setQuickFilter("all");
              }}
              className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11px] font-bold text-ink-muted hover:text-ink"
            >
              <X className="size-3" />
              Réinitialiser ({filteredTasks.length}/{tasks.length})
            </button>
          ) : null}
        </div>
      ) : null}

      {assignees.length > 0 ? (
        <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto px-4">
          <button
            type="button"
            onClick={() => setAssigneeFilter(null)}
            aria-pressed={activeAssignee === null}
            className={cn(
              FILTER_CHIP,
              activeAssignee === null
                ? "bg-accent text-accent-contrast shadow-[0_6px_16px_-8px_var(--accent)]"
                : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
            )}
          >
            Tous
          </button>
          {assignees.map((name) => (
            <button
              key={name}
              type="button"
              data-testid={`assignee-filter-${name}`}
              onClick={() => setAssigneeFilter(name)}
              aria-pressed={activeAssignee === name}
              className={cn(
                FILTER_CHIP,
                activeAssignee === name
                  ? "bg-accent text-accent-contrast shadow-[0_6px_16px_-8px_var(--accent)]"
                  : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
              )}
            >
              <UserRound className="size-2.5" strokeWidth={2.8} />
              {name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {controls}
      <div
        style={{
          minHeight: `min(${BOARD_MIN_HEIGHT}px, 65%)`,
          gridTemplateColumns: listView ? undefined : `repeat(${visibleStates.length}, minmax(188px, 1fr))`,
        }}
        className={cn(
          "flex-1 gap-2.5 p-3.5",
          listView ? "space-y-3 overflow-y-auto" : "grid grid-rows-1 overflow-x-auto",
        )}
      >
        {visibleStates.map((state, colIndex) => {
          const colLabel = columnLabelFor(kanban, state.id);
          const wipLimit = columnWipLimit(kanban, state.id);
          const columnTasks = orderColumnTasks(
            filteredTasks.filter((task) => task.state === state.id),
            sortMode,
          );
          const wipExceeded = wipLimit !== undefined && columnTasks.length > wipLimit;
          const columnLate = state.id !== "done"
            ? columnTasks.filter((task) => task.dueTone === "late").length
            : 0;
          const active = over === state.id;
          const addingHere = quickAddState === state.id;
          const prevState = colIndex > 0 ? visibleStates[colIndex - 1].id : null;
          const nextState = nextVisibleState.get(state.id) ?? null;
          return (
            <section
              key={state.id}
              aria-label={colLabel}
              data-testid={`column-${state.id}`}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(state.id);
              }}
              onDragLeave={() => setOver((current) => (current === state.id ? null : current))}
              onDrop={(event) => drop(event, state.id)}
              className={cn(
                "flex min-h-0 min-w-0 flex-col rounded-[13px] border p-1 transition-colors duration-150",
                active
                  ? "border-accent-ring bg-accent-soft/60 shadow-[0_18px_40px_-34px_var(--accent)]"
                  : wipExceeded
                    ? "border-amber-500/50 bg-amber-500/6"
                    : "border-transparent bg-reader-canvas [.amoled_&]:border-line",
              )}
            >
              <div className="flex shrink-0 items-center gap-1.5 px-1 pt-0.5 pb-2">
                <span className={cn("size-2 shrink-0 rounded-full", state.dot)} />
                <h2 className="line-clamp-2 text-[13px] leading-tight font-bold wrap-anywhere text-ink" title={colLabel}>
                  {colLabel}
                </h2>
                {columnLate > 0 ? (
                  <span
                    title={`${columnLate} en retard`}
                    className="inline-flex h-[18px] shrink-0 items-center rounded-full bg-rose-500/15 px-1.5 text-[9.5px] font-extrabold text-rose-700 tabular-nums dark:text-rose-300"
                  >
                    !{columnLate}
                  </span>
                ) : null}
                <span
                  data-testid={`column-count-${state.id}`}
                  title={
                    wipLimit !== undefined
                      ? `${columnTasks.length} / ${wipLimit} (limite WIP)`
                      : undefined
                  }
                  className={cn(
                    "ml-auto grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full px-1.5 text-[10px] font-extrabold tabular-nums transition-colors duration-200",
                    wipExceeded
                      ? "bg-amber-500/20 text-amber-800 dark:text-amber-300"
                      : columnTasks.length > 0
                        ? state.chip
                        : "bg-surface text-ink-muted",
                  )}
                >
                  {wipLimit !== undefined ? `${columnTasks.length}/${wipLimit}` : columnTasks.length}
                </span>
                {state.id === "done" && columnTasks.length > 0 ? (
                  <button
                    type="button"
                    onClick={clearDoneTasks}
                    title="Effacer les tâches terminées"
                    aria-label="Effacer les tâches terminées"
                    className="focus-ring grid size-6 shrink-0 cursor-pointer place-items-center rounded-lg text-ink-muted transition-colors hover:bg-surface hover:text-rose-600 dark:hover:text-rose-300"
                  >
                    <Trash2 className="size-3" />
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setQuickAddState((current) => (current === state.id ? null : state.id));
                    setQuickAddTitle("");
                  }}
                  title={`Ajouter dans ${colLabel}`}
                  aria-label={`Ajouter une tâche dans ${colLabel}`}
                  className="focus-ring grid size-6 shrink-0 cursor-pointer place-items-center rounded-lg text-ink-muted transition-colors hover:bg-surface hover:text-accent-ink"
                >
                  <Plus className="size-3.5" strokeWidth={2.6} />
                </button>
              </div>
              {addingHere ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitQuickAdd(state.id);
                  }}
                  className="mb-2 rounded-[16px] border border-accent-ring bg-surface p-2 shadow-[0_12px_28px_-20px_var(--accent)]"
                >
                  <input
                    ref={quickAddInputRef}
                    value={quickAddTitle}
                    onChange={(event) => setQuickAddTitle(event.target.value)}
                    placeholder={`Nouvelle tâche (${colLabel})…`}
                    aria-label={`Titre de la tâche dans ${colLabel}`}
                    className="focus-ring w-full rounded-lg bg-transparent px-1 py-1 text-[12px] font-bold text-ink placeholder:text-ink-muted"
                  />
                  <div className="mt-1.5 flex items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setQuickAddState(null);
                        setQuickAddTitle("");
                      }}
                      className="rounded-full px-2 py-1 text-[10.5px] font-bold text-ink-muted hover:text-ink"
                    >
                      Annuler
                    </button>
                    <button
                      type="submit"
                      disabled={!quickAddTitle.trim()}
                      className="rounded-full bg-accent px-2.5 py-1 text-[10.5px] font-extrabold text-accent-contrast disabled:opacity-40"
                    >
                      Ajouter
                    </button>
                  </div>
                </form>
              ) : null}
              <div className={cn("flex flex-col gap-2", !listView && "min-h-0 flex-1 overflow-y-auto")}>
                {columnTasks.map((task, index) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    index={index}
                    dragging={dragging === task.id}
                    density={listView ? "compact" : kanban.density}
                    showProgress={kanban.showProgress}
                    prevLabel={prevState ? columnLabelFor(kanban, prevState) : null}
                    nextLabel={nextState ? columnLabelFor(kanban, nextState) : null}
                    environmentName={
                      environments.enabled && task.environment
                        ? environments.items.find((env) => env.id === task.environment)?.name
                        : undefined
                    }
                    environmentDot={
                      environments.enabled && task.environment
                        ? environmentToneStyle(
                            environments.items.find((env) => env.id === task.environment)?.tone ?? "violet",
                          ).dot
                        : undefined
                    }
                    replyUpdate={updatesByTaskId.get(task.id) ?? null}
                    onOpen={() => setSelection({ kind: "task", id: task.id })}
                    onRetreat={prevState ? () => moveWithUndo(task, prevState) : undefined}
                    onAdvance={nextState ? () => moveWithUndo(task, nextState) : undefined}
                    onMarkDone={
                      task.state !== "done" && kanban.columns.done.visible
                        ? () => moveWithUndo(task, "done")
                        : undefined
                    }
                    onDragStart={(event) => {
                      event.dataTransfer.setData("text/plain", task.id);
                      event.dataTransfer.effectAllowed = "move";
                      setDragging(task.id);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  />
                ))}
                {columnTasks.length === 0 ? (
                  <p
                    className={cn(
                      "grid place-items-center rounded-[18px] border border-dashed px-2 py-4 text-center text-[10.5px] font-semibold transition-colors duration-200",
                      active ? "border-accent-ring text-accent-ink" : "border-line text-ink-muted",
                    )}
                  >
                    Aucune tâche
                  </p>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>

      {selection?.kind === "local" ? (
        <Panel label="En local" onClose={() => setSelection(null)}>
          <p className="text-[13px] leading-relaxed text-ink">
            Tes tâches sont enregistrées sur cet appareil. Elles ne sont pas synchronisées avec tes autres appareils.
          </p>
          <DButton className="mt-4" onClick={onOpenSync}>Ouvrir les réglages</DButton>
        </Panel>
      ) : null}

      {selectedTask ? (
        <TaskDetail
          key={selectedTask.id}
          task={selectedTask}
          mail={linkedMail}
          replyUpdate={selectedReplyUpdate}
          onClose={() => setSelection(null)}
          onStateChange={(state) => changeState(selectedTask.id, state)}
          onApplyReplyState={(state) => {
            if (selectedReplyUpdate) applyReplyState(selectedTask, state, selectedReplyUpdate.replyId);
          }}
          onApplyReplyAssignee={(name) => applyReplyAssignee(selectedTask, name)}
          onDismissReplyUpdate={() => {
            if (selectedReplyUpdate) dismissReplyUpdate(selectedTask, selectedReplyUpdate.replyId);
          }}
          onPatch={(changes) => patchTask(selectedTask.id, changes)}
          onDuplicate={() => duplicateTask(selectedTask)}
          onDelete={() => removeTask(selectedTask)}
          onOpenMail={(mail) => {
            openMessage(mail);
            setSelection(null);
          }}
        />
      ) : null}

      {selectedSuggestion ? (
        <SuggestionDetail
          suggestion={selectedSuggestion}
          account={sourceAccountLabel(accounts, selectedSuggestion.account)}
          mail={suggestionMail}
          onClose={() => setSelection(null)}
          onAdd={() => {
            addSuggestion(selectedSuggestion);
            setSelection(null);
          }}
          onDismiss={() => {
            dismissSuggestion(selectedSuggestion);
            setSelection(null);
          }}
          onOpenMail={(mail) => {
            openMessage(mail);
            setSelection(null);
          }}
        />
      ) : null}
    </div>
  );
}

function TaskCard({
  task,
  index,
  dragging,
  density = "comfortable",
  showProgress = true,
  prevLabel,
  nextLabel,
  environmentName,
  environmentDot,
  replyUpdate = null,
  onOpen,
  onRetreat,
  onAdvance,
  onMarkDone,
  onDragStart,
  onDragEnd,
}: {
  task: Task;
  index: number;
  dragging: boolean;
  density?: KanbanDensity;
  showProgress?: boolean;
  prevLabel?: string | null;
  nextLabel?: string | null;
  environmentName?: string;
  environmentDot?: string;
  replyUpdate?: TaskReplyUpdate | null;
  onOpen: () => void;
  onRetreat?: () => void;
  onAdvance?: () => void;
  onMarkDone?: () => void;
  onDragStart: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
}) {
  const done = task.state === "done";
  const compact = density === "compact";
  const [expanded, setExpanded] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const hasActions = Boolean(onRetreat || onAdvance || onMarkDone);
  const subtasks = task.subtasks ?? [];
  const doneCount = subtasks.filter((subtask) => subtask.done).length;

  return (
    <BlurFade className="shrink-0" delay={Math.min(index, 8) * 0.04} yOffset={8}>
      <div
        draggable
        data-task-id={task.id}
        data-density={density}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
        }}
        onKeyDown={(event) => {
          if (expanded && event.key === "Escape") {
            event.stopPropagation();
            setExpanded(false);
            moreRef.current?.focus();
          }
        }}
        className={cn(
          "group relative w-full cursor-grab rounded-[13px] border border-line bg-surface text-left transition-[border-color,box-shadow,background-color,transform] duration-200 active:cursor-grabbing",
          compact ? "px-2 py-1.5" : "p-2.5",
          dragging
            ? "rotate-[-0.75deg] border-accent-ring opacity-70 shadow-[0_22px_44px_-26px_var(--accent)]"
            : "hover:-translate-y-px hover:border-accent-ring hover:shadow-[0_16px_34px_-28px_var(--accent)]",
          done && "bg-surface-2/60",
        )}
      >
        <button
          type="button"
          id={`planning-task-${task.id}`}
          data-testid="task-card"
          data-task-id={task.id}
          data-density={density}
          onClick={onOpen}
          className="focus-ring block w-full rounded-xl text-left"
        >
          <span className={cn("flex items-start gap-1.5", hasActions && "pr-6")}>
            <span
              className={cn(
                "line-clamp-2 min-w-0 flex-1 text-[12.5px] leading-snug font-extrabold tracking-[-0.02em] wrap-anywhere",
                done ? "text-ink-muted line-through" : "text-ink",
              )}
            >
              {task.title}
            </span>
            {task.mailId ? (
              <span
                title="Issu d'un mail"
                className="mt-px grid size-[18px] shrink-0 place-items-center rounded-full bg-accent-soft text-accent-ink"
              >
                <Mail className="size-2.5" strokeWidth={2.6} />
                <span className="sr-only">Issu d'un mail</span>
              </span>
            ) : null}
          </span>
          {!compact ? (
            <span className="mt-1 block truncate text-[11px] font-semibold text-ink-muted">{task.meta}</span>
          ) : null}
          {showProgress && typeof task.progress === "number" ? (
            <span className="mt-2 flex items-center gap-2">
              <span
                role="progressbar"
                aria-label={`Progression de ${task.title}`}
                aria-valuenow={task.progress}
                aria-valuemin={0}
                aria-valuemax={100}
                className="block h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-2"
              >
                <span
                  className="block h-full rounded-full bg-accent transition-[width] duration-300"
                  style={{ width: `${task.progress}%` }}
                />
              </span>
              <span className="shrink-0 text-[10px] font-extrabold text-ink-muted tabular-nums">
                {task.progress}%
              </span>
            </span>
          ) : null}
          <span className="mt-2 flex flex-wrap items-center gap-1.5">
            <Badge tone={DUE_TONE[task.dueTone]}>{task.due}</Badge>
            {subtasks.length > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-[10px] font-bold text-ink-muted tabular-nums">
                <Check className="size-2.5" strokeWidth={3.2} />
                {doneCount}/{subtasks.length}
              </span>
            ) : null}
            {environmentName ? (
              <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] font-bold text-ink-soft">
                {environmentDot ? <span className={cn("size-1.5 shrink-0 rounded-full", environmentDot)} /> : null}
                <span className="truncate">{environmentName}</span>
              </span>
            ) : null}
            {replyUpdate ? (
              <span
                data-testid="task-card-reply-pill"
                className="inline-flex max-w-full items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] leading-tight font-bold text-accent-ink"
              >
                <CornerUpLeft className="size-2.5 shrink-0" strokeWidth={2.6} />
                <span className="truncate">{replyUpdate.badgeLabel}</span>
              </span>
            ) : null}
            {task.assignee ? (
              <span
                data-testid="assignee-chip"
                title={`Assigné à ${task.assignee}`}
                className="ml-auto inline-flex min-w-0 items-center gap-1 rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-bold text-accent-ink"
              >
                <UserRound className="size-2.5 shrink-0" strokeWidth={2.8} />
                <span className="truncate">{task.assignee}</span>
              </span>
            ) : null}
          </span>
        </button>
        {hasActions ? (
          <button
            ref={moreRef}
            type="button"
            aria-label={`Plus d’actions pour « ${task.title} »`}
            title="Plus d’actions"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="focus-ring absolute top-1 right-1 grid size-6 place-items-center rounded-lg text-ink-muted hover:bg-surface-2 hover:text-ink"
          >
            <Ellipsis className="size-4" />
          </button>
        ) : null}
        {hasActions ? (
          <div className={cn(
            "flex items-center justify-end gap-1",
            expanded
              ? "mt-2 flex-wrap"
              : "pointer-events-none absolute right-1 bottom-1 rounded-full bg-surface opacity-0 shadow-sm transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100",
          )}>
            {onRetreat && prevLabel ? (
              <button
                type="button"
                aria-label={`Revenir « ${task.title} » en ${prevLabel}`}
                title={`Revenir en ${prevLabel}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onRetreat();
                }}
                className="focus-ring mr-auto inline-flex h-6 max-w-full cursor-pointer items-center gap-1 rounded-full bg-surface-2 px-1.5 text-[10px] font-bold text-ink-soft transition-colors hover:bg-accent-soft hover:text-accent-ink"
              >
                <ArrowLeft className="size-3 shrink-0" strokeWidth={2.8} />
                {expanded && <span className="truncate">{prevLabel}</span>}
              </button>
            ) : null}
            {onAdvance && nextLabel ? (
              <button
                type="button"
                aria-label={`Passer « ${task.title} » en ${nextLabel}`}
                title={`Passer en ${nextLabel}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onAdvance();
                }}
                className="focus-ring inline-flex h-6 max-w-full cursor-pointer items-center gap-1 rounded-full bg-surface-2 px-1.5 text-[10px] font-bold text-ink-soft transition-colors hover:bg-accent-soft hover:text-accent-ink"
              >
                {expanded && <span className="truncate">{nextLabel}</span>}
                <ArrowRight className="size-3 shrink-0" strokeWidth={2.8} />
              </button>
            ) : null}
            {onMarkDone && task.state !== "review" ? (
              <button
                type="button"
                aria-label={`Marquer « ${task.title} » comme fait`}
                title="Marquer fait"
                onClick={(event) => {
                  event.stopPropagation();
                  onMarkDone();
                }}
                className="focus-ring inline-flex h-6 cursor-pointer items-center gap-1 rounded-full bg-emerald-500/12 px-1.5 text-[10px] font-bold text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:text-emerald-300"
              >
                <Check className="size-3" strokeWidth={3} />
                {expanded && "Marquer fait"}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </BlurFade>
  );
}

function Panel({
  label,
  dot,
  onClose,
  children,
}: {
  label: string;
  dot?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const panelRef = useRef<HTMLElement>(null);
  useFocusTrap(panelRef, true);

  return (
    <motion.aside
      ref={panelRef}
      role="dialog"
      aria-label={label}
      initial={{ x: 430 }}
      animate={{ x: 0 }}
      transition={{ type: "spring", stiffness: 340, damping: 34 }}
      className="absolute inset-y-0 right-0 z-[35] flex w-[430px] max-w-full flex-col border-l border-line bg-surface shadow-[-34px_0_80px_-56px_var(--accent)]"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
        {dot ? <span className={cn("size-2 shrink-0 rounded-full", dot)} /> : null}
        <SectionLabel>{label}</SectionLabel>
        <DIconButton label="Fermer le panneau" className="ml-auto size-8" onClick={onClose}>
          <X className="size-4" />
        </DIconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3.5 pb-5">{children}</div>
    </motion.aside>
  );
}

function TaskDetail({
  task,
  mail,
  replyUpdate,
  onClose,
  onStateChange,
  onApplyReplyState,
  onApplyReplyAssignee,
  onDismissReplyUpdate,
  onPatch,
  onDuplicate,
  onDelete,
  onOpenMail,
}: {
  task: Task;
  mail: MailType | null;
  replyUpdate?: TaskReplyUpdate | null;
  onClose: () => void;
  onStateChange: (state: TaskState) => void;
  onApplyReplyState?: (state: TaskState) => void;
  onApplyReplyAssignee?: (name: string) => void;
  onDismissReplyUpdate?: () => void;
  onPatch: (changes: Partial<Task>) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onOpenMail: (mail: MailType) => void;
}) {
  const { environments, kanban } = usePrefs();
  const [title, setTitle] = useState(task.title);
  const [newSubtask, setNewSubtask] = useState("");
  const subtasks = task.subtasks ?? [];
  const doneCount = subtasks.filter((subtask) => subtask.done).length;

  const setDue = (value: string) => {
    onPatch(
      value
        ? { dueDate: value, due: formatDueDate(value), dueTone: dueToneFor(value) }
        : { dueDate: undefined, due: "sans échéance", dueTone: "none" },
    );
  };

  const applySubtasks = (next: { title: string; done: boolean }[]) => {
    if (next.length === 0) {
      onPatch({ subtasks: undefined, progress: undefined });
      return;
    }
    const completed = next.filter((item) => item.done).length;
    onPatch({
      subtasks: next,
      progress: Math.round((completed / next.length) * 100),
    });
  };

  const toggleSubtask = (index: number) => {
    applySubtasks(
      subtasks.map((subtask, position) =>
        position === index ? { ...subtask, done: !subtask.done } : subtask,
      ),
    );
  };

  const addSubtask = () => {
    const trimmed = newSubtask.trim();
    if (!trimmed) return;
    applySubtasks([...subtasks, { title: trimmed, done: false }]);
    setNewSubtask("");
  };

  const removeSubtask = (index: number) => {
    applySubtasks(subtasks.filter((_, position) => position !== index));
  };

  return (
    <Panel label="Tâche" dot={stateMeta(task.state).dot} onClose={onClose}>
      <div className="flex flex-wrap gap-1.5 rounded-[18px] border border-line bg-surface-2/40 p-2">
        {TASK_STATES.filter(
          (state) => kanban.columns[state.id].visible || state.id === task.state,
        ).map((state) => {
          const active = state.id === task.state;
          return (
            <DChip key={state.id} active={active} onClick={() => onStateChange(state.id)}>
              <span
                className={cn("size-1.5 rounded-full", active ? "bg-accent-contrast/80" : state.dot)}
              />
              {columnLabelFor(kanban, state.id)}
            </DChip>
          );
        })}
      </div>

      {replyUpdate && onApplyReplyState && onDismissReplyUpdate ? (
        <div className="mt-4">
          <TaskReplyCard
            task={task}
            update={replyUpdate}
            onApplyState={onApplyReplyState}
            onApplyAssignee={onApplyReplyAssignee}
            onDismiss={onDismissReplyUpdate}
            onOpenMail={mail ? () => onOpenMail(mail) : undefined}
          />
        </div>
      ) : null}

      {environments.enabled ? (
        <>
          <p className={cn(LABEL, "mt-4")}>Environnement</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <DChip
              active={!task.environment}
              onClick={() => onPatch({ environment: undefined })}
            >
              Commun
            </DChip>
            {environments.items.map((env) => {
              const active = task.environment === env.id;
              const style = environmentToneStyle(env.tone);
              return (
                <DChip
                  key={env.id}
                  active={active}
                  onClick={() => onPatch({ environment: env.id })}
                >
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      active ? "bg-accent-contrast/80" : style.dot,
                    )}
                  />
                  {env.name}
                </DChip>
              );
            })}
          </div>
        </>
      ) : null}

      <label className={cn(LABEL, "mt-4")} htmlFor="desk-task-title">
        Intitulé
      </label>
      <TextInput
        id="desk-task-title"
        className={FIELD}
        value={title}
        onChange={(event) => {
          setTitle(event.target.value);
          if (event.target.value.trim()) onPatch({ title: event.target.value });
        }}
        onBlur={() => {
          if (!title.trim()) setTitle(task.title);
          else if (title !== title.trim()) {
            setTitle(title.trim());
            onPatch({ title: title.trim() });
          }
        }}
      />

      <label className={cn(LABEL, "mt-4")} htmlFor="desk-task-due">
        Échéance
      </label>
      <div className={cn(FIELD, "flex items-center gap-2")}>
        <TextInput
          id="desk-task-due"
          type="date"
          className="min-w-0 flex-1"
          value={task.dueDate ?? ""}
          onChange={(event) => setDue(event.target.value)}
        />
        <Badge tone={DUE_TONE[task.dueTone]}>{task.due}</Badge>
      </div>
      <p className="mt-1.5 text-[10.5px] font-semibold text-ink-muted">
        {task.dueDate ? capitalizeFirst(formatDueDate(task.dueDate)) : "Aucune échéance"}
      </p>

      <label className={cn(LABEL, "mt-4")} htmlFor="desk-task-assignee">
        Assignée à
      </label>
      <AssigneePicker
        id="desk-task-assignee"
        listId="desk-team-members"
        variant="desktop"
        value={task.assignee ?? ""}
        onChange={(next) => onPatch({ assignee: next || undefined })}
        onBlur={() => onPatch({ assignee: task.assignee?.trim() || undefined })}
        inputClassName={cn(DESKTOP_INPUT_CLASS, FIELD)}
      />

      <label className={cn(LABEL, "mt-4")} htmlFor="desk-task-description">
        Description
      </label>
      <TextArea
        id="desk-task-description"
        className={cn(FIELD, "h-24")}
        value={task.description ?? ""}
        placeholder="Contexte, liens, points bloquants…"
        onChange={(event) => onPatch({ description: event.target.value || undefined })}
      />

      <div className="mt-4 flex items-baseline justify-between">
        <SectionLabel>Sous-tâches</SectionLabel>
        {subtasks.length > 0 ? (
          <span className="text-[10px] font-bold text-ink-muted tabular-nums">
            {doneCount}/{subtasks.length}
          </span>
        ) : null}
      </div>
      {subtasks.length > 0 ? (
        <div className="mt-2 space-y-1.5">
          {subtasks.map((subtask, index) => (
            <div
              key={`${subtask.title}-${index}`}
              className="flex items-center gap-1.5 rounded-[16px] border border-line bg-surface pr-1.5 transition-colors hover:border-accent-ring/70"
            >
              <button
                type="button"
                onClick={() => toggleSubtask(index)}
                aria-pressed={subtask.done}
                className="focus-ring flex min-w-0 flex-1 items-center gap-2.5 rounded-[16px] px-2.5 py-2 text-left"
              >
                <span
                  className={cn(
                    "grid size-4 shrink-0 place-items-center rounded-md border-2 transition-colors",
                    subtask.done
                      ? "border-accent bg-accent text-accent-contrast"
                      : "border-accent-ring/70",
                  )}
                >
                  {subtask.done ? <Check className="size-2.5" strokeWidth={3.5} /> : null}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-[12px] font-semibold",
                    subtask.done ? "text-ink-muted line-through" : "text-ink",
                  )}
                >
                  {subtask.title}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Supprimer la sous-tâche ${subtask.title}`}
                onClick={() => removeSubtask(index)}
                className="focus-ring grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-ink-muted transition-colors hover:bg-surface-2 hover:text-rose-600 dark:hover:text-rose-300"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          addSubtask();
        }}
        className="mt-2 flex items-center gap-1.5"
      >
        <TextInput
          aria-label="Nouvelle sous-tâche"
          placeholder="Ajouter une sous-tâche…"
          value={newSubtask}
          onChange={(event) => setNewSubtask(event.target.value)}
          className="min-w-0 flex-1"
        />
        <DButton type="submit" variant="soft" size="sm" disabled={!newSubtask.trim()}>
          <Plus className="size-3.5" strokeWidth={2.8} />
          Ajouter
        </DButton>
      </form>

      {subtasks.length === 0 ? (
        <div className="mt-4">
          <div className="flex items-baseline justify-between">
            <label htmlFor="desk-task-progress" className={LABEL}>
              Progression
            </label>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold text-ink-muted tabular-nums">
                {typeof task.progress === "number" ? `${task.progress}%` : "Non définie"}
              </span>
              {typeof task.progress === "number" ? (
                <button
                  type="button"
                  onClick={() => onPatch({ progress: undefined })}
                  className="text-[10.5px] font-bold text-ink-muted hover:text-ink"
                >
                  Effacer
                </button>
              ) : null}
            </div>
          </div>
          <input
            id="desk-task-progress"
            type="range"
            min={0}
            max={100}
            step={5}
            value={task.progress ?? 0}
            onChange={(event) => onPatch({ progress: Number(event.target.value) })}
            className="mt-2 w-full cursor-pointer accent-[var(--accent)]"
          />
        </div>
      ) : null}

      {mail ? (
        <>
          <SectionLabel className="mt-4">Mail lié</SectionLabel>
          <div className="mt-2 overflow-hidden rounded-[18px] border border-line bg-surface">
            <div className="flex items-start gap-2.5 px-3 pt-2.5">
              <Avatar name={mail.name} tone={mail.tone} size={32} />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[12px] font-bold text-ink">{mail.name}</p>
                <p className="truncate text-[10px] font-medium text-ink-muted">{mail.time}</p>
              </div>
            </div>
            <p className="mt-2 px-3 text-[12px] font-bold text-ink">{mail.subject}</p>
            <p className="mt-1 line-clamp-2 px-3 text-[11px] leading-relaxed font-medium text-ink-muted">
              {mail.preview}
            </p>
            <button
              type="button"
              onClick={() => onOpenMail(mail)}
              className="focus-ring mt-2.5 flex w-full items-center gap-2 border-t border-line bg-accent-soft/50 px-3 py-2.5 text-left text-[11.5px] font-extrabold text-accent-ink transition-colors hover:bg-accent-soft"
            >
              <Mail className="size-3.5" />
              Ouvrir le mail
            </button>
          </div>
        </>
      ) : null}

      <div className="mt-5 flex items-center gap-2">
        <DButton variant="soft" className="flex-1" onClick={onDuplicate}>
          <Copy className="size-3.5" />
          Dupliquer
        </DButton>
        <DButton variant="danger" className="flex-1" onClick={onDelete}>
          <Trash2 className="size-3.5" />
          Supprimer
        </DButton>
      </div>
    </Panel>
  );
}

function SuggestionDetail({
  suggestion,
  account,
  mail,
  onClose,
  onAdd,
  onDismiss,
  onOpenMail,
}: {
  suggestion: MailSuggestion;
  account: string;
  mail: MailType | null;
  onClose: () => void;
  onAdd: () => void;
  onDismiss: () => void;
  onOpenMail: (mail: MailType) => void;
}) {
  const task = taskFromSuggestion(suggestion, `sugg-${suggestion.id}`);

  return (
    <Panel label="Suggestion issue d'un mail" onClose={onClose}>
      <div className="rounded-[18px] border border-dashed border-accent-ring/70 bg-accent-soft/40 p-3">
        <div className="flex items-center gap-2">
          <Avatar name={suggestion.from} tone={suggestion.tone} size={30} />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="flex items-center gap-1.5">
              <span className="inline-flex h-[18px] shrink-0 items-center rounded-full bg-surface px-1.5 text-[10px] font-extrabold whitespace-nowrap text-accent-ink">
                {account}
              </span>
              <p className="min-w-0 truncate text-[12px] font-bold text-ink">{suggestion.from}</p>
            </div>
            <p className="mt-0.5 text-[11.5px] font-medium wrap-anywhere text-ink-muted">{suggestion.subject}</p>
          </div>
          {suggestion.due ? <Badge tone={DUE_TONE[suggestion.dueTone]}>{suggestion.due}</Badge> : null}
        </div>
        <p className="mt-3 text-[13px] leading-tight font-extrabold tracking-[-0.02em] text-ink">
          {task.title}
        </p>
        <p className="mt-1.5 text-[11.5px] leading-relaxed font-medium text-ink-soft">
          {task.description}
        </p>
        <p className="mt-2 text-[10px] font-bold tracking-[0.14em] text-ink-muted uppercase">{task.meta}</p>
      </div>

      <DButton variant="primary" className="mt-4 w-full" onClick={onAdd}>
        <Plus className="size-4" strokeWidth={3} />
        Ajouter à la planification
      </DButton>
      {mail ? (
        <DButton variant="soft" className="mt-2 w-full" onClick={() => onOpenMail(mail)}>
          <Mail className="size-3.5" />
          Ouvrir le mail
        </DButton>
      ) : null}
      <DButton variant="ghost" className="mt-2 w-full" onClick={onDismiss}>
        <EyeOff className="size-3.5" />
        Ignorer
      </DButton>
    </Panel>
  );
}

const ISO_DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function NewTaskDialog({
  open,
  draft,
  onClose,
}: {
  open: boolean;
  draft?: NewTaskDraft;
  onClose: () => void;
}) {
  const { setTasks, notify } = useMailStore();
  const createdId = useRef<string | null>(null);
  useEffect(() => {
    if (open || !createdId.current) return;
    document.getElementById(`planning-task-${createdId.current}`)?.focus();
    createdId.current = null;
  }, [open]);
  if (!open) return null;

  const submit = (task: Task) => {
    createdId.current = task.id;
    setTasks((current) => createTask(current, task));
    notify("Tâche créée");
    onClose();
  };

  return <NewTaskForm draft={draft} onCreate={submit} onClose={onClose} />;
}

function NewTaskForm({
  draft,
  onCreate,
  onClose,
}: {
  draft?: NewTaskDraft;
  onCreate: (task: Task) => void;
  onClose: () => void;
}) {
  const prefs = usePrefs();
  const { environments, resolvedEnvironment, kanban } = prefs;
  const initialDue = draft
    ? draft.dueDate && ISO_DAY.test(draft.dueDate)
      ? draft.dueDate
      : isoToday(0)
    : isoToday(1);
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

  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeLayer(true, onClose);
  useFocusTrap(dialogRef, true);

  const valid = title.trim().length > 0;

  const submit = () => {
    if (!valid) return;
    onCreate({
      id: `t-${Date.now()}`,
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

  return (
    <div className="absolute inset-0 z-40 grid grid-cols-1 grid-rows-1 place-items-center p-3">
      <button
        type="button"
        aria-label="Fermer la fenêtre"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-scrim backdrop-blur-[2px]"
      />
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Nouvelle tâche"
        initial={{ opacity: 0, y: 10, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className="relative max-h-full w-full max-w-[520px] min-w-0 overflow-y-auto rounded-[18px] border border-line bg-surface px-4 py-3.5 shadow-[0_44px_96px_-48px_var(--accent)] sm:rounded-[26px] sm:p-5 [&_input]:min-w-0 [&_textarea]:min-w-0"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[19px] leading-tight font-extrabold tracking-[-0.035em] text-ink">
            Nouvelle tâche
          </h2>
          <DIconButton label="Fermer" className="size-8" onClick={onClose}>
            <X className="size-4" />
          </DIconButton>
        </div>

        {draft?.mailId ? (
          <div className="mt-3 flex items-start gap-2.5 rounded-[16px] border border-accent-ring/50 bg-accent-soft/45 px-3 py-2">
            <Mail className="mt-0.5 size-3.5 shrink-0 text-accent-ink" strokeWidth={2.4} />
            <div className="min-w-0 flex-1 leading-tight">
              <p className="text-[10px] font-bold tracking-[0.14em] text-accent-ink uppercase">
                Mail lié
              </p>
              {draft.mailFrom ? (
                <p className="mt-0.5 truncate text-[12px] font-bold text-ink">{draft.mailFrom}</p>
              ) : null}
              {draft.mailSubject ? (
                <p className="truncate text-[11.5px] font-medium text-ink-soft">{draft.mailSubject}</p>
              ) : null}
            </div>
          </div>
        ) : null}

        <label className={cn(LABEL, "mt-3")} htmlFor="new-task-title">
          Intitulé
        </label>
        <TextInput
          id="new-task-title"
          data-initial-focus
          className={FIELD}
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

        <label className={cn(LABEL, "mt-4")} htmlFor="new-task-due">
          Échéance
        </label>
        <div className={cn(FIELD, "flex items-center gap-2")}>
          <TextInput
            id="new-task-due"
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
          {[
            { label: "Aujourd'hui", value: isoToday() },
            { label: "Demain", value: isoToday(1) },
            { label: "Sans échéance", value: "" },
          ].map((shortcut) => (
            <DChip
              key={shortcut.label}
              active={dueDate === shortcut.value}
              onClick={() => setDueDate(shortcut.value)}
            >
              {shortcut.label}
            </DChip>
          ))}
        </div>

        <label className={cn(LABEL, "mt-4")} htmlFor="new-task-assignee">
          Assignée à
        </label>
        <AssigneePicker
          id="new-task-assignee"
          listId="new-task-team-members"
          variant="desktop"
          value={assignee}
          onChange={setAssignee}
          inputClassName={cn(DESKTOP_INPUT_CLASS, FIELD)}
        />

        <p className={cn(LABEL, "mt-4")}>État</p>
        <div className="mt-1.5 flex flex-wrap gap-1 max-sm:max-w-[320px] sm:gap-1.5">
          {visibleKanbanStates(kanban).map((entry) => {
            const active = entry.id === state;
            return (
              <DChip
                key={entry.id}
                active={active}
                className="max-w-full max-sm:h-7 max-sm:px-2"
                onClick={() => setState(entry.id)}
              >
                <span
                  className={cn("size-1.5 rounded-full", active ? "bg-accent-contrast/80" : entry.dot)}
                />
                <span className="truncate">{columnLabelFor(kanban, entry.id)}</span>
              </DChip>
            );
          })}
        </div>

        {environments.enabled ? (
          <>
            <p className={cn(LABEL, "mt-4")}>Environnement</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <DChip active={!environment} onClick={() => setEnvironment("")}>
                Commun
              </DChip>
              {environments.items.map((env) => {
                const active = environment === env.id;
                const style = environmentToneStyle(env.tone);
                return (
                  <DChip key={env.id} active={active} className="max-w-full" onClick={() => setEnvironment(env.id)}>
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        active ? "bg-accent-contrast/80" : style.dot,
                      )}
                    />
                    <span className="truncate">{env.name}</span>
                  </DChip>
                );
              })}
            </div>
          </>
        ) : null}

        <label className={cn(LABEL, "mt-4")} htmlFor="new-task-description">
          Description
        </label>
        <TextArea
          id="new-task-description"
          className={cn(FIELD, "block h-[58px] sm:h-20")}
          value={description}
          placeholder="Contexte, liens, pièces jointes…"
          onChange={(event) => setDescription(event.target.value)}
        />

        <div className="mt-4 flex items-center justify-end gap-2">
          <DButton variant="plain" onClick={onClose}>
            Annuler
          </DButton>
          <DButton variant="primary" onClick={submit} disabled={!valid}>
            <Check className="size-4" strokeWidth={3} />
            Créer la tâche
          </DButton>
        </div>
      </motion.div>
    </div>
  );
}
