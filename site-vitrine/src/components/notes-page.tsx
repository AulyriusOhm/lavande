import { Fragment, useMemo, useState } from "react";

import { Icon } from "@/components/icons";
import { useTheme } from "@/hooks/useTheme";
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  RELEASE_HISTORY,
  formatReleaseDate,
  type ReleaseCategoryKind,
} from "@/lib/changelog";
import { container } from "@/lib/layout";
import { cn } from "@/lib/utils";

const BADGE_CLASSES: Record<ReleaseCategoryKind, string> = {
  new: "bg-accent-soft text-accent-ink",
  improved: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  fixed: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  security: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
};

function InlineText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\*[^*]+\*)/g);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return (
            <code
              key={index}
              className="rounded-md border border-line bg-surface px-1.5 py-0.5 font-mono text-[0.84em] text-ink"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
          return (
            <em key={index} className="italic">
              {part.slice(1, -1)}
            </em>
          );
        }
        return <Fragment key={index}>{part}</Fragment>;
      })}
    </>
  );
}

export function NotesPage() {
  const { theme, toggle } = useTheme();
  const nextTheme = theme === "dark" ? "clair" : "sombre";
  const [filter, setFilter] = useState<"all" | ReleaseCategoryKind>("all");
  const [query, setQuery] = useState("");

  const normalizedQuery = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    return RELEASE_HISTORY.map((entry) => {
      const groups = entry.groups
        .filter((group) => filter === "all" || group.kind === filter)
        .map((group) => {
          if (!normalizedQuery) return group;
          const versionMatch =
            entry.version.toLowerCase().includes(normalizedQuery) ||
            (entry.title ?? "").toLowerCase().includes(normalizedQuery) ||
            (entry.summary ?? "").toLowerCase().includes(normalizedQuery);
          if (versionMatch) return group;
          return {
            ...group,
            items: group.items.filter(
              (item) =>
                item.raw.toLowerCase().includes(normalizedQuery) ||
                group.title.toLowerCase().includes(normalizedQuery),
            ),
          };
        })
        .filter((group) => group.items.length > 0);
      return { ...entry, groups };
    }).filter((entry) => entry.groups.length > 0);
  }, [filter, normalizedQuery]);

  const latest = RELEASE_HISTORY[0];

  return (
    <>
      <a
        href="#contenu"
        className="sr-only rounded-b-xl bg-accent-strong px-4 py-2.5 text-sm font-bold text-white no-underline focus:not-sr-only focus:fixed focus:top-0 focus:left-1/2 focus:z-[70] focus:-translate-x-1/2"
      >
        Aller au contenu
      </a>

      <header className="border-b border-line">
        <div className={`${container} flex min-h-[4.4rem] items-center gap-3`}>
          <a href="/" className="inline-flex items-center gap-2.5 text-ink no-underline">
            <img
              src={`${import.meta.env.BASE_URL}favicon.svg`}
              alt=""
              aria-hidden="true"
              className="size-9 rounded-xl shadow-[0_8px_20px_-8px_var(--glow)]"
            />
            <span className="text-[1.05rem] font-extrabold tracking-[-0.025em]">Lavande</span>
          </a>

          <div className="ml-auto flex items-center gap-2">
            <a
              href="/#telecharger"
              className="hidden items-center gap-1.5 rounded-full bg-[linear-gradient(135deg,var(--accent-strong),var(--accent-deep))] px-4 py-2 text-[0.84rem] font-bold text-white no-underline sm:inline-flex"
            >
              <Icon name="download" className="size-4" />
              Télécharger
            </a>
            <a
              href="/"
              className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/80 px-4 py-2 text-[0.84rem] font-semibold text-ink-soft no-underline transition-colors hover:border-accent-ring hover:bg-surface-2 hover:text-ink"
            >
              <Icon name="chevronLeft" className="size-4" />
              Retour au site
            </a>
            <button
              type="button"
              onClick={toggle}
              aria-pressed={theme === "light"}
              aria-label={`Passer en thème ${nextTheme}`}
              title={`Thème ${nextTheme}`}
              className="grid size-10 place-items-center rounded-full border border-line bg-surface/80 text-ink-soft transition-colors hover:border-accent-ring hover:bg-surface-2 hover:text-ink"
            >
              <Icon name={theme === "dark" ? "sun" : "moon"} className="size-[1.15rem]" />
            </button>
          </div>
        </div>
      </header>

      <main id="contenu" className={cn(container, "py-12 sm:py-16")}>
        <div className="max-w-[52rem]">
          <p className="text-[0.72rem] font-extrabold tracking-[0.14em] text-accent-ink uppercase">
            Historique des mises à jour
          </p>
          <h1 className="mt-4 text-[clamp(2rem,5vw,2.9rem)] text-ink">Notes de version</h1>
          <p className="mt-4 text-[1.05rem] leading-relaxed text-ink-soft">
            Toutes les nouveautés, améliorations, correctifs et mesures de sécurité publiés pour Lavande
            {latest ? ` — de la v${RELEASE_HISTORY[RELEASE_HISTORY.length - 1]?.version} jusqu'à la v${latest.version}` : ""}.
          </p>

          <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div role="group" aria-label="Filtrer par catégorie" className="flex flex-wrap gap-1.5">
              <button
                type="button"
                aria-pressed={filter === "all"}
                onClick={() => setFilter("all")}
                className={cn(
                  "rounded-full px-3.5 py-1.5 text-[0.8rem] font-bold transition-colors",
                  filter === "all"
                    ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                    : "border border-line bg-surface/70 text-ink-soft hover:border-accent-ring hover:text-ink",
                )}
              >
                Tout ({RELEASE_HISTORY.length})
              </button>
              {CATEGORY_ORDER.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={filter === kind}
                  onClick={() => setFilter(kind)}
                  className={cn(
                    "rounded-full px-3.5 py-1.5 text-[0.8rem] font-bold transition-colors",
                    filter === kind
                      ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                      : "border border-line bg-surface/70 text-ink-soft hover:border-accent-ring hover:text-ink",
                  )}
                >
                  {CATEGORY_LABELS[kind]}
                </button>
              ))}
            </div>

            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Rechercher une version ou une fonction…"
              aria-label="Rechercher dans les notes de version"
              className="w-full rounded-full border border-line bg-surface/80 px-4 py-2 text-[0.84rem] font-medium text-ink placeholder:text-ink-muted focus:border-accent-ring focus:outline-none sm:w-64"
            />
          </div>

          <div className="mt-10 space-y-6">
            {filtered.map((entry) => {
              const isLatest = latest?.version === entry.version;
              return (
                <article
                  key={entry.version}
                  id={`v${entry.version}`}
                  className={cn(
                    "scroll-mt-24 rounded-3xl border p-6 sm:p-7",
                    isLatest
                      ? "border-accent-ring/70 bg-[linear-gradient(160deg,var(--accent-soft),var(--surface)_42%)]"
                      : "border-line bg-surface/60",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <a
                        href={`#v${entry.version}`}
                        className="text-[1.3rem] font-extrabold tracking-[-0.03em] text-ink no-underline tabular-nums hover:text-accent-ink"
                      >
                        v{entry.version}
                      </a>
                      {isLatest ? (
                        <span className="rounded-full bg-accent/90 px-2.5 py-0.5 text-[0.68rem] font-extrabold tracking-[0.08em] text-white uppercase">
                          Dernière version
                        </span>
                      ) : null}
                    </div>
                    <time dateTime={entry.date} className="text-[0.82rem] font-semibold text-ink-muted tabular-nums">
                      {formatReleaseDate(entry.date)}
                    </time>
                  </div>

                  {entry.title ? (
                    <h2 className="mt-2 text-[1.08rem] font-extrabold tracking-[-0.02em] text-ink">
                      {entry.title}
                    </h2>
                  ) : null}

                  {entry.summary ? (
                    <p className="mt-2 text-[0.94rem] leading-relaxed text-ink-soft">
                      <InlineText text={entry.summary} />
                    </p>
                  ) : null}

                  <div className="mt-5 space-y-3">
                    {entry.groups.map((group, idx) => (
                      <section
                        key={`${entry.version}-${group.title}-${idx}`}
                        className="rounded-2xl border border-line bg-surface-2/75 p-4"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={cn(
                              "inline-flex items-center rounded-full px-2.5 py-0.5 text-[0.68rem] font-extrabold tracking-[0.08em] uppercase",
                              BADGE_CLASSES[group.kind],
                            )}
                          >
                            {group.title}
                          </span>
                          <span className="text-[0.75rem] font-bold text-ink-muted tabular-nums">
                            {group.items.length}
                          </span>
                        </div>
                        <ul className="mt-2.5 divide-y divide-line/80">
                          {group.items.map((item, itemIdx) => (
                            <li key={itemIdx} className="py-2.5 first:pt-1 last:pb-0">
                              {item.title ? (
                                <>
                                  <p className="text-[0.9rem] font-bold text-ink">
                                    <InlineText text={item.title} />
                                  </p>
                                  <p className="mt-0.5 text-[0.86rem] leading-relaxed text-ink-soft">
                                    <InlineText text={item.description} />
                                  </p>
                                </>
                              ) : (
                                <p className="text-[0.88rem] leading-relaxed text-ink-soft">
                                  <InlineText text={item.description} />
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                      </section>
                    ))}
                  </div>
                </article>
              );
            })}

            {filtered.length === 0 ? (
              <div className="rounded-2xl border border-line bg-surface/60 p-8 text-center text-sm text-ink-muted">
                Aucune version ne correspond à ce filtre.
              </div>
            ) : null}
          </div>
        </div>
      </main>

      <footer className="mt-8 border-t border-line bg-surface/30">
        <div className={`${container} flex flex-col gap-2 py-6 text-[0.82rem] text-ink-muted sm:flex-row sm:justify-between`}>
          <p>© {new Date().getFullYear()} Lavande · auto-hébergé</p>
          <p className="flex flex-wrap gap-x-4 gap-y-1">
            <a href="/" className="font-semibold text-ink-soft no-underline hover:text-ink">
              Accueil
            </a>
            <a href="/confidentialite" className="font-semibold text-ink-soft no-underline hover:text-ink">
              Confidentialité
            </a>
            <a href="/updates/latest.json" className="font-semibold text-ink-soft no-underline hover:text-ink">
              Manifeste de mise à jour
            </a>
          </p>
        </div>
      </footer>
    </>
  );
}
