import changelogRaw from "../../../CHANGELOG.md?raw";

export type ReleaseCategoryKind = "new" | "improved" | "fixed" | "security";

export interface ReleaseNoteItem {
  title?: string;
  description: string;
  raw: string;
}

export interface ReleaseNoteGroup {
  kind: ReleaseCategoryKind;
  title: string;
  items: ReleaseNoteItem[];
}

export interface ReleaseEntry {
  version: string;
  date: string;
  title?: string;
  summary?: string;
  groups: ReleaseNoteGroup[];
}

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

// Mêmes règles que scripts/changelog.mjs : en-tête `## [X.Y.Z] — YYYY-MM-DD`,
// catégories `### Nouveautés|Améliorations|Correctifs|Sécurité`, puces
// `- **Titre court** — Explication.`.
const RELEASE_HEADER_RE = /^##\s+\[(\d+\.\d+\.\d+)\]\s+—\s+(\d{4}-\d{2}-\d{2})(?:\s+—\s+(.+))?$/;
const CATEGORY_HEADING_RE = /^###\s+(.+)$/;
const BULLET_RE = /^-\s+(.+)$/;
const STRUCTURED_ITEM_RE = /^\*\*(.+?)\*\*\s+—\s+(.+)$/;

function stripHtmlComments(input: string): string {
  return input.replace(/<!--[\s\S]*?-->/g, "");
}

function normalizeHeading(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function categoryKindOf(heading: string): ReleaseCategoryKind {
  const normalized = normalizeHeading(heading);
  if (normalized === normalizeHeading(CATEGORY_LABELS.improved)) return "improved";
  if (normalized === normalizeHeading(CATEGORY_LABELS.fixed)) return "fixed";
  if (normalized === normalizeHeading(CATEGORY_LABELS.security)) return "security";
  return "new";
}

function parseItem(body: string): ReleaseNoteItem {
  const structured = body.match(STRUCTURED_ITEM_RE);
  if (structured) {
    const title = structured[1]?.trim() ?? "";
    const description = structured[2]?.trim() ?? "";
    if (title && description) {
      return { title, description, raw: `${title} — ${description}` };
    }
  }
  return { description: body, raw: body };
}

function parseBody(body: string): { summary?: string; groups: ReleaseNoteGroup[] } {
  const lines = body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const summaryLines: string[] = [];
  const groups: ReleaseNoteGroup[] = [];
  let current: ReleaseNoteGroup | null = null;

  for (const line of lines) {
    const category = line.match(CATEGORY_HEADING_RE);
    if (category) {
      const title = category[1]?.trim() ?? "";
      if (!title) continue;
      current = { kind: categoryKindOf(title), title, items: [] };
      groups.push(current);
      continue;
    }
    const bullet = line.match(BULLET_RE);
    if (!bullet) {
      if (!current) summaryLines.push(line);
      continue;
    }
    const item = parseItem(bullet[1]?.trim() ?? "");
    if (!current) {
      current = { kind: "new", title: CATEGORY_LABELS.new, items: [] };
      groups.push(current);
    }
    current.items.push(item);
  }

  return {
    ...(summaryLines.length > 0 ? { summary: summaryLines.join(" ") } : {}),
    groups: groups.filter((group) => group.items.length > 0),
  };
}

export function parseChangelog(markdown: string): ReleaseEntry[] {
  const cleaned = stripHtmlComments(markdown).replace(/\r\n/g, "\n");
  const entries: ReleaseEntry[] = [];
  let header: { version: string; date: string; title?: string } | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (!header) return;
    const parsed = parseBody(buffer.join("\n"));
    if (parsed.groups.length > 0 || parsed.summary) {
      entries.push({
        version: header.version,
        date: header.date,
        ...(header.title ? { title: header.title } : {}),
        ...(parsed.summary ? { summary: parsed.summary } : {}),
        groups: parsed.groups,
      });
    }
    header = null;
    buffer = [];
  };

  for (const rawLine of cleaned.split("\n")) {
    const match = rawLine.trim().match(RELEASE_HEADER_RE);
    if (match) {
      flush();
      const version = match[1] ?? "";
      const date = match[2] ?? "";
      const title = match[3]?.trim();
      if (version && date) {
        header = { version, date, ...(title ? { title } : {}) };
      }
      continue;
    }
    if (header) buffer.push(rawLine);
  }
  flush();
  return entries;
}

export function formatReleaseDate(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const year = match[1] ?? "";
  const monthIdx = Number.parseInt(match[2] ?? "", 10) - 1;
  const day = Number.parseInt(match[3] ?? "", 10);
  const month = MONTHS_FR[monthIdx];
  if (!month || Number.isNaN(day)) return isoDate;
  return `${day} ${month} ${year}`;
}

export const RELEASE_HISTORY: readonly ReleaseEntry[] = parseChangelog(changelogRaw);
