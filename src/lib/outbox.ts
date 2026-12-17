import {
  ApiError,
  errorText,
  mailApi,
  type DeleteBulkInput,
  type DeleteInput,
  type FlagsBulkInput,
  type FlagsInput,
  type MoveBulkInput,
  type MoveInput,
  type PurgeInput,
} from "@/lib/api";
import { subscribeConnection } from "@/lib/connection";

/**
 * File des mutations mail refusées par le réseau. L'interface a déjà appliqué
 * le changement : rien ne revient en arrière, l'opération est rejouée en
 * backoff exponentiel jusqu'à ce que le serveur l'accepte.
 */

/** Charge utile de chaque type d'opération. */
type OutboxPayloads = {
  move: MoveInput;
  flags: FlagsInput;
  delete: DeleteInput;
  bulkMove: MoveBulkInput;
  bulkFlags: FlagsBulkInput;
  bulkDelete: DeleteBulkInput;
  purge: PurgeInput;
};

export type OutboxKind = keyof OutboxPayloads;

/** Une opération à rejouer, telle que les handlers du store la décrivent. */
export type OutboxJob = {
  [K in OutboxKind]: { kind: K; accountId: string; payload: OutboxPayloads[K] };
}[OutboxKind];

/** L'opération rangée dans la file : identité, tentatives et prochain essai. */
type OutboxEntry = OutboxJob & {
  id: string;
  attempts: number;
  nextRetryAt: number;
};

/** « sent » : le serveur a accepté ; « dropped » : abandonnée, le refresh reconciliera. */
export type OutboxOutcome = "sent" | "dropped";
export type OutboxListener = (job: OutboxJob, outcome: OutboxOutcome) => void;

export const OUTBOX_STORAGE_KEY = "lavande.outbox.v1";

const KINDS: OutboxKind[] = [
  "move",
  "flags",
  "delete",
  "bulkMove",
  "bulkFlags",
  "bulkDelete",
  "purge",
];
const FIRST_DELAY = 1_000;
const MAX_DELAY = 5 * 60_000;
const MAX_ATTEMPTS = 20;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const numeric = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeEntry(value: unknown): OutboxEntry | null {
  if (!isRecord(value)) return null;
  const kind = KINDS.find((candidate) => candidate === value.kind);
  if (!kind || typeof value.id !== "string" || typeof value.accountId !== "string") return null;
  if (!isRecord(value.payload)) return null;
  return {
    id: value.id,
    kind,
    accountId: value.accountId,
    payload: value.payload,
    attempts: numeric(value.attempts),
    nextRetryAt: numeric(value.nextRetryAt),
  } as OutboxEntry;
}

function readEntries(): OutboxEntry[] {
  const store = storage();
  if (!store) return [];
  try {
    const parsed: unknown = JSON.parse(store.getItem(OUTBOX_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((raw) => {
      const entry = normalizeEntry(raw);
      return entry === null ? [] : [entry];
    });
  } catch {
    return [];
  }
}

/** Initialise le compteur au-dessus des IDs persistés pour éviter toute collision après reload. */
function initialCounter(entries: OutboxEntry[]): number {
  let max = -1;
  for (const entry of entries) {
    const match = /^op-(\d+)$/.exec(entry.id);
    if (match) {
      const n = Number(match[1]);
      if (Number.isSafeInteger(n) && n > max) max = n;
    }
  }
  return max + 1;
}

let queue: OutboxEntry[] = readEntries();
let timer: number | null = null;
let running = false;
let generation = 0;

export function outboxGeneration(): number {
  return generation;
}
let listener: OutboxListener | null = null;
let counter = initialCounter(queue);
const countListeners = new Set<() => void>();

// Changer explicitement d'environnement (appairage / déconnexion) vide la file
// pour ne jamais rejouer des mutations locales contre un serveur distant ou l'inverse.
subscribeConnection((reason) => {
  if (reason === "change") discardOutbox();
});

function notifyCount(): void {
  for (const cb of countListeners) cb();
}

function persist(): void {
  const store = storage();
  if (!store) return;
  try {
    if (queue.length === 0) store.removeItem(OUTBOX_STORAGE_KEY);
    else store.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(queue));
  } catch {
    /* quota plein : la file reste en mémoire et continue d'être rejouée */
  }
}

const nextId = (): string => {
  let id = `op-${counter++}`;
  while (queue.some((entry) => entry.id === id)) {
    id = `op-${counter++}`;
  }
  return id;
};

/** Deux opérations identiques en attente ne font qu'une : la seconde est un doublon. */
const signatureOf = (job: OutboxJob): string =>
  `${job.kind}|${job.accountId}|${JSON.stringify(job.payload)}`;

const backoffOf = (attempts: number): number =>
  Math.min(MAX_DELAY, FIRST_DELAY * 2 ** Math.max(0, attempts - 1));

/**
 * Refus définitif : le message n'existe plus (404) ou la requête est mal formée
 * (400). Réessayer n'y changerait rien ; une panne de réseau, une session
 * expirée, un délai dépassé ou la limitation de débit méritent une tentative de plus.
 */
function isPermanent(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const { status } = error;
  if (status === 401 || status === 403 || status === 408 || status === 429) return false;
  return status >= 400 && status < 500;
}

/** Envoi d'une opération : seul endroit qui connaît la route de chaque type. */
export function dispatch(job: OutboxJob): Promise<unknown> {
  switch (job.kind) {
    case "move":
      return mailApi.move(job.accountId, job.payload);
    case "flags":
      return mailApi.setFlags(job.accountId, job.payload);
    case "delete":
      return mailApi.deleteMessage(job.accountId, job.payload);
    case "bulkMove":
      return mailApi.bulkMove(job.accountId, job.payload);
    case "bulkFlags":
      return mailApi.bulkFlags(job.accountId, job.payload);
    case "bulkDelete":
      return mailApi.bulkDelete(job.accountId, job.payload);
    case "purge":
      return mailApi.purgeFolder(job.accountId, job.payload);
  }
}

function drop(entry: OutboxEntry, error: unknown): void {
  queue = queue.filter((item) => item.id !== entry.id);
  persist();
  notifyCount();
  console.warn(`opération ${entry.kind} abandonnée · ${errorText(error)}`);
  listener?.(entry, "dropped");
}

async function attempt(entry: OutboxEntry): Promise<void> {
  try {
    await dispatch(entry);
  } catch (error) {
    if (!queue.includes(entry)) return;
    if (isPermanent(error)) {
      drop(entry, error);
      return;
    }
    entry.attempts += 1;
    if (entry.attempts >= MAX_ATTEMPTS) {
      drop(entry, error);
      return;
    }
    entry.nextRetryAt = Date.now() + backoffOf(entry.attempts);
    persist();
    return;
  }
  if (!queue.includes(entry)) return;
  queue = queue.filter((item) => item !== entry);
  persist();
  notifyCount();
  listener?.(entry, "sent");
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    for (const entry of queue.filter((item) => item.nextRetryAt <= now)) {
      if (queue.includes(entry)) await attempt(entry);
    }
  } finally {
    running = false;
    program();
  }
}

