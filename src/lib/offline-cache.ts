import type { FolderId, Mail } from "@/lib/mail";
import { subscribeConnection } from "@/lib/connection";

/**
 * Cache de lecture : la dernière liste vue pour un dossier, bornée et sans les
 * corps. Il ne sert qu'à afficher quelque chose quand le réseau manque ;
 * l'interface en ligne lit toujours le serveur.
 */

export type CachedList = {
  /** Mails tels qu'affichés la dernière fois (aperçus, pas les corps). */
  mails: Mail[];
  /** Horodatage de la synchronisation qui a rempli le cache. */
  at: number;
};

const INDEX_KEY = "lavande.lists.v1";
const ENTRY_PREFIX = "lavande.lists.v1.";
/** Listes gardées : au-delà, la plus ancienne est oubliée. */
const MAX_LISTS = 6;
/** Mails gardés par liste : la fin d'un très gros dossier ne survit pas hors-ligne. */
const MAX_MAILS = 200;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Clé d'une liste : un dossier d'un compte, sans l'état de lecture. */
export function listCacheKey(account: string, folder: FolderId, folderPath: string | null): string {
  return `${account}|${folder}|${folderPath ?? ""}`;
}

/** Le corps ne sert pas à la liste : il repartira du serveur à l'ouverture. */
function light(mail: Mail): Mail {
  return { ...mail, body: [], html: undefined, bodyFetched: false };
}

function indexOf(store: Storage): string[] {
  try {
    const parsed: unknown = JSON.parse(store.getItem(INDEX_KEY) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function remember(store: Storage, key: string): void {
  const next = [key, ...indexOf(store).filter((entry) => entry !== key)];
  for (const dropped of next.slice(MAX_LISTS)) store.removeItem(ENTRY_PREFIX + dropped);
  store.setItem(INDEX_KEY, JSON.stringify(next.slice(0, MAX_LISTS)));
}

export function writeListCache(key: string, mails: Mail[]): void {
  const store = storage();
  if (!store) return;
  const entry: CachedList = { mails: mails.slice(0, MAX_MAILS).map(light), at: Date.now() };
  try {
    store.setItem(ENTRY_PREFIX + key, JSON.stringify(entry));
    remember(store, key);
  } catch {
    /* quota plein : on garde les listes déjà en cache, l'interface en ligne ne change pas */
  }
}

function isMail(value: unknown): value is Mail {
  if (typeof value !== "object" || value === null) return false;
  const mail = value as Record<string, unknown>;
  return (
    typeof mail.id === "string" && typeof mail.account === "string" && typeof mail.subject === "string"
  );
}

export function readListCache(key: string): CachedList | null {
  const store = storage();
  if (!store) return null;
  try {
    const parsed: unknown = JSON.parse(store.getItem(ENTRY_PREFIX + key) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return null;
    const entry = parsed as Record<string, unknown>;
    const at = entry.at;
    if (typeof at !== "number" || !Array.isArray(entry.mails)) return null;
    const mails = entry.mails.filter(isMail);
    return mails.length === 0 ? null : { mails, at };
  } catch {
    return null;
  }
}

/** Purge toutes les listes en cache (changement de serveur, déconnexion). */
export function clearListCache(): void {
  const store = storage();
  if (!store) return;
  try {
    for (const key of indexOf(store)) store.removeItem(ENTRY_PREFIX + key);
    store.removeItem(INDEX_KEY);
  } catch {
    /* stockage indisponible */
  }
}

subscribeConnection((reason) => {
  if (reason === "change") clearListCache();
});
