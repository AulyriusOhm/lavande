import { Fragment, useMemo, useState } from "react";
import { ChevronDown, ShieldCheck, Sparkles, TrendingUp, Wrench, type LucideIcon } from "lucide-react";
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  RELEASE_HISTORY,
  formatReleaseDate,
  type ReleaseCategoryKind,
  type ReleaseEntry,
  type ReleaseNoteGroup,
} from "@/lib/changelog";
import { cn } from "@/lib/utils";

type CategoryVisual = {
  icon: LucideIcon;
  badgeClass: string;
  singular: string;
  plural: string;
};

export const CATEGORY_VISUALS: Record<ReleaseCategoryKind, CategoryVisual> = {
  new: {
    icon: Sparkles,
    badgeClass: "bg-accent-soft text-accent-ink",
    singular: "nouveauté",
    plural: "nouveautés",
  },
  improved: {
    icon: TrendingUp,
    badgeClass: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
    singular: "amélioration",
    plural: "améliorations",
  },
  fixed: {
    icon: Wrench,
    badgeClass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
    singular: "correctif",
    plural: "correctifs",
  },
  security: {
    icon: ShieldCheck,
    badgeClass: "bg-amber-500/12 text-amber-700 dark:text-amber-300",
    singular: "sécurité",
    plural: "sécurité",
  },
};

export function categoryCountLabel(kind: ReleaseCategoryKind, count: number): string {
  const meta = CATEGORY_VISUALS[kind];
  return `${count} ${count > 1 ? meta.plural : meta.singular}`;
}

