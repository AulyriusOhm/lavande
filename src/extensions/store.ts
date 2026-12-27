import { request } from "@/lib/api";

export type Source = {
  id: string;
  name: string;
  url: string | null;
  publicKey: string;
  official: boolean;
};

type TextPanel = { label: string; button: string } & (
  | { kind: "template"; template: string }
  | { kind: "wasm" }
);
type AliasPanel = { kind: "aliases"; infoPath: string; aliasesPath: string; activePath: string };
export type Manifest = {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  category: string;
  sdk: 2;
  mainTab?: boolean;
  permissions: ("credentials" | "network" | "remote_write" | "mail_scan" | "spam_move" | "spam_learn")[];
  panel: TextPanel | AliasPanel | { kind: "rspamd" };
};
export type Offer = { sourceId: string; manifest: Manifest; sha256: string };
export type Installed = {
  sourceId: string | null;
  manifest: Manifest;
  sha256: string;
  publicKey: string;
  enabled: boolean;
};
export type Log = { at: string; id: string; event: string; success: boolean };
export type Snapshot = { sources: Source[]; available: Offer[]; installed: Installed[]; audit: Log[] };

export type Mutation =
  | { action: "add_source"; url: string; publicKey: string }
  | { action: "remove_source" | "refresh"; sourceId: string }
  | { action: "install_file"; file: string; sha256: string; publicKey: string }
  | { action: "install"; sourceId: string; id: string; sha256: string }
  | { action: "uninstall"; id: string; sha256: string }
  | { action: "enable"; id: string; sha256: string; enabled: boolean; permissions: Manifest["permissions"] };
export type Mutate = (body: Mutation) => void;
export type Inspection = { kind: "source"; url: string; source: Source } | { kind: "file"; file: string; item: Installed };

export const storePath = "/extensions/store";
const publicKey = /^[A-Za-z0-9+/]{43}=$/;
const version = /^(?:0|[1-9]\d{0,19})(?:\.(?:0|[1-9]\d{0,19})){2}$/;
const manifestFields = new Set(["id", "name", "author", "description", "category", "version", "sdk", "mainTab", "permissions", "panel"]);

function text(value: unknown, limit?: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && !/\p{Cc}/u.test(value)
    && (limit === undefined || [...value].length <= limit);
}

function panelText(value: unknown, limit: number): value is string {
  return text(value, limit) && !value.includes("<");
}

function validSource(source: Source) {
  return source && text(source.id) && text(source.name, 80) && typeof source.official === "boolean"
    && (source.url === null || text(source.url)) && text(source.publicKey) && publicKey.test(source.publicKey);
}

function validPath(path: unknown, suffix: string) {
  return text(path) && path.length <= 128 && /^\/api\/[a-zA-Z0-9_/-]+$/.test(path)
    && !path.includes("//") && path.endsWith(suffix);
}

