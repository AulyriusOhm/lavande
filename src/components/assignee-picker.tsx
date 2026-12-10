import { UserRound } from "lucide-react";
import { allAssignablePeople } from "@/lib/team";
import { usePrefs } from "@/lib/prefs";
import { TeamDatalist } from "@/components/team-datalist";
import { cn } from "@/lib/utils";

/**
 * Champ d'assignation d'une tâche : saisie libre (avec datalist) + puces
 * cliquables en 1 clic pour « Personne », « Moi » (identité de Moi et mon équipe)
 * et chaque membre de l'équipe.
 */
export function AssigneePicker({
  id,
  listId,
  value,
  onChange,
  onBlur,
  inputClassName,
  variant = "desktop",
}: {
  id: string;
  listId: string;
  value: string;
  onChange: (next: string) => void;
  onBlur?: () => void;
  inputClassName?: string;
  variant?: "desktop" | "mobile";
}) {
  const prefs = usePrefs();
  const people = allAssignablePeople(prefs);
  const current = value.trim().toLowerCase();
  const chipHeight = variant === "mobile" ? "min-h-11 px-3 py-1 text-[11.5px]" : "h-7 px-2.5 text-[11px]";

  return (
    <>
      <input
        id={id}
        list={listId}
        value={value}
        placeholder="Personne"
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        className={inputClassName}
      />
      <TeamDatalist id={listId} />
      {people.length > 0 ? (
        <div
          data-testid="assignee-quick-pick"
          role="group"
          aria-label="Choisir une personne de l'équipe"
          className="mt-2 flex flex-wrap gap-1.5"
        >
          <button
            type="button"
            aria-pressed={current === ""}
            onClick={() => onChange("")}
            className={cn(
              "focus-ring inline-flex cursor-pointer items-center gap-1 rounded-full font-bold transition-colors",
              chipHeight,
              current === ""
                ? "bg-accent text-accent-contrast shadow-[0_6px_16px_-8px_var(--accent)]"
                : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
            )}
          >
            Personne
          </button>
          {people.map((person) => {
            const active = current === person.name.toLowerCase();
            return (
              <button
                key={`${person.isMe ? "me" : "member"}:${person.name}`}
                type="button"
                data-testid={person.isMe ? "assignee-pick-me" : `assignee-pick-${person.name}`}
                aria-pressed={active}
                onClick={() => onChange(person.name)}
                className={cn(
                  "focus-ring inline-flex cursor-pointer items-center gap-1 rounded-full font-bold transition-colors",
                  chipHeight,
                  active
                    ? "bg-accent text-accent-contrast shadow-[0_6px_16px_-8px_var(--accent)]"
                    : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
                )}
              >
                <UserRound className="size-2.5 shrink-0" strokeWidth={2.8} />
                <span>{person.name}</span>
                {person.isMe ? (
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-px text-[9px] font-extrabold uppercase",
                      active ? "bg-white/20 text-accent-contrast" : "bg-accent-soft text-accent-ink",
                    )}
                  >
                    Moi
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </>
  );
}