/** Rendu sûr des inline Markdown légers (`code` et *italique*) sans HTML brut. */
function InlineFormatted({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\*[^*]+\*)/g);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return (
            <code
              key={index}
              className="rounded-md bg-surface px-1 py-0.5 font-mono text-[10.5px] font-semibold text-ink"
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

/**
 * Affiche les catégories de notes de version en cartes séparées (Style A) :
 * pastille colorée sémantique, compteur et séparation nette entre chaque tâche.
 */
export function ReleaseNotesGroups({
  groups,
  summary,
  className,
}: {
  groups: readonly ReleaseNoteGroup[];
  summary?: string;
  className?: string;
}) {
  if (!summary && groups.length === 0) return null;

  return (
    <div className={cn("space-y-2.5", className)}>
      {summary ? (
        <p className="text-[12px] leading-relaxed font-medium text-ink-soft">
          <InlineFormatted text={summary} />
        </p>
      ) : null}

      {groups.map((group, groupIndex) => {
        const visual = CATEGORY_VISUALS[group.kind];
        const Icon = visual.icon;
        return (
          <section
            key={`${group.title}-${groupIndex}`}
            aria-label={group.title}
            className="rounded-[18px] border border-line bg-surface-2/80 p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold tracking-[0.07em] uppercase",
                  visual.badgeClass,
                )}
              >
                <Icon className="size-3" strokeWidth={2.3} />
                {group.title}
              </span>
              <span className="text-[10.5px] font-bold text-ink-muted tabular-nums">
                {group.items.length}
              </span>
            </div>

            <ul className="mt-2 divide-y divide-line/80">
              {group.items.map((item, itemIndex) => (
                <li
                  key={`${group.title}-${itemIndex}`}
                  className="py-2 first:pt-1 last:pb-0"
                >
                  {item.title ? (
                    <>
                      <p className="text-[12px] leading-snug font-bold text-ink">
                        <InlineFormatted text={item.title} />
                      </p>
                      {item.description ? (
                        <p className="mt-0.5 text-[11.5px] leading-relaxed font-medium text-ink-soft">
                          <InlineFormatted text={item.description} />
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <p className="text-[12px] leading-relaxed font-medium text-ink-soft">
                      <InlineFormatted text={item.description} />
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

const DEFAULT_VISIBLE = 5;
const LOAD_STEP = 15;

/**
 * Accordéon intégré d'historique des versions pour *Réglages → Mise à jour*
 * (PC, mobile et webmail). La version installée est ouverte par défaut.
 */
export function ReleaseHistory({
  installedVersion,
  releases = RELEASE_HISTORY,
  variant = "desktop",
  initialVisible = DEFAULT_VISIBLE,
}: {
  installedVersion: string;
  releases?: readonly ReleaseEntry[];
  variant?: "desktop" | "mobile";
  initialVisible?: number;
}) {
  const normalizedInstalled = installedVersion.trim().replace(/^v/i, "");
  const defaultOpen = useMemo(() => {
    const match = releases.find((entry) => entry.version === normalizedInstalled);
    const initial = match?.version ?? releases[0]?.version;
    return initial ? new Set<string>([initial]) : new Set<string>();
  }, [releases, normalizedInstalled]);

  const [openVersions, setOpenVersions] = useState<Set<string>>(defaultOpen);
  const [filter, setFilter] = useState<"all" | ReleaseCategoryKind>("all");
  const [visibleCount, setVisibleCount] = useState(initialVisible);

  const availableKinds = useMemo(() => {
    const present = new Set<ReleaseCategoryKind>();
    for (const entry of releases) {
      for (const group of entry.groups) present.add(group.kind);
    }
    return CATEGORY_ORDER.filter((kind) => present.has(kind));
  }, [releases]);

  const filteredReleases = useMemo(() => {
    if (filter === "all") return releases;
    return releases
      .map((entry) => ({
        ...entry,
        groups: entry.groups.filter((group) => group.kind === filter),
      }))
      .filter((entry) => entry.groups.length > 0);
  }, [releases, filter]);

  const displayed = filteredReleases.slice(0, visibleCount);
  const remaining = Math.max(0, filteredReleases.length - displayed.length);

  const toggleVersion = (version: string) => {
    setOpenVersions((prev) => {
      const next = new Set(prev);
      if (next.has(version)) next.delete(version);
      else next.add(version);
      return next;
    });
  };

  if (releases.length === 0) return null;

  const mobile = variant === "mobile";

  return (
    <div className="space-y-2.5" data-testid="release-history">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[10.5px] font-extrabold tracking-[0.12em] text-ink-muted uppercase">
          Historique des versions
        </p>
        <span className="text-[11px] font-semibold text-ink-muted tabular-nums">
          {filteredReleases.length}{" "}
          {filteredReleases.length > 1 ? "versions" : "version"}
        </span>
      </div>

      {availableKinds.length > 1 ? (
        <div
          role="group"
          aria-label="Filtrer l'historique par catégorie"
          className="flex flex-wrap gap-1.5"
        >
          <button
            type="button"
            aria-pressed={filter === "all"}
            onClick={() => {
              setFilter("all");
              setVisibleCount(initialVisible);
            }}
            className={cn(
              "focus-ring rounded-full px-3 text-[11px] font-bold transition-colors",
              mobile ? "min-h-9" : "h-7",
              filter === "all"
                ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                : "border border-line bg-surface text-ink-soft hover:border-accent-ring hover:text-ink",
            )}
          >
            Tout
          </button>
          {availableKinds.map((kind) => {
            const active = filter === kind;
            const Icon = CATEGORY_VISUALS[kind].icon;
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setFilter(kind);
                  setVisibleCount(initialVisible);
                }}
                className={cn(
                  "focus-ring inline-flex items-center gap-1 rounded-full px-3 text-[11px] font-bold transition-colors",
                  mobile ? "min-h-9" : "h-7",
                  active
                    ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                    : "border border-line bg-surface text-ink-soft hover:border-accent-ring hover:text-ink",
                )}
              >
                <Icon className="size-3" strokeWidth={2.2} />
                {CATEGORY_LABELS[kind]}
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="space-y-2">
        {displayed.map((entry) => {
          const isOpen = openVersions.has(entry.version);
          const isInstalled = entry.version === normalizedInstalled;
          return (
            <div
              key={entry.version}
              className="overflow-hidden rounded-[18px] border border-line bg-surface"
            >
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleVersion(entry.version)}
                className={cn(
                  "focus-ring flex w-full items-center justify-between gap-2 bg-surface-2/70 px-3.5 text-left transition-colors hover:bg-surface-2",
                  mobile ? "min-h-12 py-2.5" : "py-2.5",
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[13px] font-extrabold tracking-[-0.02em] text-ink tabular-nums">
                      v{entry.version}
                    </span>
                    {isInstalled ? (
                      <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-extrabold text-accent-ink">
                        Installée
                      </span>
                    ) : null}
                    {entry.title ? (
                      <span className="truncate text-[11.5px] font-semibold text-ink-soft">
                        {entry.title}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 text-[11px] font-semibold text-ink-muted tabular-nums">
                  <span>{formatReleaseDate(entry.date)}</span>
                  <ChevronDown
                    className={cn(
                      "size-4 transition-transform duration-200",
                      isOpen && "rotate-180 text-accent-ink",
                    )}
                    strokeWidth={2.2}
                  />
                </div>
              </button>

              {isOpen ? (
                <div className="border-t border-line/80 bg-surface p-3">
                  <ReleaseNotesGroups
                    summary={filter === "all" ? entry.summary : undefined}
                    groups={entry.groups}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {remaining > 0 ? (
        <div className="flex flex-wrap gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => setVisibleCount((count) => count + LOAD_STEP)}
            className={cn(
              "focus-ring flex-1 rounded-[14px] border border-dashed border-line bg-transparent px-3 text-[11.5px] font-bold text-accent-ink transition-colors hover:border-accent-ring hover:bg-accent-soft/40",
              mobile ? "min-h-10 py-2" : "py-2",
            )}
          >
            Afficher les versions plus anciennes ({remaining})
          </button>
          {remaining > LOAD_STEP ? (
            <button
              type="button"
              onClick={() => setVisibleCount(filteredReleases.length)}
              className={cn(
                "focus-ring rounded-[14px] border border-line bg-surface-2/60 px-3 text-[11.5px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-ink",
                mobile ? "min-h-10 py-2" : "py-2",
              )}
            >
              Tout voir
            </button>
          ) : null}
        </div>
      ) : filteredReleases.length > initialVisible ? (
        <button
          type="button"
          onClick={() => setVisibleCount(initialVisible)}
          className="focus-ring w-full rounded-[14px] border border-line bg-surface-2/40 py-1.5 text-[11px] font-bold text-ink-muted transition-colors hover:text-ink"
        >
          Réduire l'historique
        </button>
      ) : null}
    </div>
  );
}
