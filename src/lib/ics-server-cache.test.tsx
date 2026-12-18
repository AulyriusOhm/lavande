import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ExternalEvent, ServerCalendarSource } from "@/lib/api";
import { saveCalendars, type CalendarDef } from "@/lib/calendars";

const api = vi.hoisted(() => ({
  mode: { webmail: true },
  serverCalendarEvents: vi.fn(async (): Promise<{ sources: ServerCalendarSource[] }> => ({ sources: [] })),
  serverCalendarRefresh: vi.fn(async () => ({ refreshed: 0 })),
  caldavSourceEvents: vi.fn(async (): Promise<ExternalEvent[]> => []),
  googleEvents: vi.fn(async (_accountId: string, _input: unknown): Promise<ExternalEvent[]> => []),
  importIcs: vi.fn(async (): Promise<ExternalEvent[]> => []),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      get webmail() {
        return api.mode.webmail;
      },
      serverCalendarEvents: api.serverCalendarEvents,
      serverCalendarRefresh: api.serverCalendarRefresh,
      caldavSourceEvents: api.caldavSourceEvents,
      googleEvents: api.googleEvents,
      importIcs: api.importIcs,
    },
  };
});

import { ICS_STORAGE_KEY, loadIcsState, useCalendarSources, useExternalCalendarRefresh } from "@/lib/ics";

class FakeEventSource {
  static current: FakeEventSource | null = null;
  closed = false;
  private listeners: Record<string, (() => void)[]> = {};

  constructor() {
    FakeEventSource.current = this;
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners[type] = [...(this.listeners[type] ?? []), listener];
  }

  close() {
    this.closed = true;
  }

  emit(type: string) {
    for (const listener of this.listeners[type] ?? []) listener();
  }
}

const CALDAV: CalendarDef = {
  id: "agenda-travail",
  name: "Travail",
  tone: 1,
  source: { kind: "caldav", sourceId: "src-caldav" },
};

const GOOGLE: CalendarDef = {
  id: "mon-agenda",
  name: "Mon agenda",
  tone: 2,
  source: { kind: "google", accountId: "gmail", calendarId: "primary" },
};

const ICS: CalendarDef = {
  id: "exemple-tld",
  name: "exemple.tld",
  tone: 3,
  source: { kind: "ics", url: "https://exemple.tld/cal.ics" },
};

const payload = (uid: string, title: string): ExternalEvent => ({
  uid,
  title,
  date: "2026-03-15",
  start: "09:00",
  end: "10:00",
  all_day: false,
  timezone: "UTC",
  location: null,
  description: null,
  recurring: false,
  source: "Travail",
});

const nowSeconds = () => Math.floor(Date.now() / 1000);

const caldavSource = (events: ExternalEvent[], refreshedAt = nowSeconds()): ServerCalendarSource => ({
  id: "src-caldav",
  name: "Travail",
  kind: "caldav",
  refreshed_at: refreshedAt,
  events,
});

const googleSource = (events: ExternalEvent[], refreshedAt = nowSeconds()): ServerCalendarSource => ({
  id: "google:gmail:primary",
  name: "Mon agenda",
  kind: "google",
  refreshed_at: refreshedAt,
  events,
});

const icsSource = (events: ExternalEvent[], refreshedAt = nowSeconds()): ServerCalendarSource => ({
  id: "ics:exemple-tld",
  name: "exemple.tld",
  kind: "ics",
  refreshed_at: refreshedAt,
  events,
});

const mount = (calendars: CalendarDef[], notify = vi.fn()) =>
  renderHook(() => useExternalCalendarRefresh(calendars, notify));

const titles = (id: string) => loadIcsState().events[id]?.map((event) => event.title);

beforeEach(() => {
  window.localStorage.clear();
  api.mode.webmail = true;
  api.serverCalendarEvents.mockReset();
  api.serverCalendarEvents.mockResolvedValue({ sources: [] });
  api.serverCalendarRefresh.mockReset();
  api.serverCalendarRefresh.mockResolvedValue({ refreshed: 0 });
  api.caldavSourceEvents.mockReset();
  api.caldavSourceEvents.mockResolvedValue([]);
  api.googleEvents.mockReset();
  api.googleEvents.mockResolvedValue([]);
  api.importIcs.mockReset();
  api.importIcs.mockResolvedValue([]);
  FakeEventSource.current = null;
  vi.stubGlobal("EventSource", FakeEventSource);
});