function program(): void {
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
  if (queue.length === 0 || listener === null) return;
  const next = Math.min(...queue.map((entry) => entry.nextRetryAt));
  timer = window.setTimeout(() => {
    timer = null;
    void drain();
  }, Math.max(0, next - Date.now()));
}

export function hasQueuedFlags(job: OutboxJob): boolean {
  return job.kind === "flags" && queue.some((item) => sameFlags(item, job));
}

function sameFlags(item: OutboxEntry, job: OutboxJob): boolean {
  return item.kind === "flags" && job.kind === "flags" && item.accountId === job.accountId &&
    item.payload.folder_path === job.payload.folder_path && item.payload.uid === job.payload.uid;
}
export function enqueue(job: OutboxJob): void {
  if (job.kind === "flags") queue = queue.filter((item) => !sameFlags(item, job));
  const signature = signatureOf(job);
  if (queue.some((entry) => signatureOf(entry) === signature)) return;
  queue = [
    ...queue,
    { ...job, id: nextId(), attempts: 0, nextRetryAt: Date.now() + FIRST_DELAY } as OutboxEntry,
  ];
  persist();
  program();
  notifyCount();
}

/** Force le rejeu immédiat de toute la file, sans attendre le backoff. */
export async function flush(): Promise<void> {
  if (queue.length === 0) return;
  for (const entry of queue) entry.nextRetryAt = 0;
  persist();
  await drain();
}

/** Démarre le processeur unique ; le retour arrête le rejeu (démontage du store). */
export function startOutbox(next: OutboxListener): () => void {
  listener = next;
  program();
  return () => {
    if (listener !== next) return;
    listener = null;
    stopOutbox();
  };
}

function stopOutbox(): void {
  if (timer === null) return;
  window.clearTimeout(timer);
  timer = null;
}

/** Opérations encore en attente : matière d'un indicateur discret, ou d'un test. */
export function pendingCount(): number {
  return queue.length;
}

/** Abonnement au nombre d'actions en attente (badge). Retour = désabonnement. */
export function subscribeOutbox(cb: () => void): () => void {
  countListeners.add(cb);
  return () => {
    countListeners.delete(cb);
  };
}

/** Indique si une suppression ou un déplacement de ce message est encore en file. */
export function isPendingRemoval(accountId: string, folderPath: string, uid: number): boolean {
  return queue.some((entry) => {
    if (entry.accountId !== accountId) return false;
    switch (entry.kind) {
      case "move":
        return entry.payload.from_path === folderPath && entry.payload.uid === uid;
      case "delete":
        return entry.payload.folder_path === folderPath && entry.payload.uid === uid;
      case "bulkMove":
        return entry.payload.from_path === folderPath && entry.payload.uids.includes(uid);
      case "bulkDelete":
        return entry.payload.folder_path === folderPath && entry.payload.uids.includes(uid);
      case "purge":
        return entry.payload.folder_path === folderPath;
      case "flags":
      case "bulkFlags":
        return false;
    }
  });
}

/** Retourne les derniers drapeaux en attente dans la file pour ce message, s'il y en a. */
export function pendingFlagsOf(
  accountId: string,
  folderPath: string,
  uid: number,
): { unread: boolean; starred: boolean } | null {
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    const entry = queue[i];
    if (entry.accountId !== accountId) continue;
    if (
      entry.kind === "flags" &&
      entry.payload.folder_path === folderPath &&
      entry.payload.uid === uid
    ) {
      return { unread: entry.payload.unread, starred: entry.payload.starred };
    }
    if (
      entry.kind === "bulkFlags" &&
      entry.payload.folder_path === folderPath &&
      entry.payload.uids.includes(uid)
    ) {
      return { unread: entry.payload.unread, starred: entry.payload.starred };
    }
  }
  return null;
}

/** Vide la file sans rien envoyer. */
export function discardOutbox(): void {
  generation += 1;
  queue = [];
  persist();
  stopOutbox();
  notifyCount();
}
