import type { FolderId, Mail } from "@/lib/mail";
import type { Account } from "@/lib/accounts";
import type { FolderRecord } from "@/lib/mail-backend";
import { connectionMode, remoteServerUrl, subscribeConnection } from "@/lib/connection";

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
const GEN_KEY = "lavande.lists.v1.gen";
/** Listes gardées : au-delà, la plus ancienne est oubliée. */
const MAX_LISTS = 6;
/** Mails gardés par liste : la fin d'un très gros dossier ne survit pas hors-ligne. */
const MAX_MAILS = 200;
export const MAX_BODIES = 60;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Clé d'une liste : un dossier d'un compte, sans l'état de lecture. */
export function listCacheKey(account: string, folder: FolderId, folderPath: string | null): string {
  return JSON.stringify([mailServerKey(), account, folder, folderPath]);
}

const MAILBOX_KEY = "lavande.mailbox.v1";
const BODIES_KEY = "lavande.bodies.v1";
const BODIES_OPT_IN = "lavande.bodies.enabled.v1";

export function offlineBodiesEnabled(): boolean {
  try {
    return connectionMode() !== "webmail" && storage()?.getItem(BODIES_OPT_IN) === mailServerKey();
  } catch {
    return false;
  }
}

export function setOfflineBodiesEnabled(enabled: boolean): boolean {
  const store = storage();
  if (!store || (enabled && connectionMode() === "webmail")) return false;
  try {
    if (enabled) store.setItem(BODIES_OPT_IN, mailServerKey());
    else {
      store.removeItem(BODIES_KEY);
      store.removeItem(BODIES_OPT_IN);
    }
    return true;
  } catch {
    return false;
  }
}

type Mailbox = { accounts: Account[]; folders: FolderRecord[] };
type Body = Pick<Mail, "body" | "html">;

let webmailIdentity: string | null = null;

export function setWebmailIdentity(email: string | null): void {
  webmailIdentity = email;
}

export function mailServerKey(): string {
  return JSON.stringify([connectionMode(), remoteServerUrl(), webmailIdentity]);
}

export function readMailboxCache(): Mailbox | null {
  if (connectionMode() === "webmail" && !webmailIdentity) return null;
  try {
    const data = JSON.parse(storage()?.getItem(MAILBOX_KEY) ?? "null");
    if (!data || data.server !== mailServerKey() || !Array.isArray(data.accounts) || !Array.isArray(data.folders)) return null;
    const { accounts, folders } = data as Mailbox;
    if (!accounts.length || !accounts.every((a) => typeof a.id === "string" && typeof a.email === "string")) return null;
    const ids = new Set(accounts.map((a) => a.id));
    if (!folders.every((f) => ids.has(f.accountId) && typeof f.path === "string" && typeof f.name === "string")) return null;
    return { accounts, folders };
  } catch {
    return null;
  }
}

/** Un identifiant réattribué ne doit pas hériter des messages de son prédécesseur. */
export function mailboxOwnersMatch(previous: Mailbox, accounts: Account[]): boolean {
  return previous.accounts.every((old) => accounts.some((a) =>
    a.id === old.id && a.email === old.email && a.provider === old.provider));
}

export function writeMailboxCache(accounts: Account[], folders: FolderRecord[]): boolean {
  const previous = readMailboxCache();
  const changed = previous !== null && !mailboxOwnersMatch(previous, accounts);
  if (!previous || changed) clearListCache();
  if (!accounts.length) return changed;
  try {
    storage()?.setItem(MAILBOX_KEY, JSON.stringify({ server: mailServerKey(), accounts, folders }));
  } catch {
    clearListCache();
  }
  return changed;
}

function bodyKey(mail: Mail): string | null {
  const s = mail.source;
  if (!s?.uidValidity || s.accountId !== mail.account || mail.folder === "drafts") return null;
  if (mail.pgp === "encrypted" || mail.pgp_detail?.decrypted) return null;
  return JSON.stringify([mailServerKey(), s.accountId, s.folderPath, s.uidValidity, s.uid, mail.messageId]);
}

function bodies(): Map<string, Body> {
  try {
    return new Map(JSON.parse(storage()?.getItem(BODIES_KEY) ?? "[]"));
  } catch {
    return new Map();
  }
}

