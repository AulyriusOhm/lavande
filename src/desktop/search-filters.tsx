import { useState } from "react";
import { DChip, TextInput } from "@/desktop/ui";
import { parseSearchQuery, type SearchCriteria } from "@/lib/search-query";

const fields = [["from", "De"], ["to", "À"], ["subject", "Objet"]] as const;
const flags = [["unread", "Non lus", "is:unread"], ["hasAttachment", "Avec fichier", "has:attachment"]] as const;

// Garder les guillemets et les positions pour éditer un seul opérateur sans réécrire le texte libre.
const token = /(?:[^\s"]|"[^"]*"?)+/g;

function without(query: string, ...keys: (keyof SearchCriteria)[]) {
  return Array.from(query.matchAll(token), ([value]) => value)
    .filter((value) => {
      const parsed = parseSearchQuery(value);
      return !keys.some((key) => parsed[key]);
    })
    .join(" ");
}

export function SearchFilters({ query, criteria, onApply }: {
  query: string;
  criteria: SearchCriteria;
  onApply: (value: string, start?: number, end?: number) => void;
}) {
  const [panel, setPanel] = useState<"date" | "syntax" | null>(null);

  const apply = (value: string, start?: number, end?: number) => {
    setPanel(null);
    onApply(value, start, end);
  };

  const editField = (field: typeof fields[number][0]) => {
    const prefix = `${field}:`;
    const match = Array.from(query.matchAll(token)).reverse().find(([value]) => value.toLowerCase().startsWith(prefix));
    if (!match) return apply(`${query.trim()} ${prefix}`.trim());
    apply(query, match.index + prefix.length, match.index + match[0].length);
  };

  return (
    <div className="max-h-[36vh] shrink-0 overflow-y-auto border-b border-line px-4 pt-1 pb-4 text-[12px] font-semibold text-ink-soft">
      <div className="flex flex-wrap items-center gap-2">
        {fields.map(([field, label]) => (
          <DChip key={field} active={Boolean(criteria[field])} onClick={() => editField(field)} className="rounded-lg">
            {label}…
          </DChip>
        ))}
        {flags.map(([field, label, operator]) => (
          <DChip
            key={field}
            active={Boolean(criteria[field])}
            onClick={() => apply(criteria[field] ? without(query, field) : `${query.trim()} ${operator}`.trim())}
            className="rounded-lg"
          >
            {label}
          </DChip>
        ))}
        <DChip
          active={Boolean(criteria.before || criteria.after)}
          aria-expanded={panel === "date"}
          onClick={() => setPanel(panel === "date" ? null : "date")}
          className="rounded-lg"
        >
          Date…
        </DChip>
        <button
          type="button"
          aria-expanded={panel === "syntax"}
          onClick={() => setPanel(panel === "syntax" ? null : "syntax")}
          className="focus-ring ml-auto rounded-lg px-2 py-1.5 text-accent-ink"
        >
          Syntaxe avancée <span aria-hidden="true">{panel === "syntax" ? "−" : "›"}</span>
        </button>
      </div>
      {panel === "syntax" && (
        <p className="mt-3 leading-relaxed">
          Combine les filtres : <code>from:marc to:camille subject:"devis signé" in:inbox</code>,{" "}
          <code>is:unread is:starred has:attachment</code>. Dates : <code>after:AAAA-MM-JJ</code> (inclus),{" "}
          <code>before:AAAA-MM-JJ</code> (exclu).
        </p>
      )}
      {panel === "date" && (
        <form
          key={query}
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const after = data.get("after");
            const before = data.get("before");
            const parts = [without(query, "after", "before")];
            if (after) parts.push(`after:${after}`);
            if (before) parts.push(`before:${before}`);
            apply(parts.join(" ").trim());
          }}
        >
          <label className="grid gap-1">
            À partir du
            <TextInput type="date" name="after" defaultValue={criteria.after} />
          </label>
          <label className="grid gap-1">
            Avant le
            <TextInput type="date" name="before" defaultValue={criteria.before} />
          </label>
          <button type="submit" className="focus-ring h-10 rounded-xl bg-accent px-3 text-accent-contrast">
            Appliquer
          </button>
        </form>
      )}
    </div>
  );
}
