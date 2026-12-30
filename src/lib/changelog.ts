import changelogRaw from "../../CHANGELOG.md?raw";

export type ReleaseCategoryKind = "new" | "improved" | "fixed" | "security";

export type ReleaseNoteItem = {
  /** Titre court extrait de `**Titre** — Description` (absent sur les notes libres historiques). */
  title?: string;
  /** Explication orientée utilisateur (ou texte complet si aucun titre en gras). */
  description: string;
  /** Texte brut normalisé sans puce Markdown. */
  raw: string;
};

export type ReleaseNoteGroup = {
  kind: ReleaseCategoryKind;
  title: string;
  items: ReleaseNoteItem[];
};

export type ParsedReleaseNotes = {
  summary?: string;
  groups: ReleaseNoteGroup[];
};

export type ReleaseEntry = {
  version: string;
  date: string;
  title?: string;
  summary?: string;
  groups: ReleaseNoteGroup[];
};

export const CATEGORY_ORDER: readonly ReleaseCategoryKind[] = [
  "new",
  "improved",
  "fixed",
  "security",
];

export const CATEGORY_LABELS: Record<ReleaseCategoryKind, string> = {
  new: "Nouveautés",
  improved: "Améliorations",
  fixed: "Correctifs",
  security: "Sécurité",
};

const MONTHS_FR = [
  "janv.",
  "févr.",
  "mars",
  "avr.",
  "mai",
  "juin",
  "juil.",
  "août",
  "sept.",
  "oct.",
  "nov.",
  "déc.",
];

const DEFAULT_GROUP = CATEGORY_LABELS.new;

function stripHtmlComments(input: string): string {
  return input.replace(/<!--[\s\S]*?-->/g, "");
}

/** Déduit la catégorie sémantique d'un titre de section Markdown. */
export function categoryKindOf(heading: string): ReleaseCategoryKind {
  const normalized = heading
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (normalized.startsWith("correctif") || normalized.startsWith("correction") || normalized.startsWith("bug")) {
    return "fixed";
  }
  if (
    normalized.startsWith("amelioration") ||
    normalized.startsWith("performance") ||
    normalized.startsWith("optimisation")
  ) {
    return "improved";
  }
  if (normalized.startsWith("securite") || normalized.startsWith("security")) {
    return "security";
  }
  return "new";
}

/** Découpe une puce `- **Titre** — Explication` en titre + description. */
export function parseReleaseItem(line: string): ReleaseNoteItem | null {
  const cleaned = line.replace(/^[-*•]\s*/, "").trim();
  if (!cleaned) return null;

  const withDesc = cleaned.match(/^\*\*(.+?)\*\*\s*(?:[—–]|(?:\s+-\s+)|:)\s*(.+)$/);
  if (withDesc) {
    const title = withDesc[1]?.trim() ?? "";
    const description = withDesc[2]?.trim() ?? "";
    if (title && description) {
      return { title, description, raw: `${title} — ${description}` };
    }
  }

  const boldOnly = cleaned.match(/^\*\*(.+?)\*\*$/);
  if (boldOnly) {
    const title = boldOnly[1]?.trim() ?? "";
    if (title) return { title, description: "", raw: title };
  }

  return { description: cleaned, raw: cleaned };
}

/**
 * Analyse le champ `notes` d'un manifeste de mise à jour (`latest.json`).
 * Accepte le format structuré (`résumé` + `### Catégorie` + `- **Titre** — Description`)
 * tout en restant rétrocompatible avec les anciennes notes plates ou sans titre.
 */
