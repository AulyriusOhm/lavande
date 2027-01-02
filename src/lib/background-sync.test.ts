import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountPerimeter } from "@/lib/prefs";
import type { CalendarEvent } from "@/lib/calendar";

const { invokeMock, native } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  native: { value: true },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@/lib/native", () => ({ isNativeShell: () => native.value }));

async function load() {
  vi.resetModules();
  return import("@/lib/background-sync");
}

const perimeter = (mails: boolean): AccountPerimeter => ({ mails, calendar: true, contacts: false });

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({});
  native.value = true;
});

describe("synchronisation de fond Android", () => {
  it("ne charge aucun plugin hors coquille Android", async () => {
    native.value = false;
    const { backgroundSyncSupported, readBackgroundSync, syncMutedAccounts, writeBackgroundSync } =
      await load();

    expect(backgroundSyncSupported()).toBe(false);
    expect(await readBackgroundSync()).toBe(false);
    await writeBackgroundSync(true);
    await syncMutedAccounts([{ id: "gmail" }], { gmail: perimeter(false) });

    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("lit l'état natif et retombe sur faux quand le natif échoue", async () => {
    const { readBackgroundSync } = await load();
    invokeMock.mockResolvedValueOnce({ enabled: true });

    expect(await readBackgroundSync()).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("plugin:lavandebgsync|background_sync_state", undefined);

    invokeMock.mockRejectedValueOnce("plugin absent");
    expect(await readBackgroundSync()).toBe(false);
  });

  it("écrit l'interrupteur avec son argument", async () => {
    const { writeBackgroundSync } = await load();

    await writeBackgroundSync(false);

    expect(invokeMock).toHaveBeenCalledWith("plugin:lavandebgsync|set_background_sync", { enabled: false });
  });

  it("ne pousse que les comptes dont les mails sont coupés, une seule fois", async () => {
    const { syncMutedAccounts } = await load();
    const accounts = [{ id: "gmail" }, { id: "pro" }, { id: "ovh" }];
    const perimeters = { gmail: perimeter(false), ovh: perimeter(false) };

    await syncMutedAccounts(accounts, perimeters);

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("plugin:lavandebgsync|set_muted_accounts", {
      ids: ["gmail", "ovh"], enabled: true, importantOnly: false, silent: [],
    });

    await syncMutedAccounts(accounts, { ...perimeters, pro: perimeter(true) });
    expect(invokeMock).toHaveBeenCalledTimes(1);

    await syncMutedAccounts(accounts, { ...perimeters, pro: perimeter(false) });
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(invokeMock).toHaveBeenLastCalledWith("plugin:lavandebgsync|set_muted_accounts", {
      ids: ["gmail", "pro", "ovh"], enabled: true, importantOnly: false, silent: [],
    });
  });

  it("conserve les comptes muets des périmètres même avant le chargement de la liste des comptes", async () => {
    const { syncMutedAccounts } = await load();

    await syncMutedAccounts([], { google: perimeter(false), pro: perimeter(true) });

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("plugin:lavandebgsync|set_muted_accounts", {
      ids: ["google"], enabled: true, importantOnly: false, silent: [],
    });
  });

  it("transmet les créneaux de nuit et de demain, même au changement d'heure", async () => {
    const { syncWidgetAgenda } = await load();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-03-29T00:15:00"));
      const seconds = (local: string) => new Date(local).getTime() / 1000;
      const date = "2026-03-30";
      await syncWidgetAgenda([
        { id: "night", date: "2026-03-28", start: "23:00", end: "04:00", title: "Nuit" },
        { id: "ics:pro:x@20260330", date, start: "", end: "", title: "Salon", location: "Lyon" },
        { id: "late", date, start: "23:30", end: "", title: "Appel" },
      ], []);
      expect(invokeMock).toHaveBeenCalledWith("plugin:lavandebgsync|set_widget_agenda_summary", {
        now: seconds("2026-03-29T00:15"),
        dayStart: seconds("2026-03-29T00:00"),
        dayEnd: seconds("2026-03-30T00:00"),
        events: [
          expect.objectContaining({ id: "night", end: seconds("2026-03-29T04:00") }),
          expect.objectContaining({
            id: "ics:pro:x@20260330", location: "Lyon",
            start: seconds("2026-03-30T00:00"), end: seconds("2026-03-31T00:00"),
          }),
          expect.objectContaining({ id: "late", end: seconds("2026-03-31T00:30") }),
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("sépare les comptes silencieux du widget et retransmet le filtre", async () => {
    const { syncMutedAccounts } = await load();
    const prefs = { enabled: false, accounts: { pro: false }, calendar: true, calendarMinutes: 10 };
    await syncMutedAccounts([{ id: "pro" }], {}, prefs);
    await syncMutedAccounts([{ id: "pro" }], {}, { ...prefs, enabled: true, importantOnly: true });
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(invokeMock).toHaveBeenLastCalledWith("plugin:lavandebgsync|set_muted_accounts", {
      ids: [], enabled: true, importantOnly: true, silent: ["pro"],
    });
  });

  it("repousse l'agenda du widget à chaque tranche de 5 minutes", async () => {
    const { useWidgetAgendaSync } = await load();
    const { renderHook, act } = await import("@testing-library/react");
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-05T10:00:00"));
      const events: CalendarEvent[] = [
        { id: "e1", date: "2026-01-05", start: "10:00", end: "11:00", title: "Réunion" },
      ];
      const view = renderHook(() => useWidgetAgendaSync(events, []));
      await act(async () => {
        await Promise.resolve();
      });
      expect(invokeMock).toHaveBeenCalledTimes(1);
      const first = invokeMock.mock.calls[0] as unknown[];
      expect(first[0]).toBe("plugin:lavandebgsync|set_widget_agenda_summary");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
      });
      expect(invokeMock).toHaveBeenCalledTimes(2);

      view.unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
      });
      expect(invokeMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
