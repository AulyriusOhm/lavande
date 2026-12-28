import type { ApiMessage, ApiThread } from "@/lib/api";
import type { CalendarEvent } from "@/lib/calendar";
import type { Mail } from "@/lib/mail";
import { isTauriShell } from "@/lib/open-external";

export const NOTIFICATION_OPEN_EVENT = "lavande:open-target";

export type MailNotificationTarget = {
  kind: "mail";
  account: string;
  messageId?: string;
  threadId?: string;
  folderPath?: string;
  uid?: number;
};

export type WidgetEventTarget = { kind: "event"; id: string; time: number };

export type NotificationOpenTarget =
  | MailNotificationTarget
  | { kind: "inbox" }
  | { kind: "compose" }
  | { kind: "agenda" | "create"; time: number }
  | WidgetEventTarget;

/** Le serveur préfixe l’UID par le nom, le mobile par le type et l’id du calendrier. */
export function findWidgetEvent(events: CalendarEvent[], target: WidgetEventTarget): CalendarEvent | undefined {
  const exact = events.filter((event) => event.id === target.id);
  if (exact.length === 1) return exact[0];
  if (!target.time) return undefined;
  const matches = (exact.length ? exact : events).filter((event) => {
    const start = new Date(`${event.date}T${event.start || "00:00"}`).getTime() / 1000;
    if (start !== target.time) return false;
    if (exact.length) return true;
    if (!event.external || !event.calendar) return false;
    const uid = /^(?:ics|caldav|google):[^:]+:(.+)$/.exec(event.id)?.[1];
    if (!uid) return false;
    const indexed = /^#\d+(@.*)?$/.exec(uid);
    const suffix = indexed ? `${event.date}:${event.start || "all-day"}${indexed[1] ?? ""}` : uid;
    return target.id === `${event.calendar}:${suffix}`;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

const MAX_ACCOUNT = 128;
const MAX_ID = 512;
const MAX_UID = 4_294_967_295;

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  if (/[\u0000\r\n]/.test(trimmed)) return null;
  return trimmed;
}

function cleanMessageId(value: unknown): string | null {
  const cleaned = cleanText(value, MAX_ID);
  if (!cleaned || cleaned === "null") return null;
  return cleaned;
}

function cleanUid(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
  if (value <= 0 || value > MAX_UID) return undefined;
  return value;
}

function parseLocator(record: Record<string, unknown>): { folderPath: string; uid: number } | null {
  const uid = cleanUid(record.uid);
  if (uid === undefined) return null;
  const rawFolder = record.folderPath ?? record.folder;
  const folderPath = rawFolder === undefined || rawFolder === null ? "INBOX" : cleanText(rawFolder, MAX_ID);
  if (!folderPath || folderPath.toUpperCase() !== "INBOX") return null;
  return { folderPath, uid };
}


/** Localisateur INBOX validé : un uid nu ne vaut que pour la boîte de réception. */
export function notificationLocator(
  target: MailNotificationTarget,
): { folderPath: string; uid: number } | null {
  const uid = cleanUid(target.uid);
  if (uid === undefined) return null;
  const folder = target.folderPath === undefined ? "INBOX" : cleanText(target.folderPath, MAX_ID);
  if (!folder || folder.toUpperCase() !== "INBOX") return null;
  return { folderPath: folder, uid };
}

/** Valide la charge du plugin natif : jamais de champ arbitraire ni d'identité vide. */
export function parseNotificationOpen(payload: unknown): NotificationOpenTarget | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (record.kind === "inbox") return { kind: "inbox" };
  if (record.kind === "compose") return { kind: "compose" };
  if (record.kind === "agenda" || record.kind === "create" || record.kind === "event") {
    const time = record.time === undefined ? 0 : record.time;
    if (typeof time !== "number" || !Number.isInteger(time) || time < 0 || time > 253_402_300_799) return null;
    if (record.kind !== "event") return { kind: record.kind, time };
    const id = cleanText(record.id, MAX_ID);
    return id ? { kind: "event", id, time } : null;
  }
  if (record.kind !== "mail") return null;
  const account = cleanText(record.account, MAX_ACCOUNT);
  if (!account) return null;
  const messageId = cleanMessageId(record.messageId);
  const threadId = cleanText(record.threadId, MAX_ID);
  const locator = parseLocator(record);
  if (!messageId && !threadId && !locator) return null;
  return {
    kind: "mail",
    account,
    ...(messageId ? { messageId } : {}),
    ...(threadId ? { threadId } : {}),
    ...(locator ? locator : {}),
  };
}

export type LiveMailNotice = {
  id?: unknown;
  account?: unknown;
  message_id?: unknown;
  [key: string]: unknown;
};

/**
 * Cible d'une notification SSE : `notice.id` vaut `compte:dossier:uid`, jamais
 * l'identifiant d'un fil. Le message_id prime ; à défaut, seul un uid d'INBOX
 * vérifié sert de localisateur.
 */
export function notificationTargetFromLiveMail(
  notice: LiveMailNotice,
  accountId: string,
  folderPath: string,
): MailNotificationTarget | null {
  const account = cleanText(accountId, MAX_ACCOUNT);
  if (!account || account !== accountId) return null;
  if (cleanText(notice.account, MAX_ACCOUNT) !== account) return null;
  const messageId = cleanMessageId(notice.message_id);
  let locator: { folderPath: string; uid: number } | null = null;
  const folder = cleanText(folderPath, MAX_ID);
  if (folder && folder.toUpperCase() === "INBOX" && typeof notice.id === "string") {
    const prefix = `${account}:${folder}:`;
    if (notice.id.startsWith(prefix)) {
      const suffix = notice.id.slice(prefix.length);
      if (/^[1-9]\d*$/.test(suffix)) {
        const uid = cleanUid(Number(suffix));
        if (uid !== undefined && notice.id === `${prefix}${uid}`) locator = { folderPath: folder, uid };
      }
    }
  }
  if (!messageId && !locator) return null;
  return {
    kind: "mail",
    account,
    ...(messageId ? { messageId } : {}),
    ...(locator ? locator : {}),
  };
}

/** Lit la cible mémorisée par MainActivity ; une seule lecture par toucher. */
export async function consumePendingNotificationOpen(): Promise<NotificationOpenTarget | null> {
  if (!isTauriShell()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const payload = await invoke<unknown>("plugin:lavandebgsync|consume_pending_open");
    return parseNotificationOpen(payload);
  } catch {
    return null;
  }
}

export function sameMessageIdentity(a: string | undefined, b: string): boolean {
  if (typeof a !== "string") return false;
  return a.trim() === b;
}

function sameFolder(a: string | undefined, b: string): boolean {
  if (typeof a !== "string") return false;
  return a === b || (a.toUpperCase() === "INBOX" && b.toUpperCase() === "INBOX");
}

/** Choisit le message visé dans une liste locale, en refusant tout autre compte. */
export function findNotificationMail(mails: Mail[], target: MailNotificationTarget): Mail | null {
  const candidates = mails.filter(
    (mail) =>
      mail.account === target.account &&
      (mail.source?.accountId ?? target.account) === target.account,
  );
  if (target.messageId) {
    return (
      candidates.find((mail) => sameMessageIdentity(mail.messageId, target.messageId!)) ?? null
    );
  }
  if (target.threadId) {
    const inThread = candidates.filter(
      (mail) => mail.threadId === target.threadId || mail.id === target.threadId,
    );
    if (inThread.length === 0) return null;
    return inThread.reduce((latest, mail) =>
      (mail.timestamp ?? 0) > (latest.timestamp ?? 0) ? mail : latest,
    );
  }
  const locator = notificationLocator(target);
  if (locator) {
    return (
      candidates.find(
        (mail) =>
          mail.source &&
          sameFolder(mail.source.folderPath, locator.folderPath) &&
          mail.source.uid === locator.uid,
      ) ?? null
    );
  }
  return null;
}

/** Message exact d'un fil complet rendu par le démon, contrôlé compte par compte. */
export function pickThreadMessage(
  thread: ApiThread,
  target: MailNotificationTarget,
): ApiMessage | null {
  if (thread.account_id !== target.account) return null;
  const messages = thread.messages.filter((message) => message.account_id === target.account);
  if (target.messageId) {
    return (
      messages.find(
        (message) =>
          sameMessageIdentity(message.message_id ?? undefined, target.messageId!) &&
          message.account_id === target.account,
      ) ?? null
    );
  }
  if (target.threadId) {
    if (thread.id !== target.threadId) return null;
    const primary = thread.primary;
    if (!primary || primary.account_id !== target.account) return null;
    return (
      messages.find(
        (message) =>
          message.folder_path === primary.folder_path && message.uid === primary.uid,
      ) ?? null
    );
  }
  const locator = notificationLocator(target);
  if (locator) {
    return (
      messages.find(
        (message) =>
          sameFolder(message.folder_path, locator.folderPath) && message.uid === locator.uid,
      ) ?? null
    );
  }
  return null;
}

export function pickNotificationMessage(
  threads: ApiThread[],
  target: MailNotificationTarget,
): ApiMessage | null {
  for (const thread of threads) {
    if (thread.account_id !== target.account) continue;
    const found = pickThreadMessage(thread, target);
    if (found) return found;
  }
  return null;
}