// Rust valide les paquets signés. Côté UI, refuser tout panneau ou consentement inconnu.
function validPackage(item: Offer | Installed) {
  const m = item?.manifest;
  if (m?.sdk !== 2 || Object.keys(m).some((key) => !manifestFields.has(key))
    || (m.mainTab !== undefined && typeof m.mainTab !== "boolean")
    || !text(m.id) || !/^[a-z][a-z0-9-]{0,47}$/.test(m.id)
    || m.id === "greeting" || m.id.startsWith("lavande-") || !text(m.version) || !version.test(m.version)
    || m.version.split(".").some((part) => BigInt(part) > 18446744073709551615n)
    || !text(m.name, 80) || !text(m.author, 80) || !text(m.description, 300) || !text(m.category, 40)
    || !text(item.sha256) || !/^[a-f0-9]{64}$/.test(item.sha256) || !Array.isArray(m.permissions)) return false;
  const panel = m.panel;
  if (m.id === "rspamd" || panel?.kind === "rspamd") {
    return m.id === "rspamd" && m.name === "Anti-spam & phishing" && panel?.kind === "rspamd"
      && Object.keys(panel).length === 1
      && m.permissions.length === 3 && m.permissions[0] === "mail_scan"
      && m.permissions[1] === "spam_move" && m.permissions[2] === "spam_learn";
  }
  switch (panel?.kind) {
    case "aliases":
      return Object.keys(panel).length === 4 && validPath(panel.infoPath, "/info")
        && validPath(panel.aliasesPath, "/aliases") && validPath(panel.activePath, "/active-aliases")
        && m.permissions.length === 3 && m.permissions[0] === "credentials"
        && m.permissions[1] === "network" && m.permissions[2] === "remote_write";
    case "template":
    case "wasm":
      return Object.keys(panel).length === (panel.kind === "wasm" ? 3 : 4)
        && !m.permissions.length && panelText(panel.label, 80) && panelText(panel.button, 80)
        && (panel.kind === "wasm" || (panelText(panel.template, 500) && panel.template.split("{input}").length === 2));
    default:
      return false;
  }
}

function validInstalled(item: Installed) {
  return validPackage(item) && (item.sourceId === null || text(item.sourceId))
    && text(item.publicKey) && publicKey.test(item.publicKey) && typeof item.enabled === "boolean";
}

export function activePackages(store: Snapshot) {
  const keys = new Map(store.sources.map((source) => [source.id, source.publicKey]));
  return store.installed.filter(({ enabled, sourceId, publicKey }) =>
    enabled && (sourceId === null || keys.get(sourceId) === publicKey));
}

export async function snapshot(signal: AbortSignal, body?: Mutation): Promise<Snapshot> {
  const data = await request<Snapshot>(storePath, body ? { method: "POST", body, signal, timeout: 30_000 } : { signal });
  if (!Array.isArray(data?.sources) || !data.sources.every(validSource)
    || !Array.isArray(data.available) || !data.available.every((offer) => validPackage(offer)
      && data.sources.some((source) => source.id === offer.sourceId))
    || !Array.isArray(data.installed) || !data.installed.every(validInstalled)
    || !Array.isArray(data.audit) || !data.audit.every((log) => log && text(log.at)
      && typeof log.id === "string" && text(log.event) && typeof log.success === "boolean")) {
    throw new Error("Catalogue d’extensions invalide.");
  }
  return data;
}

export async function inspect(input: string | File, signal: AbortSignal): Promise<Inspection> {
  const options = { method: "POST", signal, timeout: 30_000 } as const;
  if (typeof input === "string") {
    const source = await request<Source>(storePath, { ...options, body: { action: "inspect_source", url: input } });
    if (!validSource(source) || source.official || source.url !== input) throw new Error("Source invalide.");
    return { kind: "source", url: input, source };
  }
  if (input.size > 1024 * 1024) throw new Error("Le fichier dépasse la limite de 1 Mio.");
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Impossible de lire ce fichier."));
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(input);
  });
  let file: string;
  try {
    file = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("Le fichier n’est pas encodé en UTF-8.");
  }
  signal.throwIfAborted();
  const item = await request<Installed>(storePath, { ...options, body: { action: "inspect_file", file } });
  if (!validInstalled(item) || item.sourceId !== null || item.enabled) throw new Error("Fichier d’extension invalide.");
  return { kind: "file", file, item };
}

export function canUpdate(current: Installed, next: Offer | Installed, key: string) {
  if (current.manifest.id !== next.manifest.id || current.sourceId !== next.sourceId || current.publicKey !== key) return false;
  const previous = current.manifest.version.split(".");
  // Comparaison décimale sans perte, y compris au-delà de Number.MAX_SAFE_INTEGER.
  for (const [index, part] of next.manifest.version.split(".").entries()) {
    const before = previous[index];
    if (part !== before) return part.length === before.length ? part > before : part.length > before.length;
  }
  return false;
}