export function parseStructuredReleaseNotes(notes: string): ParsedReleaseNotes {
  const cleaned = stripHtmlComments(notes).replace(/\r\n/g, "\n");
  const lines = cleaned
    .split("\n")
    .map((raw) => raw.trim())
    .filter(Boolean);

  if (lines.length === 0) return { groups: [] };

  // Ignore un éventuel en-tête redondant `## [X.Y.Z] — YYYY-MM-DD...`
  const startIndex = /^##\s+\[\d+\.\d+\.\d+\]/.test(lines[0] ?? "") ? 1 : 0;
  const bodyLines = lines.slice(startIndex);
  if (bodyLines.length === 0) return { groups: [] };

  const hasSectionHeading = bodyLines.some((line) => /^#{2,4}\s+/.test(line));
  const summaryLines: string[] = [];
  const groups: ReleaseNoteGroup[] = [];
  let current: ReleaseNoteGroup | null = null;

  for (const line of bodyLines) {
    if (/^#+\s*/.test(line)) {
      const title = line.replace(/^#+\s*/, "").trim();
      if (!title) continue;
      current = { kind: categoryKindOf(title), title, items: [] };
      groups.push(current);
      continue;
    }

    const isBullet = /^[-*•]\s+/.test(line);
    if (!current && hasSectionHeading && !isBullet) {
      summaryLines.push(line);
      continue;
    }

    const item = parseReleaseItem(line);
    if (!item) continue;
    if (!current) {
      current = { kind: "new", title: DEFAULT_GROUP, items: [] };
      groups.push(current);
    }
    current.items.push(item);
  }

  const nonEmpty = groups.filter((group) => group.items.length > 0);
  const summary = summaryLines.length > 0 ? summaryLines.join(" ") : undefined;
  return { summary, groups: nonEmpty };
}

/** Analyse un fichier `CHANGELOG.md` complet en liste structurée de versions. */
export function parseChangelog(markdown: string): ReleaseEntry[] {
  const cleaned = stripHtmlComments(markdown).replace(/\r\n/g, "\n");
  const entries: ReleaseEntry[] = [];
  let currentHeader: { version: string; date: string; title?: string } | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (!currentHeader) return;
    const parsed = parseStructuredReleaseNotes(buffer.join("\n"));
    if (parsed.groups.length > 0 || parsed.summary) {
      entries.push({
        version: currentHeader.version,
        date: currentHeader.date,
        ...(currentHeader.title ? { title: currentHeader.title } : {}),
        ...(parsed.summary ? { summary: parsed.summary } : {}),
        groups: parsed.groups,
      });
    }
    currentHeader = null;
    buffer = [];
  };

  for (const rawLine of cleaned.split("\n")) {
    const match = rawLine
      .trim()
      .match(/^##\s+\[(\d+\.\d+\.\d+)\]\s*[—–-]\s*(\d{4}-\d{2}-\d{2})(?:\s*[—–-]\s*(.+))?$/);
    if (match) {
      flush();
      const version = match[1] ?? "";
      const date = match[2] ?? "";
      const title = match[3]?.trim();
      if (version && date) {
        currentHeader = {
          version,
          date,
          ...(title ? { title } : {}),
        };
      }
      continue;
    }
    if (currentHeader) {
      buffer.push(rawLine);
    }
  }
  flush();
  return entries;
}

/** Formate une date ISO `YYYY-MM-DD` en français compact (`7 déc. 2026`). */
export function formatReleaseDate(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const year = match[1] ?? "";
  const monthIndex = Number.parseInt(match[2] ?? "", 10) - 1;
  const day = Number.parseInt(match[3] ?? "", 10);
  const month = MONTHS_FR[monthIndex];
  if (!month || Number.isNaN(day)) return isoDate;
  return `${day} ${month} ${year}`;
}

/** Nombre total de tâches dans un ensemble de groupes. */
export function countReleaseItems(groups: readonly ReleaseNoteGroup[]): number {
  return groups.reduce((total, group) => total + group.items.length, 0);
}

/** Historique complet des versions, embarqué depuis `CHANGELOG.md`. */
export const RELEASE_HISTORY: readonly ReleaseEntry[] = parseChangelog(changelogRaw);

/** Retrouve une version précise dans l'historique (préfixe `v` toléré). */
export function findRelease(version: string | null | undefined): ReleaseEntry | undefined {
  if (!version) return undefined;
  const normalized = version.trim().replace(/^v/i, "");
  return RELEASE_HISTORY.find((entry) => entry.version === normalized);
}
