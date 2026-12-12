import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

/** Mode servi par l'hôte et document de définitions : chaque test choisit le sien. */
const server = vi.hoisted(() => ({
  webmail: false,
  get: vi.fn(async (): Promise<{ definitions: unknown[]; initialized?: boolean }> => ({ definitions: [] })),
  put: vi.fn(async (definitions: unknown[]) => ({ definitions })),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      get webmail() {
        return server.webmail;
      },
      serverCalendarDefinitionsGet: server.get,
      serverCalendarDefinitionsPut: server.put,
      eventsUrl: async () => "/api/events",
    },
  };
});

import {
  DEFAULT_CALENDARS,
  TONE_DOT,
  TONE_PILL,
  agendaCalendars,
  calendarAccountId,
  calendarActivated,
  calendarSourceKind,
  calendarsInUse,
  googleRefOf,
  isExternalCalendar,
  isGoogleCalendar,
  loadCalendars,
  saveCalendars,
  toneOfEvent,
  useCalendarDefinitions,
  useCalendars,
  useCalendarServerSync,
  type CalendarDef,
} from "@/lib/calendars";
import type { CalendarEvent } from "@/lib/calendar";

const KEY = "lavande.calendars.v1";

const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "e0",
  date: "2026-11-12",
  start: "09:00",
  end: "10:00",
  title: "Rendez-vous",
  ...over,
});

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

const mountSync = () =>
  renderHook(() => ({
    definitions: useCalendarDefinitions(),
    agenda: useCalendars(),
    sync: useCalendarServerSync(),
  }));

/** Laisse passer le debounce du PUT (500 ms) avant de conclure à son absence. */
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
  });
};

const FAMILLE: CalendarDef = { id: "famille", name: "Famille", tone: 4 };

beforeEach(() => {
  window.localStorage.clear();
  server.webmail = false;
  server.get.mockReset().mockResolvedValue({ definitions: [] });
  server.put.mockReset().mockImplementation(async (definitions) => ({ definitions }));
  FakeEventSource.current = null;
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("calendars · tons", () => {
  it("expose un ton par index de palette", () => {
    expect(TONE_PILL).toHaveLength(5);
    expect(TONE_DOT).toHaveLength(5);
  });

  it("donne la priorité au ton libre de l'événement", () => {
    expect(toneOfEvent({ tone: 4, calendar: "Pro" }, DEFAULT_CALENDARS)).toBe(4);
  });

  it("retombe sur le ton du calendrier référencé", () => {
    expect(toneOfEvent({ calendar: "Perso" }, DEFAULT_CALENDARS)).toBe(2);
    expect(toneOfEvent({ calendar: "Clients" }, DEFAULT_CALENDARS)).toBe(3);
  });

  it("retombe sur le ton 0 sans calendrier connu", () => {
    expect(toneOfEvent({}, DEFAULT_CALENDARS)).toBe(0);
    expect(toneOfEvent({ calendar: "Inconnu" }, DEFAULT_CALENDARS)).toBe(0);
  });

  it("ramène un ton hors palette dans la palette", () => {
    expect(toneOfEvent({ tone: 7 }, DEFAULT_CALENDARS)).toBe(2);
  });
});

describe("calendars · persistance", () => {
  it("retombe sur les calendriers par défaut sans donnée", () => {
    expect(loadCalendars()).toEqual(DEFAULT_CALENDARS);
  });

  it("fait un aller-retour complet", () => {
    const saved: CalendarDef[] = [
      { id: "pro", name: "Pro", tone: 1 },
      { id: "famille", name: "Famille", tone: 4 },
    ];

    saveCalendars(saved);

    expect(window.localStorage.getItem(KEY)).toBe(JSON.stringify(saved));
    expect(loadCalendars()).toEqual(saved);
  });

  it("ignore une valeur corrompue", () => {
    window.localStorage.setItem(KEY, "{pas du json");
    expect(loadCalendars()).toEqual(DEFAULT_CALENDARS);

    window.localStorage.setItem(KEY, JSON.stringify([{ id: 3 }]));
    expect(loadCalendars()).toEqual(DEFAULT_CALENDARS);
  });
});

describe("calendars · calendriers utilisés", () => {
  it("ajoute les calendriers référencés absents de la liste", () => {
    const list = calendarsInUse(
      [event({ calendar: "Pro" }), event({ id: "e1", calendar: "Clients" }), event({ id: "e2", calendar: "Famille" })],
      [DEFAULT_CALENDARS[0]],
    );

    expect(list.map((entry) => entry.name)).toEqual(["Pro", "Clients", "Famille"]);
    expect(list[2]).toEqual({ id: "famille", name: "Famille", tone: 0 });
  });

  it("reste stable et dédoublonne les noms", () => {
    const events = [event({ calendar: "Perso" }), event({ id: "e1", calendar: "Perso" })];

    expect(calendarsInUse(events, DEFAULT_CALENDARS)).toEqual(DEFAULT_CALENDARS);
    expect(calendarsInUse(events, DEFAULT_CALENDARS)).toEqual(calendarsInUse(events, DEFAULT_CALENDARS));
  });

  it("n'invente aucun calendrier pour un événement sans calendrier", () => {
    expect(calendarsInUse([event(), event({ id: "e1", calendar: "" })], DEFAULT_CALENDARS)).toEqual(
      DEFAULT_CALENDARS,
    );
    expect(calendarsInUse([event(), event({ id: "e1", calendar: "" })], [])).toEqual([]);
  });
});

describe("calendars · sources Google", () => {
  const agenda: CalendarDef = {
    id: "agenda",
    name: "Agenda",
    tone: 2,
    source: { kind: "google", accountId: "gmail", calendarId: "primary" },
  };

  it("expose le compte et le calendrier visés, sans jeton", () => {
    expect(isGoogleCalendar(agenda)).toBe(true);
    expect(googleRefOf(agenda)).toEqual({ accountId: "gmail", calendarId: "primary" });
    expect(isExternalCalendar(agenda)).toBe(true);
  });

  it("laisse les autres sources intactes", () => {
    expect(isGoogleCalendar(DEFAULT_CALENDARS[0])).toBe(false);
    expect(googleRefOf(DEFAULT_CALENDARS[0])).toBeUndefined();
    expect(isExternalCalendar(DEFAULT_CALENDARS[0])).toBe(false);
    expect(googleRefOf({ id: "t", name: "T", tone: 1, source: { kind: "ics", url: "https://x.tld/c.ics" } })).toBeUndefined();
  });

  it("fait un aller-retour sur une source Google", () => {
    const list: CalendarDef[] = [...DEFAULT_CALENDARS, agenda];

    saveCalendars(list);

    expect(loadCalendars()).toEqual(list);
  });

  it("retombe sur un calendrier local quand la source Google est incomplète", () => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify([{ id: "agenda", name: "Agenda", tone: 2, source: { kind: "google", accountId: "" } }]),
    );

    expect(loadCalendars()).toEqual([{ id: "agenda", name: "Agenda", tone: 2 }]);
  });
});

