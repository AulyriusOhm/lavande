import { mailApi } from "@/lib/api";
import {
  MAX_ATTACHMENT_BYTES,
  base64Size,
  formatBytes,
  mimeOf,
  readBase64,
  type DraftAttachment,
  type ForwardAttachment,
} from "@/lib/draft";
import type { Mail, MailAttachment } from "@/lib/mail";

const MAX_CACHE_ENTRIES = 24;
const MAX_CACHE_BYTES = 50 * 1024 * 1024;
const bytesCache = new Map<string, { data_base64: string; size: number }>();
let cachedBytes = 0;

function cacheKeyOf(item: ForwardAttachment): string | null {
  if (!item.source || item.index === undefined) return null;
  return `${item.source.accountId}\u0000${item.source.folderPath}\u0000${item.source.uid}\u0000${item.index}`;
}

function forgetBytes(key: string): void {
  const existing = bytesCache.get(key);
  if (existing === undefined) return;
  cachedBytes -= existing.size;
  bytesCache.delete(key);
}

function rememberBytes(key: string, entry: { data_base64: string; size: number }): void {
  forgetBytes(key);
  if (entry.size > MAX_CACHE_BYTES) return;
  while (bytesCache.size > 0 && cachedBytes + entry.size > MAX_CACHE_BYTES) {
    const oldest = bytesCache.keys().next().value;
    if (oldest === undefined) break;
    forgetBytes(oldest);
  }
  bytesCache.set(key, entry);
  cachedBytes += entry.size;
  while (bytesCache.size > MAX_CACHE_ENTRIES) {
    const oldest = bytesCache.keys().next().value;
    if (oldest === undefined) break;
    forgetBytes(oldest);
  }
}

export function clearForwardAttachmentCache(): void {
  bytesCache.clear();
  cachedBytes = 0;
}

function senderLabel(mail: Mail): string {
  const who = mail.folder === "sent" ? "Moi" : mail.name;
  const when = mail.time || mail.date || "";
  return when ? `${who} · ${when}` : who;
}

function mailKey(mail: Mail): string {
  return mail.source
    ? `${mail.source.accountId}\u0000${mail.source.folderPath}\u0000${mail.source.uid}`
    : mail.id;
}

function toForwardAttachments(mail: Mail, fromTarget: boolean): ForwardAttachment[] {
  if (!mail.attachments?.length) return [];
  const fromLabel = senderLabel(mail);
  const result: ForwardAttachment[] = [];
  mail.attachments.forEach((file: MailAttachment, arrayIndex: number) => {
    if (file.inline) return;
    const index = file.index ?? arrayIndex;
    const size = file.bytes ?? (file.data ? base64Size(file.data) : 0);
    result.push({
      id: `${mail.id}:${index}:${file.name}`,
      filename: file.name,
      mime: file.mime || mimeOf(file.name),
      size,
      sizeLabel: file.size || formatBytes(size),
      fromLabel,
      fromTarget,
      ...(mail.source ? { source: mail.source, index } : {}),
      ...(file.data !== undefined ? { data_base64: file.data } : {}),
    });
  });
  return result;
}

/**
 * Rassemble les pièces jointes non-inline du message transféré (en tête,
 * `fromTarget: true`) puis celles des messages précédents de la même
 * conversation, du plus récent au plus ancien. Les brouillons sont ignorés.
 */
export function extractForwardAttachments(target: Mail, threadMessages: Mail[]): ForwardAttachment[] {
  const seenMails = new Set<string>([mailKey(target)]);
  const targetTimestamp = target.timestamp;

  const previous = threadMessages
    .filter((entry) => {
      const key = mailKey(entry);
      if (seenMails.has(key)) return false;
      seenMails.add(key);
      if (entry.folder === "drafts") return false;
      if (targetTimestamp !== undefined && entry.timestamp !== undefined && entry.timestamp > targetTimestamp) {
        return false;
      }
      return true;
    })
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

  return [
    ...toForwardAttachments(target, true),
    ...previous.flatMap((entry) => toForwardAttachments(entry, false)),
  ];
}

/**
 * Fusionne des pièces jointes découvertes après coup (fetch IMAP du fil) dans
 * la liste déjà présentée au composeur, sans doublon.
 */
export function mergeForwardAttachments(
  existing: ForwardAttachment[] | undefined,
  incoming: ForwardAttachment[],
): ForwardAttachment[] {
  if (!existing?.length) return incoming;
  const byId = new Map<string, ForwardAttachment>();
  for (const item of incoming) byId.set(item.id, item);
  const merged: ForwardAttachment[] = [];
  const seen = new Set<string>();
  for (const item of existing) {
    merged.push(byId.get(item.id) ?? item);
    seen.add(item.id);
  }
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      merged.push(item);
      seen.add(item.id);
    }
  }
  return merged;
}

/**
 * Charge les octets d'une pièce jointe d'origine (cache mémoire ou API IMAP,
 * ou octets embarqués en mode démo) en appliquant la limite de taille.
 */
export async function loadForwardAttachment(item: ForwardAttachment): Promise<DraftAttachment> {
  if (item.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(
      `« ${item.filename} » est trop lourd : ${formatBytes(MAX_ATTACHMENT_BYTES)} maximum par fichier.`,
    );
  }
  if (item.data_base64 !== undefined) {
    return {
      filename: item.filename,
      mime: item.mime || mimeOf(item.filename),
      data_base64: item.data_base64,
      size: item.size || base64Size(item.data_base64),
      sourceId: item.id,
    };
  }
  const key = cacheKeyOf(item);
  if (key && item.source && item.index !== undefined) {
    const cached = bytesCache.get(key);
    if (cached) {
      return {
        filename: item.filename,
        mime: item.mime || mimeOf(item.filename),
        data_base64: cached.data_base64,
        size: cached.size,
        sourceId: item.id,
      };
    }
    const blob = await mailApi.attachment(
      item.source.accountId,
      item.source.folderPath,
      item.source.uid,
      item.index,
    );
    const size = blob.size || item.size;
    if (size > MAX_ATTACHMENT_BYTES) {
      throw new Error(
        `« ${item.filename} » est trop lourd : ${formatBytes(MAX_ATTACHMENT_BYTES)} maximum par fichier.`,
      );
    }
    const data_base64 = await readBase64(blob);
    rememberBytes(key, { data_base64, size });
    return {
      filename: item.filename,
      mime: item.mime || mimeOf(item.filename),
      data_base64,
      size,
      sourceId: item.id,
    };
  }
  // Mode démo : fixture sans octets réels côté serveur.
  return {
    filename: item.filename,
    mime: item.mime || mimeOf(item.filename),
    data_base64: "",
    size: item.size,
    sourceId: item.id,
  };
}

/** Taille affichable d'une pièce jointe du brouillon (préserve le libellé des fixtures démo). */
export function attachmentDisplaySize(
  file: DraftAttachment,
  forwardAttachments?: ForwardAttachment[],
): string {
  if (file.size > 0) return formatBytes(file.size);
  if (file.sourceId && forwardAttachments?.length) {
    const match = forwardAttachments.find((entry) => entry.id === file.sourceId);
    if (match?.sizeLabel) return match.sizeLabel;
  }
  return formatBytes(file.size);
}
