import { TASK_STATES, type TaskState } from "@/lib/tasks";

export type KanbanSortMode = "auto" | "due" | "progress" | "title";
export type KanbanDensity = "comfortable" | "compact";
export type KanbanDefaultAssignee = "none" | "me";

export type KanbanColumnPref = {
  visible: boolean;
  label: string;
  /** Nombre max de tâches souhaité dans la colonne ; absent ou 0 = illimité. */
  wipLimit?: number;
};

export type KanbanPrefs = {
  columns: Record<TaskState, KanbanColumnPref>;
  defaultSort: KanbanSortMode;
  density: KanbanDensity;
  showSuggestions: boolean;
  showProgress: boolean;
  defaultState: TaskState;
  defaultAssignee: KanbanDefaultAssignee;
};

export function defaultKanbanColumns(): Record<TaskState, KanbanColumnPref> {
  return {
    todo: { visible: true, label: "À faire" },
    doing: { visible: true, label: "En cours" },
    waiting: { visible: true, label: "En attente" },
    review: { visible: true, label: "À valider" },
    done: { visible: true, label: "Fait" },
  };
}

export const DEFAULT_KANBAN: KanbanPrefs = {
  columns: defaultKanbanColumns(),
  defaultSort: "auto",
  density: "comfortable",
  showSuggestions: true,
  showProgress: true,
  defaultState: "todo",
  defaultAssignee: "none",
};

const VALID_STATES = new Set<TaskState>(TASK_STATES.map((entry) => entry.id));
const VALID_SORTS = new Set<KanbanSortMode>(["auto", "due", "progress", "title"]);
const VALID_DENSITIES = new Set<KanbanDensity>(["comfortable", "compact"]);
const VALID_ASSIGNEES = new Set<KanbanDefaultAssignee>(["none", "me"]);

export function parseKanbanPrefs(raw: unknown): KanbanPrefs {
  const defaults = defaultKanbanColumns();
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_KANBAN, columns: defaults };
  }
  const obj = raw as Record<string, unknown>;
  const rawCols = obj.columns && typeof obj.columns === "object"
    ? (obj.columns as Record<string, unknown>)
    : {};

  const columns = { ...defaults };
  for (const state of TASK_STATES) {
    const entry = rawCols[state.id];
    if (entry && typeof entry === "object") {
      const col = entry as Record<string, unknown>;
      const label =
        typeof col.label === "string" && col.label.trim()
          ? col.label.trim().slice(0, 32)
          : state.label;
      const visible = typeof col.visible === "boolean" ? col.visible : true;
      const wipRaw = typeof col.wipLimit === "number" ? Math.floor(col.wipLimit) : 0;
      const wipLimit = Number.isFinite(wipRaw) && wipRaw > 0 ? Math.min(wipRaw, 99) : undefined;
      columns[state.id] = { visible, label, ...(wipLimit ? { wipLimit } : {}) };
    }
  }

  // Garantir au moins une colonne visible
  if (!TASK_STATES.some((state) => columns[state.id].visible)) {
    columns.todo = { ...columns.todo, visible: true };
  }

  const defaultSort =
    typeof obj.defaultSort === "string" && VALID_SORTS.has(obj.defaultSort as KanbanSortMode)
      ? (obj.defaultSort as KanbanSortMode)
      : DEFAULT_KANBAN.defaultSort;

  const density =
    typeof obj.density === "string" && VALID_DENSITIES.has(obj.density as KanbanDensity)
      ? (obj.density as KanbanDensity)
      : DEFAULT_KANBAN.density;

  const showSuggestions =
    typeof obj.showSuggestions === "boolean" ? obj.showSuggestions : DEFAULT_KANBAN.showSuggestions;

  const showProgress =
    typeof obj.showProgress === "boolean" ? obj.showProgress : DEFAULT_KANBAN.showProgress;

  const rawDefaultState =
    typeof obj.defaultState === "string" && VALID_STATES.has(obj.defaultState as TaskState)
      ? (obj.defaultState as TaskState)
      : DEFAULT_KANBAN.defaultState;
  const firstVisible = TASK_STATES.find((state) => columns[state.id].visible)?.id ?? "todo";
  const defaultState = columns[rawDefaultState].visible ? rawDefaultState : firstVisible;

  const defaultAssignee =
    typeof obj.defaultAssignee === "string" &&
    VALID_ASSIGNEES.has(obj.defaultAssignee as KanbanDefaultAssignee)
      ? (obj.defaultAssignee as KanbanDefaultAssignee)
      : DEFAULT_KANBAN.defaultAssignee;

  return {
    columns,
    defaultSort,
    density,
    showSuggestions,
    showProgress,
    defaultState,
    defaultAssignee,
  };
}

export function visibleKanbanStates(prefs: KanbanPrefs) {
  const list = TASK_STATES.filter((state) => prefs.columns[state.id]?.visible !== false);
  return list.length > 0 ? list : [TASK_STATES[0]];
}

export function columnLabelFor(prefs: KanbanPrefs, state: TaskState): string {
  const custom = prefs.columns[state]?.label?.trim();
  if (custom) return custom;
  return TASK_STATES.find((entry) => entry.id === state)?.label ?? state;
}

export function columnWipLimit(prefs: KanbanPrefs, state: TaskState): number | undefined {
  const limit = prefs.columns[state]?.wipLimit;
  return typeof limit === "number" && limit > 0 ? limit : undefined;
}