const gmail: CalendarDef = {
  id: "gmail-prive",
  name: "Privé",
  tone: 1,
  source: { kind: "google", accountId: "gmail", calendarId: "primary" },
};

describe("calendars · périmètre du compte", () => {
  it("rattache un calendrier à un compte seulement pour Google", () => {
    expect(calendarAccountId(gmail)).toBe("gmail");
    expect(calendarAccountId(DEFAULT_CALENDARS[0])).toBeUndefined();
    expect(
      calendarAccountId({ id: "t", name: "T", tone: 0, source: { kind: "caldav", sourceId: "t" } }),
    ).toBeUndefined();
    expect(calendarAccountId({ id: "i", name: "I", tone: 0, source: { kind: "ics" } })).toBeUndefined();
  });

  it("nomme le type de chaque source", () => {
    expect(calendarSourceKind(DEFAULT_CALENDARS[0])).toBe("local");
    expect(calendarSourceKind({ id: "i", name: "I", tone: 0, source: { kind: "ics" } })).toBe("ICS");
    expect(calendarSourceKind({ id: "c", name: "C", tone: 0, source: { kind: "caldav", sourceId: "c" } })).toBe(
      "CalDAV",
    );
    expect(calendarSourceKind(gmail)).toBe("Google");
  });

  it("sort de l'agenda une source Google dont le compte a coupé l'agenda", () => {
    const list = [...DEFAULT_CALENDARS, gmail];
    const off = { gmail: { mails: true, calendar: false, contacts: false } };

    expect(calendarActivated(gmail, {})).toBe(true);
    expect(calendarActivated(gmail, off)).toBe(false);
    expect(calendarActivated(DEFAULT_CALENDARS[0], off)).toBe(true);
    expect(agendaCalendars(list, off)).toEqual([...DEFAULT_CALENDARS]);
    expect(agendaCalendars(list, {})).toEqual(list);
  });

  it("garde la source en pause hors de l'agenda mais pas hors du stockage", async () => {
    window.localStorage.setItem("lavande.prefs", JSON.stringify({ perimeters: { gmail: { calendar: false } } }));
    saveCalendars([...DEFAULT_CALENDARS, gmail]);

    const { result } = renderHook(() => ({
      agenda: useCalendars(),
      all: useCalendarDefinitions(),
    }));

    expect(result.current.agenda[0].map((entry) => entry.id)).toEqual(["pro", "perso", "clients"]);
    expect(result.current.all[0].map((entry) => entry.id)).toEqual(["pro", "perso", "clients", "gmail-prive"]);

    await act(async () => {
      result.current.agenda[1]([...result.current.agenda[0], { id: "famille", name: "Famille", tone: 2 }]);
    });

    expect(loadCalendars().map((entry) => entry.id)).toEqual([
      "pro",
      "perso",
      "clients",
      "gmail-prive",
      "famille",
    ]);
  });
});

