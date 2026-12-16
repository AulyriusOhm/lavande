import type {
  BackupInventory,
  BackupScope,
  ClientBackupData,
  MergeStrategy,
} from "@/lib/api";
import { loadCalendars, saveCalendars, type CalendarDef } from "@/lib/calendars";
import { docKey, LOCAL_SCHEMA_VERSION, visibleDocs, type Doc } from "@/lib/sync/merge";
import { STORAGE_KEY as SYNC_STORAGE_KEY, type SyncState } from "@/lib/sync/storage";

const PREFS_KEY = "lavande.prefs";
const THEME_KEY = "lavande.theme";

export const DEFAULT_BACKUP_SCOPE: BackupScope = {
  accounts: true,
  account_ids: null,
  llm: true,
  decision: true,
  calendars: true,
  planning: true,
  pgp: true,
  prefs: true,
  mail_cache: false,
};

export const BACKUP_INTERVAL_OPTIONS = [
  { hours: 12, label: "Toutes les 12 h" },
  { hours: 24, label: "Chaque jour" },
  { hours: 168, label: "Chaque semaine" },
  { hours: 720, label: "Chaque mois" },
] as const;

const PER_ACCOUNT_PREF_KEYS = [
  "signatures",
  "pgpAccounts",
  "teamContext",
  "hiddenFolders",
  "folderOrder",
  "mergedFolders",
  "perimeters",
] as const;

function readJsonRecord(key: string): Record<string, unknown> | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readLocalPlanning(): {
  tasks: Record<string, unknown>[];
  suggestions: Record<string, unknown>[];
  events: Record<string, unknown>[];
} | null {
  try {
    const raw = window.localStorage.getItem(SYNC_STORAGE_KEY);
    if (!raw) return null;
    const state = JSON.parse(raw) as Partial<SyncState>;
    if (!state.docs || typeof state.docs !== "object") return null;

    const tasks = visibleDocs(state.docs, "task").map((doc) => ({
      ...doc.raw,
      id: doc.id,
    }));
    const suggestions = visibleDocs(state.docs, "suggestion").map((doc) => {
      const entry: Record<string, unknown> = { ...doc.raw, id: doc.id };
      if (typeof entry.taskId === "string" && typeof entry.task_id !== "string") {
        entry.task_id = entry.taskId;
      }
      return entry;
    });
    const events = visibleDocs(state.docs, "event").map((doc) => ({
      ...doc.raw,
      id: doc.id,
    }));

    if (tasks.length === 0 && suggestions.length === 0 && events.length === 0) return null;
    return { tasks, suggestions, events };
  } catch {
    return null;
  }
}

/**
 * Rassemble les données détenues par le navigateur / webview local
 * (`localStorage`) pour compléter les données du démon lors d'un export (#107)
 * ou d'une migration local → serveur (#106).
 */
export function collectLocalClientData(): ClientBackupData {
  const storedPrefs = readJsonRecord(PREFS_KEY);
  const storedTheme = readJsonRecord(THEME_KEY);
  const prefs: Record<string, unknown> = storedPrefs ? { ...storedPrefs } : {};
  if (storedTheme) {
    prefs._theme = storedTheme;
  }

  let llm: ClientBackupData["llm"];
  if (storedPrefs?.llm && typeof storedPrefs.llm === "object" && !Array.isArray(storedPrefs.llm)) {
    const rawLlm = storedPrefs.llm as Record<string, unknown>;
    const endpoint = typeof rawLlm.endpoint === "string" ? rawLlm.endpoint.trim() : "";
    const model = typeof rawLlm.model === "string" ? rawLlm.model.trim() : "";
    const apiKey = typeof rawLlm.apiKey === "string" ? rawLlm.apiKey.trim() : "";
    const provider =
      rawLlm.provider === "openai" || rawLlm.provider === "copilot" ? rawLlm.provider : "custom";
    const copilotClientId =
      typeof rawLlm.copilotClientId === "string" && rawLlm.copilotClientId.trim() !== ""
        ? rawLlm.copilotClientId.trim()
        : undefined;
    if (endpoint || model || apiKey || provider === "copilot") {
      llm = {
        config: {
          endpoint,
          model,
          provider,
          ...(copilotClientId ? { copilotClientId } : {}),
        },
        ...(apiKey ? { api_key: apiKey } : {}),
      };
    }
  }

  const calendars = loadCalendars();
  const planning = readLocalPlanning();

  return {
    ...(Object.keys(prefs).length > 0 ? { prefs } : {}),
    ...(llm ? { llm } : {}),
    ...(calendars.length > 0 ? { calendar_definitions: calendars } : {}),
    ...(planning ? { planning } : {}),
  };
}