describe("webmail · cache d'agenda du serveur", () => {
  it("lit CalDAV, Google et ICS dans le cache, sans aucun fetch client", async () => {
    api.serverCalendarEvents.mockResolvedValue({
      sources: [
        caldavSource([payload("c1", "Point équipe")]),
        googleSource([payload("g1", "Déjeuner")]),
        icsSource([payload("i1", "Jour férié")]),
      ],
    });

    const { result } = mount([CALDAV, GOOGLE, ICS]);

    await waitFor(() =>
      expect(result.current.ics.events["agenda-travail"]?.map((event) => event.title)).toEqual([
        "Point équipe",
      ]),
    );
    expect(result.current.ics.events["mon-agenda"]?.map((event) => event.title)).toEqual(["Déjeuner"]);
    await waitFor(() => expect(titles("exemple-tld")).toEqual(["Jour férié"]));
    expect(result.current.ics.events["exemple-tld"]?.[0].id).toBe("ics:exemple-tld:i1");

    expect(api.importIcs).not.toHaveBeenCalled();
    expect(api.caldavSourceEvents).not.toHaveBeenCalled();
    expect(api.googleEvents).not.toHaveBeenCalled();
    expect(api.serverCalendarRefresh).not.toHaveBeenCalled();
  });

  it("garde l'identité des événements du client (id, calendrier, lien CalDAV)", async () => {
    api.serverCalendarEvents.mockResolvedValue({
      sources: [caldavSource([{ ...payload("c1", "Point équipe"), etag: "\"v1\"" }])],
    });

    const { result } = mount([CALDAV]);

    await waitFor(() => expect(result.current.ics.events["agenda-travail"]).toHaveLength(1));
    const [event] = result.current.ics.events["agenda-travail"];
    expect(event.id).toBe("caldav:agenda-travail:c1");
    expect(event.calendar).toBe("Travail");
    expect(event.external).toBe(true);
    expect(event.caldav).toEqual({ sourceId: "src-caldav", uid: "c1", etag: "\"v1\"" });
    expect(result.current.ics.synced["agenda-travail"]).toBeGreaterThan(0);
  });

  it("relit les sources au serveur quand son cache a expiré", async () => {
    api.serverCalendarEvents
      .mockResolvedValueOnce({ sources: [caldavSource([], 0)] })
      .mockResolvedValueOnce({ sources: [caldavSource([payload("c2", "Nouveau créneau")])] });

    const { result } = mount([CALDAV]);

    await waitFor(() => expect(api.serverCalendarRefresh).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(result.current.ics.events["agenda-travail"]?.map((event) => event.title)).toEqual([
        "Nouveau créneau",
      ]),
    );
    expect(api.serverCalendarEvents).toHaveBeenCalledTimes(2);
    expect(api.caldavSourceEvents).not.toHaveBeenCalled();
  });

  it("un rafraîchissement demandé passe par le serveur, jamais par un fetch client", async () => {
    api.serverCalendarEvents.mockResolvedValue({ sources: [caldavSource([payload("c3", "Réunion")])] });

    const { result } = mount([CALDAV]);
    await waitFor(() => expect(titles("agenda-travail")).toEqual(["Réunion"]));

    api.serverCalendarRefresh.mockClear();
    api.serverCalendarEvents.mockClear();
    await act(async () => {
      await result.current.refresh([CALDAV]);
    });

    expect(api.serverCalendarRefresh).toHaveBeenCalledTimes(1);
    expect(api.serverCalendarEvents).toHaveBeenCalledTimes(1);
    expect(api.caldavSourceEvents).not.toHaveBeenCalled();
    expect(result.current.syncing).toBe(false);
  });

  it("relit son cache quand le serveur publie calendar-updated", async () => {
    window.localStorage.setItem(
      ICS_STORAGE_KEY,
      JSON.stringify({ events: {}, synced: { "agenda-travail": Date.now() } }),
    );
    const { result } = mount([CALDAV]);
    await waitFor(() => expect(FakeEventSource.current).not.toBeNull());
    await waitFor(() => expect(api.serverCalendarEvents).toHaveBeenCalledTimes(1));

    api.serverCalendarEvents.mockResolvedValue({ sources: [caldavSource([payload("c5", "Réunion tardive")])] });
    const stream = FakeEventSource.current as FakeEventSource;
    act(() => {
      stream.emit("calendar-updated");
    });

    await waitFor(() =>
      expect(result.current.ics.events["agenda-travail"]?.map((event) => event.title)).toEqual([
        "Réunion tardive",
      ]),
    );
    expect(api.serverCalendarEvents).toHaveBeenCalledTimes(2);
    expect(api.serverCalendarRefresh).not.toHaveBeenCalled();
    expect(api.importIcs).not.toHaveBeenCalled();
  });

  it("un cache illisible laisse les événements en place et n'affole pas la boucle", async () => {
    window.localStorage.setItem(
      ICS_STORAGE_KEY,
      JSON.stringify({ events: { "agenda-travail": [{ ...payload("c1", "Point équipe"), id: "caldav:agenda-travail:c1", external: true }] }, synced: { "agenda-travail": Date.now() } }),
    );
    api.serverCalendarEvents.mockRejectedValue(new Error("serveur muet"));

    const { result } = mount([CALDAV]);

    await waitFor(() => expect(api.serverCalendarEvents).toHaveBeenCalledTimes(1));
    expect(result.current.ics.events["agenda-travail"]?.map((event) => event.title)).toEqual([
      "Point équipe",
    ]);
    expect(api.serverCalendarRefresh).not.toHaveBeenCalled();
  });
});