describe("calendars · définitions serveur", () => {
  it("ne parle jamais au serveur en mode classique", async () => {
    const { result } = mountSync();

    act(() => result.current.definitions[1]([...result.current.definitions[0], FAMILLE]));
    await settle();

    expect(server.get).not.toHaveBeenCalled();
    expect(server.put).not.toHaveBeenCalled();
    expect(loadCalendars().map((entry) => entry.id)).toEqual(["pro", "perso", "clients", "famille"]);
    expect(FakeEventSource.current).toBeNull();
  });

  it("relit les définitions du serveur au montage et les garde en cache local", async () => {
    server.webmail = true;
    server.get.mockResolvedValue({
      definitions: [
        { id: "bureau", name: "Bureau", tone: 1 },
        { id: "exemple-tld", name: "exemple.tld", tone: 3, source: { kind: "ics", url: "https://exemple.tld/c.ics" } },
      ],
    });

    const { result } = mountSync();

    await waitFor(() => expect(result.current.definitions[0].map((entry) => entry.id)).toEqual(["bureau", "exemple-tld"]));
    expect(result.current.agenda[0].map((entry) => entry.id)).toEqual(["bureau", "exemple-tld"]);
    expect(loadCalendars().map((entry) => entry.id)).toEqual(["bureau", "exemple-tld"]);
    await settle();
    expect(server.put).not.toHaveBeenCalled();
  });

  it("remonte un changement local en une requête, après le debounce", async () => {
    server.webmail = true;
    server.get.mockResolvedValue({ definitions: DEFAULT_CALENDARS });
    const { result } = mountSync();
    await waitFor(() => expect(server.get).toHaveBeenCalledTimes(1));

    act(() => result.current.definitions[1]([{ id: "bureau", name: "Bureau", tone: 1 }]));
    act(() => result.current.definitions[1]([{ id: "bureau", name: "Bureau", tone: 2 }]));
    await waitFor(() => expect(server.put).toHaveBeenCalledTimes(1), { timeout: 3000 });

    expect(server.put.mock.calls[0][0]).toEqual([{ id: "bureau", name: "Bureau", tone: 2 }]);
  });

  it("adopte le document publié sans le renvoyer, donc sans boucle", async () => {
    server.webmail = true;
    server.get.mockResolvedValue({ definitions: DEFAULT_CALENDARS });
    const { result } = mountSync();
    await waitFor(() => expect(server.get).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(FakeEventSource.current).not.toBeNull());

    server.get.mockResolvedValue({ definitions: [{ id: "bureau", name: "Bureau", tone: 1 }, FAMILLE] });
    act(() => (FakeEventSource.current as FakeEventSource).emit("calendars-updated"));

    await waitFor(() => expect(server.get).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.definitions[0].map((entry) => entry.id)).toEqual(["bureau", "famille"]));
    await settle();

    expect(result.current.agenda[0].map((entry) => entry.id)).toEqual(["bureau", "famille"]);
    expect(server.put).not.toHaveBeenCalled();
  });

  it("ne republie pas le dernier calendrier supprimé sur un autre appareil", async () => {
    server.webmail = true;
    server.get.mockResolvedValue({ definitions: [FAMILLE], initialized: true });
    const { result } = mountSync();
    await waitFor(() => expect(result.current.definitions[0]).toEqual([FAMILLE]));
    server.get.mockResolvedValue({ definitions: [], initialized: true });
    act(() => FakeEventSource.current!.emit("calendars-updated"));
    await waitFor(() => expect(loadCalendars()).toEqual([]));
    await settle();
    expect(server.put).not.toHaveBeenCalled();
  });

  it("apprend au serveur neuf les définitions de l'appareil au lieu de les effacer", async () => {
    server.webmail = true;
    server.get.mockResolvedValue({ definitions: [], initialized: false });
    saveCalendars([{ id: "pro", name: "Pro", tone: 0 }]);

    const { result } = mountSync();

    await waitFor(() => expect(server.put).toHaveBeenCalledTimes(1));
    expect(server.put.mock.calls[0][0]).toEqual([{ id: "pro", name: "Pro", tone: 0 }]);
    await settle();
    expect(server.put).toHaveBeenCalledTimes(1);
    expect(result.current.definitions[0].map((entry) => entry.id)).toEqual(["pro"]);
    expect(loadCalendars().map((entry) => entry.id)).toEqual(["pro"]);
  });

  it("ferme le flux au démontage", async () => {
    server.webmail = true;
    const { unmount } = mountSync();
    await waitFor(() => expect(FakeEventSource.current).not.toBeNull());

    const source = FakeEventSource.current as FakeEventSource;
    unmount();
    expect(source.closed).toBe(true);
  });

  it("garde les définitions locales quand le serveur ne répond pas", async () => {
    server.webmail = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    server.get.mockRejectedValue(new Error("réseau coupé"));
    saveCalendars([{ id: "pro", name: "Pro", tone: 0 }]);

    const { result } = mountSync();
    await waitFor(() => expect(server.get).toHaveBeenCalled());

    act(() => result.current.definitions[1]([{ id: "pro", name: "Pro", tone: 0 }, FAMILLE]));
    await waitFor(() => expect(server.put).toHaveBeenCalledTimes(1), { timeout: 3000 });

    expect(loadCalendars().map((entry) => entry.id)).toEqual(["pro", "famille"]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
