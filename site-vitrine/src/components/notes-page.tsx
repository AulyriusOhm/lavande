import { Search } from "lucide-react";
import { useState } from "react";
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  RELEASE_HISTORY,
  formatReleaseDate,
  type ReleaseCategoryKind,
} from "@/lib/changelog";
import { Layout } from "@/components/layout";

function Inline({ text }: { text: string }) {
  return text.split(/(`[^`]+`|\*[^*]+\*)/g).map((part, index) => {
    if (part.startsWith("`")) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.startsWith("*")) return <em key={index}>{part.slice(1, -1)}</em>;
    return part;
  });
}

function normalize(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

export function NotesPage() {
  const [filter, setFilter] = useState<ReleaseCategoryKind | "all">("all");
  const [query, setQuery] = useState("");
  const term = normalize(query.trim());
  const entries = RELEASE_HISTORY.map((entry) => {
    const matches = normalize(`v${entry.version} ${entry.title ?? ""} ${entry.summary ?? ""}`).includes(term);
    const groups = entry.groups
      .filter((group) => filter === "all" || group.kind === filter)
      .map((group) =>
        matches || normalize(group.title).includes(term)
          ? group
          : {
              ...group,
              items: group.items.filter((item) => normalize(item.raw).includes(term)),
            },
      )
      .filter((group) => group.items.length);
    return { ...entry, groups };
  }).filter((entry) => entry.groups.length);

  return (
    <Layout>
      <div className="document notes">
        <h1>
          Notes de <em>version.</em>
        </h1>
        <div className="filters">
          <label>
            <Search />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Version, fonction, mot-clé…"
              aria-label="Rechercher dans les notes"
            />
          </label>
          <div className="choices" role="group" aria-label="Catégorie">
            <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
              Tout
            </button>
            {CATEGORY_ORDER.map((kind) => (
              <button key={kind} aria-pressed={filter === kind} onClick={() => setFilter(kind)}>
                {CATEGORY_LABELS[kind]}
              </button>
            ))}
          </div>
        </div>
        {!entries.length && <p role="status">Aucune version ne correspond à cette recherche.</p>}
        {entries.map((entry) => (
          <article id={`v${entry.version}`} key={entry.version}>
            <div className="date">
              <a href={`#v${entry.version}`}>v{entry.version}</a>
              <time dateTime={entry.date}>{formatReleaseDate(entry.date)}</time>
            </div>
            <h2>{entry.title ?? `Lavande ${entry.version}`}</h2>
            {entry.summary && (
              <p>
                <Inline text={entry.summary} />
              </p>
            )}
            {entry.groups.map((group) => (
              <section key={group.kind}>
                <h3>{group.title}</h3>
                <ul>
                  {group.items.map((item, index) => (
                    <li key={index}>
                      {item.title && (
                        <>
                          <strong>
                            <Inline text={item.title} />
                          </strong>{" "}
                          —{" "}
                        </>
                      )}
                      <Inline text={item.description} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </article>
        ))}
      </div>
    </Layout>
  );
}