/** Budget distinct des listes ; ni pièces jointes ni contenu PGP déchiffré. */
export function rememberBodies(mails: Mail[]): void {
  if (!offlineBodiesEnabled()) return;
  const entries: [string, Body][] = [];
  for (const mail of mails) {
    const key = mail.bodyFetched && bodyKey(mail);
    if (!key) continue;
    const value = { body: mail.body, html: mail.html };
    if (JSON.stringify(value).length > 256_000) continue;
    entries.push([key, value]);
    if (entries.length === MAX_BODIES) break;
  }
  if (!entries.length) return;
  const cache = bodies();
  for (const [key, value] of entries.reverse()) {
    cache.delete(key);
    cache.set(key, value);
  }
  let budget = 1_000_000;
  const kept = [...cache].reverse().slice(0, MAX_BODIES).filter((entry) => {
    const size = JSON.stringify(entry).length;
    if (size > budget) return false;
    budget -= size;
    return true;
  });
  try {
    storage()?.setItem(BODIES_KEY, JSON.stringify(kept.reverse()));
  } catch {
    /* La lecture en mémoire reste disponible si le stockage est saturé. */
  }
}

export function hydrateBodies(mails: Mail[]): Mail[] {
  if (!offlineBodiesEnabled()) return mails;
  const cache = bodies();
  return mails.map((mail) => {
    const key = bodyKey(mail);
    const value = key ? cache.get(key) : undefined;
    if (!value || !Array.isArray(value.body) || !value.body.every((p) => typeof p === "string")) return mail;
    if (value.html !== undefined && typeof value.html !== "string") return mail;
    return { ...mail, body: value.body, html: value.html, bodyFetched: true };
  });
}

/** Les listes restent légères même si un corps est disponible séparément. */
function light(mail: Mail): Mail {
  const protectedBody = mail.pgp === "encrypted" || mail.pgp_detail?.decrypted;
  const preview = protectedBody ? "Message chiffré" : mail.preview.slice(0, 500);
  return { ...mail, body: [], html: undefined, bodyFetched: false, preview };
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

const pendingWrites = new Map<string, CachedList>();
let flushScheduled = false;
let pendingGen = 0;

function flushPendingWrites(): void {
  flushScheduled = false;
  if (pendingWrites.size === 0) return;
  const batch = [...pendingWrites.entries()];
  pendingWrites.clear();
  const store = storage();
  if (!store || store.getItem(GEN_KEY) !== String(pendingGen)) return;
  for (const [key, entry] of batch) {
    try {
      store.setItem(ENTRY_PREFIX + key, JSON.stringify(entry));
      remember(store, key);
    } catch {
      /* quota plein */
    }
  }
}

/**
 * Diffère la sérialisation `localStorage` hors du chemin critique de rendu et
 * fusionne les écritures consécutives sur la même clé.
 */
export function scheduleWriteListCache(key: string, mails: Mail[]): void {
  const store = storage();
  if (!store) return;
  rememberBodies(mails);
  const entry: CachedList = { mails: mails.slice(0, MAX_MAILS).map(light), at: Date.now() };
  pendingGen += 1;
  try {
    store.setItem(GEN_KEY, String(pendingGen));
  } catch {
    return;
  }
  pendingWrites.set(key, entry);
  if (flushScheduled) return;
  flushScheduled = true;
  if (typeof window !== "undefined" && "requestIdleCallback" in window) {
    (window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback(flushPendingWrites, { timeout: 500 });
  } else {
    setTimeout(flushPendingWrites, 120);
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
  if (pendingWrites.has(key)) {
    if (store.getItem(GEN_KEY) === String(pendingGen)) {
      const pending = pendingWrites.get(key);
      if (pending) return pending.mails.length ? pending : null;
    } else {
      pendingWrites.clear();
    }
  }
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
  pendingWrites.clear();
  const store = storage();
  if (!store) return;
  try {
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (key?.startsWith(ENTRY_PREFIX)) store.removeItem(key);
    }
    store.removeItem(MAILBOX_KEY);
    store.removeItem(BODIES_KEY);
    store.removeItem(INDEX_KEY);
    store.removeItem(GEN_KEY);
  } catch {
    /* stockage indisponible */
  }
}

if (typeof window !== "undefined") window.addEventListener("pagehide", flushPendingWrites);

subscribeConnection((reason) => {
  if (reason === "change") {
    setOfflineBodiesEnabled(false);
    clearListCache();
  }
});
