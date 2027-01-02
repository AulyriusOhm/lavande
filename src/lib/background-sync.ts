/** Synchronisation de fond Android via le plugin natif `lavandebgsync`. */
import { useEffect } from "react";
import { isNativeShell } from "@/lib/native";
import { DEFAULT_NOTIFICATIONS, perimeterOf, type AccountPerimeter, type NotificationPrefs } from "@/lib/prefs";
import type { CalendarEvent } from "@/lib/calendar";
import { toneOfEvent, type CalendarDef } from "@/lib/calendars";

function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return import("@tauri-apps/api/core").then(({ invoke }) =>
    invoke<T>(`plugin:lavandebgsync|${command}`, args),
  );
}

export function backgroundSyncSupported(): boolean {
  return isNativeShell();
}

export async function readBackgroundSync(): Promise<boolean> {
  if (!backgroundSyncSupported()) return false;
  try {
    const { enabled } = await call<{ enabled: boolean }>("background_sync_state");
    return enabled === true;
  } catch {
    return false;
  }
}

export async function writeBackgroundSync(enabled: boolean): Promise<void> {
  if (!backgroundSyncSupported()) return;
  await call("set_background_sync", { enabled });
}

/** Dernier jeu d'identifiants poussé : un même jeu n'est jamais renvoyé. */
let pushed: string | null = null;

export async function syncMutedAccounts(
  accounts: { id: string }[],
  perimeters: Record<string, AccountPerimeter>,
  notifications: NotificationPrefs = DEFAULT_NOTIFICATIONS,
): Promise<void> {
  if (!backgroundSyncSupported()) return;
  const ids = accounts
    .filter((account) => !perimeterOf(perimeters, account.id).mails)
    .map((account) => account.id);
  const seen = new Set(ids);
  for (const [accountId, perimeter] of Object.entries(perimeters)) {
    if (perimeter && perimeter.mails === false && !seen.has(accountId)) {
      ids.push(accountId);
      seen.add(accountId);
    }
  }
  const args = {
    ids,
    enabled: notifications.enabled,
    importantOnly: notifications.importantOnly === true,
    silent: Object.keys(notifications.accounts).filter((id) => !notifications.accounts[id]),
  };
  const key = JSON.stringify(args);
  if (key === pushed) return;
  await call("set_muted_accounts", args);
  pushed = key;
}

/** Le natif suit le périmètre mails de chaque compte. */
export function useMutedAccountsSync(
  accounts: { id: string }[],
  perimeters: Record<string, AccountPerimeter>,
  notifications: NotificationPrefs,
): void {
  useEffect(() => {
    void syncMutedAccounts(accounts, perimeters, notifications).catch((error) =>
      console.warn("Réglages de notification Android non transmis", error),
    );
  }, [accounts, perimeters, notifications]);
}

/** Dernier résumé agenda poussé : un même jeu n'est jamais renvoyé. */
let pushedAgenda: string | null = null;

/** Pousse les événements au plugin natif pour alimenter le widget agenda. */
export async function syncWidgetAgenda(
  events: CalendarEvent[],
  calendars: CalendarDef[],
): Promise<void> {
  if (!backgroundSyncSupported()) return;
  const widgetEvents = events.flatMap((event) => {
    // Comme le serveur : journée entière, durée implicite d'une heure ou fin le lendemain.
    const start = new Date(`${event.date}T${event.start || "00:00"}`);
    const end = event.start && event.end
      ? new Date(`${event.date}T${event.end}`)
      : new Date(start.getTime() + (event.start ? 3_600_000 : 0));
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return [];
    if (end <= start) end.setDate(end.getDate() + 1);
    return [{
      id: event.id,
      title: event.title,
      start: Math.floor(start.getTime() / 1000),
      end: Math.floor(end.getTime() / 1000),
      calendar: event.calendar ?? "",
      tone: toneOfEvent(event, calendars),
      location: event.location ?? null,
    }];
  });
  const nowDate = new Date();
  const now = Math.floor(nowDate.getTime() / 1000);
  const midnight = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const dayStart = midnight.getTime() / 1000;
  const dayEnd = midnight.setDate(midnight.getDate() + 1) / 1000;
  const key = JSON.stringify(widgetEvents) + ":" + dayStart + ":" + Math.floor(now / 300);
  if (key === pushedAgenda) return;
  await call("set_widget_agenda_summary", { events: widgetEvents, now, dayStart, dayEnd });
  pushedAgenda = key;
}

export function useWidgetAgendaSync(events: CalendarEvent[], calendars: CalendarDef[]): void {
  useEffect(() => {
    const sync = () => {
      void syncWidgetAgenda(events, calendars).catch(() => undefined);
    };
    sync();
    const timer = window.setInterval(sync, 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [events, calendars]);
}
