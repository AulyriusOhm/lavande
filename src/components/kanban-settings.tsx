import { Gauge, RotateCcw, Sparkles, UserRound } from "lucide-react";
import { TASK_STATES, type TaskState } from "@/lib/tasks";
import {
  defaultKanbanColumns,
  visibleKanbanStates,
  type KanbanDefaultAssignee,
  type KanbanDensity,
  type KanbanSortMode,
} from "@/lib/kanban";
import { primaryMyName } from "@/lib/team";
import { usePrefs } from "@/lib/prefs";
import { SwitchTrack, ToggleRow } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

const SORT_OPTIONS: { value: KanbanSortMode; label: string }[] = [
  { value: "auto", label: "Par défaut" },
  { value: "due", label: "Par échéance" },
  { value: "progress", label: "Par progression" },
  { value: "title", label: "Par titre" },
];

const DENSITY_OPTIONS: { value: KanbanDensity; label: string; hint: string }[] = [
  { value: "comfortable", label: "Confortable", hint: "Titre, contexte et badges" },
  { value: "compact", label: "Compact", hint: "Plus de cartes visibles par colonne" },
];

export function KanbanSettings({ variant = "desktop" }: { variant?: "desktop" | "mobile" }) {
  const prefs = usePrefs();
  const { kanban, setKanban, resetKanban } = prefs;
  const visible = visibleKanbanStates(kanban);
  const myName = primaryMyName(prefs);
  const cardClass =
    variant === "desktop"
      ? "rounded-[22px] border border-line bg-surface"
      : "mx-5 rounded-[24px] border border-line bg-surface";
  const labelClass =
    "text-[10.5px] font-bold tracking-[0.14em] text-ink-muted uppercase";

  const updateColumn = (
    id: TaskState,
    patch: Partial<{ visible: boolean; label: string; wipLimit?: number }>,
  ) => {
    setKanban((current) => {
      const target = current.columns[id];
      const nextVisible = patch.visible ?? target.visible;
      // Empêche de masquer la dernière colonne visible et bascule defaultState si masquée
      let nextDefault = current.defaultState;
      if (!nextVisible) {
        const remaining = TASK_STATES.filter(
          (state) => state.id !== id && current.columns[state.id].visible,
        );
        if (remaining.length === 0) return current;
        if (nextDefault === id) nextDefault = remaining[0].id;
      }
      return {
        ...current,
        defaultState: nextDefault,
        columns: {
          ...current.columns,
          [id]: {
            ...target,
            ...patch,
          },
        },
      };
    });
  };

  return (
    <div className="space-y-4">
      <div className={cn(cardClass, "overflow-hidden")}>
        <div className="flex items-center justify-between gap-2 border-b border-line/80 px-4 py-3">
          <div>
            <p className="text-[13px] font-extrabold text-ink">Colonnes du Kanban</p>
            <p className="text-[11px] font-medium text-ink-muted">
              Affiche, renomme ou limite le nombre de tâches en cours (WIP) par colonne.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              setKanban((current) => ({
                ...current,
                columns: defaultKanbanColumns(),
              }))
            }
            className="focus-ring inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-line bg-surface-2/60 px-2.5 py-1.5 text-[11px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-ink"
          >
            <RotateCcw className="size-3" />
            Réinitialiser
          </button>
        </div>

        <div className="divide-y divide-line/70">
          {TASK_STATES.map((state) => {
            const col = kanban.columns[state.id];
            const isOnlyVisible = col.visible && visible.length === 1;
            return (
              <div
                key={state.id}
                data-testid={`kanban-col-setting-${state.id}`}
                className="flex flex-wrap items-center gap-2.5 px-4 py-2.5"
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={col.visible}
                  aria-label={`Afficher la colonne ${state.label}`}
                  disabled={isOnlyVisible}
                  onClick={() => updateColumn(state.id, { visible: !col.visible })}
                  className="focus-ring shrink-0 cursor-pointer rounded-full disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <SwitchTrack checked={col.visible} />
                </button>
                <span className={cn("size-2 shrink-0 rounded-full", state.dot)} />
                <input
                  type="text"
                  aria-label={`Nom de la colonne ${state.label}`}
                  value={col.label}
                  maxLength={32}
                  placeholder={state.label}
                  onChange={(event) => updateColumn(state.id, { label: event.target.value })}
                  className={cn(
                    "focus-ring h-9 min-w-[130px] flex-1 rounded-xl border border-line bg-surface-2/40 px-2.5 text-[12.5px] font-bold text-ink placeholder:text-ink-muted",
                    !col.visible && "opacity-55",
                  )}
                />
                <label className="flex shrink-0 items-center gap-1.5 text-[11px] font-semibold text-ink-muted">
                  <span>WIP max</span>
                  <input
                    type="number"
                    min={0}
                    max={99}
                    aria-label={`Limite WIP de la colonne ${state.label}`}
                    value={col.wipLimit ?? ""}
                    placeholder="∞"
                    onChange={(event) => {
                      const raw = event.target.value.trim();
                      const num = raw === "" ? 0 : Number(raw);
                      updateColumn(state.id, {
                        wipLimit: Number.isFinite(num) && num > 0 ? Math.min(99, Math.floor(num)) : undefined,
                      });
                    }}
                    className="focus-ring h-9 w-16 rounded-xl border border-line bg-surface-2/40 px-2 text-center text-[12px] font-bold text-ink tabular-nums placeholder:text-ink-muted"
                  />
                </label>
              </div>
            );
          })}
        </div>
      </div>

      <div className={cn(cardClass, "space-y-4 p-4")}>
        <div>
          <p className={labelClass}>Densité des cartes</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {DENSITY_OPTIONS.map((option) => {
              const active = kanban.density === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setKanban({ density: option.value })}
                  className={cn(
                    "focus-ring cursor-pointer rounded-2xl border px-3 py-2.5 text-left transition-colors",
                    active
                      ? "border-accent-ring bg-accent-soft/70 text-accent-ink"
                      : "border-line bg-surface-2/30 text-ink hover:border-accent-ring/60",
                  )}
                >
                  <span className="block text-[12.5px] font-extrabold">{option.label}</span>
                  <span className="mt-0.5 block text-[11px] font-medium text-ink-muted">
                    {option.hint}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className={labelClass}>Tri par défaut</span>
            <select
              aria-label="Tri par défaut du Kanban"
              value={kanban.defaultSort}
              onChange={(event) => setKanban({ defaultSort: event.target.value as KanbanSortMode })}
              className="focus-ring mt-1.5 h-10 w-full cursor-pointer rounded-xl border border-line bg-surface-2/40 px-3 text-[12.5px] font-bold text-ink"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className={labelClass}>Colonne des nouvelles tâches</span>
            <select
              aria-label="Colonne par défaut des nouvelles tâches"
              value={kanban.defaultState}
              onChange={(event) => setKanban({ defaultState: event.target.value as TaskState })}
              className="focus-ring mt-1.5 h-10 w-full cursor-pointer rounded-xl border border-line bg-surface-2/40 px-3 text-[12.5px] font-bold text-ink"
            >
              {visible.map((state) => (
                <option key={state.id} value={state.id}>
                  {kanban.columns[state.id].label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div>
          <p className={labelClass}>Assignation par défaut des nouvelles tâches</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {(
              [
                { value: "none", label: "Personne" },
                {
                  value: "me",
                  label: myName ? `Moi (${myName})` : "Moi (renseigne ton identité dans Moi et mon équipe)",
                },
              ] as { value: KanbanDefaultAssignee; label: string }[]
            ).map((option) => {
              const active = kanban.defaultAssignee === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setKanban({ defaultAssignee: option.value })}
                  className={cn(
                    "focus-ring inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[11.5px] font-bold transition-colors",
                    active
                      ? "border-accent bg-accent text-accent-contrast"
                      : "border-line bg-surface-2/40 text-ink-soft hover:border-accent-ring",
                  )}
                >
                  {option.value === "me" ? <UserRound className="size-3.5" /> : null}
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className={cn(cardClass, "divide-y divide-line/80 overflow-hidden")}>
        <ToggleRow
          icon={<Sparkles className="size-4" />}
          label="Afficher les suggestions IA par défaut"
          hint="Déplie le bandeau de suggestions en haut du Kanban à l'ouverture"
          checked={kanban.showSuggestions}
          onChange={(value) => setKanban({ showSuggestions: value })}
        />
        <ToggleRow
          icon={<Gauge className="size-4" />}
          label="Afficher la barre de progression sur les cartes"
          hint="Montre le pourcentage d'avancement directement sur chaque carte"
          checked={kanban.showProgress}
          onChange={(value) => setKanban({ showProgress: value })}
        />
      </div>

      <div className={cn(variant === "mobile" && "px-5", "flex justify-end")}>
        <button
          type="button"
          onClick={resetKanban}
          className="focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] font-bold text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink"
        >
          <RotateCcw className="size-3.5" />
          Tout réinitialiser (Kanban)
        </button>
      </div>
    </div>
  );
}
