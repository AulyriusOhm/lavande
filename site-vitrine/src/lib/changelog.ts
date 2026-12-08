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

function stripHtmlComments(input: string): string {
  return input.replace(/<!--[\s\S]*?-->/g, "");
}

function categoryKindOf(heading: string): ReleaseCategoryKind {
  const normalized = heading
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (normalized.startsWith("correctif") || normalized.startsWith("correction") || normalized.startsWith("bug")) {
    return "fixed";
  }
  if (normalized.startsWith("amelioration") || normalized.startsWith("performance")) {
    return "improved";
  }
  if (normalized.startsWith("securite") || normalized.startsWith("security")) {
    return "security";
  }
  return "new";
}

function parseItem(line: string): ReleaseNoteItem | null {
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
  return { description: cleaned, raw: cleaned };
}

function parseBody(body: string): { summary?: string; groups: ReleaseNoteGroup[] } {
  const lines = body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const hasHeading = lines.some((line) => /^#{2,4}\s+/.test(line));
  const summaryLines: string[] = [];
  const groups: ReleaseNoteGroup[] = [];
  let current: ReleaseNoteGroup | null = null;

  for (const line of lines) {
    if (/^#+\s*/.test(line)) {
      const title = line.replace(/^#+\s*/, "").trim();
      if (!title) continue;
      current = { kind: categoryKindOf(title), title, items: [] };
      groups.push(current);
      continue;
    }
    const isBullet = /^[-*•]\s+/.test(line);
    if (!current && hasHeading && !isBullet) {
      summaryLines.push(line);
      continue;
    }
    const item = parseItem(line);
    if (!item) continue;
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
    const match = rawLine
      .trim()
      .match(/^##\s+\[(\d+\.\d+\.\d+)\]\s*[—–-]\s*(\d{4}-\d{2}-\d{2})(?:\s*[—–-]\s*(.+))?$/);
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