function mergeRecordMap(
  existing: unknown,
  incoming: unknown,
): Record<string, unknown> {
  const base =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  if (incoming && typeof incoming === "object" && !Array.isArray(incoming)) {
    for (const [k, v] of Object.entries(incoming as Record<string, unknown>)) {
      if (!(k in base)) base[k] = v;
    }
  }
  return base;
}

function mergePrefsLocal(
  current: Record<string, unknown>,
  incoming: Record<string, unknown>,
  strategy: MergeStrategy,
): Record<string, unknown> {
  if (strategy === "replace") {
    return { ...current, ...incoming };
  }
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (key === "_theme") continue;
    if ((PER_ACCOUNT_PREF_KEYS as readonly string[]).includes(key)) {
      next[key] = mergeRecordMap(current[key], value);
      continue;
    }
    if (
      key === "notifications" &&
      current.notifications &&
      typeof current.notifications === "object" &&
      value &&
      typeof value === "object"
    ) {
      const curNotif = current.notifications as Record<string, unknown>;
      const incNotif = value as Record<string, unknown>;
      next.notifications = {
        ...curNotif,
        accounts: mergeRecordMap(curNotif.accounts, incNotif.accounts),
      };
      continue;
    }
    if (!(key in next)) {
      next[key] = value;
    }
  }
  return next;
}

function restoreLocalPlanning(
  planning: NonNullable<ClientBackupData["planning"]>,
  strategy: MergeStrategy,
): void {
  try {
    const raw = window.localStorage.getItem(SYNC_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<SyncState>) : {};
    const docs: Record<string, Doc> =
      strategy === "replace" ? {} : { ...(parsed.docs ?? {}) };
    const nowIso = new Date().toISOString();
    const hlc = `${Date.now().toString().padStart(13, "0")}-0000-restore`;

    const upsert = (kind: "task" | "suggestion" | "event", items: Record<string, unknown>[]) => {
      for (const item of items) {
        const id = typeof item.id === "string" ? item.id.trim() : "";
        if (!id) continue;
        const key = docKey(kind, id);
        if (strategy === "merge" && docs[key] && !docs[key].deletedAt) continue;
        const rawFields: Record<string, unknown> = { ...item };
        delete rawFields.id;
        if (kind === "suggestion" && typeof rawFields.task_id === "string") {
          rawFields.taskId = rawFields.task_id;
          delete rawFields.task_id;
        }
        const fieldClocks: Record<string, string> = {};
        for (const field of Object.keys(rawFields)) {
          fieldClocks[field] = hlc;
        }
        docs[key] = {
          id,
          kind,
          v: LOCAL_SCHEMA_VERSION,
          raw: rawFields,
          fields: fieldClocks,
          readOnly: false,
          updatedAt: nowIso,
        };
      }
    };

    upsert("task", planning.tasks ?? []);
    upsert("suggestion", planning.suggestions ?? []);
    upsert("event", planning.events ?? []);

    const nextState: Partial<SyncState> = {
      ...parsed,
      proto: 1,
      docs,
    };
    window.localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(nextState));
  } catch {
    // Stockage local plein ou indisponible.
  }
}

