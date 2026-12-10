import type { Mail } from "@/lib/mail";
import { isTauriShell } from "@/lib/open-external";

export type DetachedMailSnapshot = {
  mail: Mail;
  threadMessages?: Mail[];
  accountLabel?: string;
  accountEmail?: string;
  accountZimbra?: boolean;
  phishingAlert?: boolean;
  promptInjectionAlert?: boolean;
  pgpLocked?: boolean;
  securityReason?: string;
};

export type MailWindowMessage =
  | { kind: "dock"; mail: Mail }
  | { kind: "reply"; mail: Mail; all?: boolean; body?: string }
  | { kind: "forward"; mail: Mail };

export type MailWindowBus = {
  post: (message: MailWindowMessage) => void;
  close: () => void;
};

const STORAGE_PREFIX = "lavande.mailwin.v1.";
const CHANNEL = "lavande-mail-window";
const HASH_PREFIX = "#mail=";

export function isMailWindow(): boolean {
  return typeof window !== "undefined" && window.location.hash.startsWith(HASH_PREFIX);
}

export function mailWindowIdFromHash(): string | null {
  if (!isMailWindow()) return null;
  try {
    const id = decodeURIComponent(window.location.hash.slice(HASH_PREFIX.length)).trim();
    return id || null;
  } catch {
    return null;
  }
}

export function mailWindowUrl(winId: string): string {
  return `${window.location.origin}${window.location.pathname}?desktop${HASH_PREFIX}${encodeURIComponent(winId)}`;
}

/** Identifiant compatible avec les labels de fenêtre Tauri (`mail-[a-z0-9-]+`). */
export function createMailWindowId(): string {
  const random = Math.random().toString(36).slice(2, 8);
  const stamp = Date.now().toString(36).slice(-4);
  return `mail-${stamp}-${random}`;
}

export function saveDetachedMail(winId: string, snapshot: DetachedMailSnapshot): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${winId}`, JSON.stringify(snapshot));
  } catch {
    // stockage indisponible (navigation privée)
  }
}

export function loadDetachedMail(winId: string): DetachedMailSnapshot | null {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${winId}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const candidate = parsed as Partial<DetachedMailSnapshot>;
    if (!candidate.mail || typeof candidate.mail.id !== "string") return null;
    return candidate as DetachedMailSnapshot;
  } catch {
    return null;
  }
}

export function clearDetachedMail(winId: string): void {
  try {
    window.localStorage.removeItem(`${STORAGE_PREFIX}${winId}`);
  } catch {
    // stockage indisponible
  }
}

export function openMailWindowBus(
  onMessage: (message: MailWindowMessage) => void,
): MailWindowBus | null {
  if (typeof BroadcastChannel === "undefined") return null;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<MailWindowMessage>) => onMessage(event.data);
  return {
    post: (message) => channel.postMessage(message),
    close: () => channel.close(),
  };
}

/**
 * Ouvre un message dans une fenêtre séparée (Tauri `WebviewWindow` ou fenêtre
 * navigateur), permettant de consulter plusieurs mails côte à côte.
 */
export async function openDetachedMailWindow(
  snapshot: DetachedMailSnapshot,
  notify?: (message: string) => void,
): Promise<string | null> {
  const winId = createMailWindowId();
  saveDetachedMail(winId, snapshot);
  const url = mailWindowUrl(winId);
  const title = `${snapshot.mail.subject.trim() || "Message"} — Lavande`;

  if (isTauriShell()) {
    try {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const created = new WebviewWindow(winId, {
        url,
        title,
        width: 820,
        height: 760,
        minWidth: 500,
        minHeight: 440,
        center: true,
      });
      void created.once("tauri://error", () => {
        clearDetachedMail(winId);
        notify?.("Impossible d'ouvrir la fenêtre du message.");
      });
      return winId;
    } catch {
      clearDetachedMail(winId);
      notify?.("Impossible d'ouvrir la fenêtre du message.");
      return null;
    }
  }

  const popup = window.open(url, winId, "width=840,height=760");
  if (!popup) {
    clearDetachedMail(winId);
    notify?.("Fenêtre bloquée par le navigateur : autorise les pop-ups pour ouvrir ce mail à part.");
    return null;
  }
  return winId;
}