describe("mode classique · fetch client inchangé", () => {
  it("relit un CalDAV par le démon local", async () => {
    api.mode.webmail = false;
    api.caldavSourceEvents.mockResolvedValue([payload("c4", "Réunion locale")]);

    const { result } = mount([CALDAV]);

    await waitFor(() => expect(api.caldavSourceEvents).toHaveBeenCalledWith("src-caldav"));
    await waitFor(() =>
      expect(result.current.ics.events["agenda-travail"]?.map((event) => event.id)).toEqual([
        "caldav:agenda-travail:c4",
      ]),
    );
    expect(api.serverCalendarEvents).not.toHaveBeenCalled();
    expect(api.serverCalendarRefresh).not.toHaveBeenCalled();
  });

  it("relit un ICS par un fetch client, sans passer par le serveur", async () => {
    api.mode.webmail = false;
    api.importIcs.mockResolvedValue([payload("i4", "Jour férié local")]);

    const { result } = mount([ICS]);

    await waitFor(() =>
      expect(api.importIcs).toHaveBeenCalledWith({
        url: "https://exemple.tld/cal.ics",
        source: "exemple.tld",
      }),
    );
    await waitFor(() =>
      expect(result.current.ics.events["exemple-tld"]?.map((event) => event.id)).toEqual([
        "ics:exemple-tld:i4",
      ]),
    );
    expect(api.serverCalendarEvents).not.toHaveBeenCalled();
    expect(api.serverCalendarRefresh).not.toHaveBeenCalled();
  });

  it("relit un calendrier Google par le démon local", async () => {
    api.mode.webmail = false;
    api.googleEvents.mockResolvedValue([payload("g4", "Déjeuner local")]);

    mount([GOOGLE]);

    await waitFor(() => expect(api.googleEvents).toHaveBeenCalledTimes(1));
    expect(api.googleEvents.mock.calls[0][0]).toBe("gmail");
    expect(api.googleEvents.mock.calls[0][1]).toMatchObject({ calendar_id: "primary" });
    await waitFor(() => expect(titles("mon-agenda")).toEqual(["Déjeuner local"]));
    expect(api.serverCalendarEvents).not.toHaveBeenCalled();
  });
});

describe("webmail · bouton Actualiser des réglages", () => {
  it("passe par le cache du serveur, jamais par un fetch client", async () => {
    saveCalendars([CALDAV]);
    api.serverCalendarEvents.mockResolvedValue({
      sources: [caldavSource([payload("c9", "Réunion serveur")])],
    });
    const notify = vi.fn();
    const { result } = renderHook(() => useCalendarSources(notify));
    await waitFor(() => expect(result.current.calendars).toHaveLength(1));
    api.serverCalendarRefresh.mockClear();
    api.serverCalendarEvents.mockClear();

    let refreshed = false;
    await act(async () => {
      refreshed = await result.current.refresh(CALDAV);
    });

    expect(refreshed).toBe(true);
    expect(api.serverCalendarRefresh).toHaveBeenCalledTimes(1);
    expect(api.serverCalendarEvents).toHaveBeenCalledTimes(1);
    expect(api.caldavSourceEvents).not.toHaveBeenCalled();
    expect(loadIcsState().events["agenda-travail"]?.map((event) => event.title)).toEqual([
      "Réunion serveur",
    ]);
    expect(notify).toHaveBeenCalledWith("Calendrier relu · Travail · 1 événement");
  });
});