/**
 * Applique la part client renvoyée par un import (`report.client_restore`)
 * dans `localStorage` (préférences, thème, LLM local, définitions d'agenda,
 * planification CRDT locale).
 */
export function applyClientRestore(
  restore: ClientBackupData | null | undefined,
  strategy: MergeStrategy,
): void {
  if (!restore) return;

  if (restore.prefs || restore.llm) {
    const current = readJsonRecord(PREFS_KEY) ?? {};
    let next = restore.prefs
      ? mergePrefsLocal(current, restore.prefs, strategy)
      : { ...current };

    if (restore.prefs?._theme && typeof restore.prefs._theme === "object") {
      try {
        window.localStorage.setItem(THEME_KEY, JSON.stringify(restore.prefs._theme));
      } catch {
        // Ignore les quotas.
      }
    }
    delete next._theme;

    if (restore.llm) {
      const currentLlm =
        next.llm && typeof next.llm === "object"
          ? (next.llm as Record<string, unknown>)
          : {};
      const shouldSetLlm =
        strategy === "replace" ||
        (!currentLlm.model && !currentLlm.endpoint && !currentLlm.apiKey);
      if (shouldSetLlm) {
        next = {
          ...next,
          llm: {
            ...currentLlm,
            endpoint: restore.llm.config.endpoint,
            model: restore.llm.config.model,
            provider: restore.llm.config.provider,
            ...(restore.llm.config.copilotClientId
              ? { copilotClientId: restore.llm.config.copilotClientId }
              : {}),
            ...(restore.llm.api_key ? { apiKey: restore.llm.api_key } : {}),
          },
        };
      }
    }

    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // Ignore les quotas.
    }
  }

  if (restore.calendar_definitions) {
    if (strategy === "replace") {
      saveCalendars(restore.calendar_definitions);
    } else {
      const existing = loadCalendars();
      const ids = new Set(existing.map((c) => c.id));
      const merged: CalendarDef[] = [...existing];
      for (const def of restore.calendar_definitions) {
        if (!ids.has(def.id)) {
          ids.add(def.id);
          merged.push(def);
        }
      }
      saveCalendars(merged);
    }
  }

  if (restore.planning) {
    restoreLocalPlanning(restore.planning, strategy);
  }
}

/**
 * Détermine si ce poste local contient des données configurées qui méritent
 * de proposer l'assistant de migration sélective (#106) lors de la connexion à
 * un serveur Lavande.
 */
export function hasLocalDataToMigrate(
  inventory: BackupInventory,
  clientData: ClientBackupData,
): boolean {
  if (inventory.accounts.length > 0) return true;
  if (inventory.has_llm || Boolean(clientData.llm)) return true;
  if (inventory.has_decision || inventory.custom_categories_count > 0) return true;
  if (inventory.calendar_sources_count > 0) return true;
  if ((clientData.calendar_definitions?.length ?? 0) > 0) return true;
  if (inventory.pgp_keys_count > 0) return true;
  if (
    (clientData.planning?.tasks.length ?? 0) > 0 ||
    (clientData.planning?.suggestions.length ?? 0) > 0 ||
    (clientData.planning?.events.length ?? 0) > 0
  ) {
    return true;
  }
  const prefs = clientData.prefs;
  if (prefs) {
    const hasSignatures =
      prefs.signatures &&
      typeof prefs.signatures === "object" &&
      Object.keys(prefs.signatures as object).length > 0;
    const hasTeam =
      prefs.teamContext &&
      typeof prefs.teamContext === "object" &&
      Object.keys(prefs.teamContext as object).length > 0;
    if (hasSignatures || hasTeam) return true;
  }
  return false;
}

export async function readFileAsBase64(file: Blob): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 o";
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

export function formatBackupDate(iso: string | null | undefined): string {
  if (!iso) return "Jamais";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
