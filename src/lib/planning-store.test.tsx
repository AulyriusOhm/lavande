import { StrictMode, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";

/** Mode de connexion de la coquille : chaque test choisit son camp. */
const conn = vi.hoisted(() => ({ remote: false }));

vi.mock("@/lib/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/connection")>();
  return { ...actual, isRemote: () => conn.remote };
});

vi.mock("@/lib/planning-server", () => ({
  ServerPlanningProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="planning-serveur">{children}</div>
  ),
}));
import { PlanningProvider, suggestionsInWindow, usePlanning } from "@/lib/planning-store";
import { PrefsProvider, usePrefs } from "@/lib/prefs";
import { MAIL_SUGGESTIONS, TASKS, dueToneFor, formatDueDate } from "@/lib/tasks";
import type { MailSuggestion, Task } from "@/lib/tasks";
import { createTask } from "@/screens/new-task-sheet";
import { LOCAL_SCHEMA_VERSION, docKey, promotedTaskId, suggestionId, type Doc } from "@/lib/sync/merge";
import { randomDek, wrapForDevice } from "@/lib/sync/crypto";
import { createDevice, createMemoryStorage, emptyState, type SyncStorage } from "@/lib/sync/storage";

// Ce fichier teste les fixtures semées par le provider : il tourne en mode démo.
vi.stubEnv("VITE_MAIL_BACKEND", "demo");

function wrapperFor(storage: SyncStorage) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <PrefsProvider>
        <PlanningProvider storage={storage}>{children}</PlanningProvider>
      </PrefsProvider>
    );
  };
}

function mount(storage: SyncStorage) {
  return renderHook(() => usePlanning(), { wrapper: wrapperFor(storage) });
}

function readOnlyStorage(): SyncStorage {
  const base = emptyState(createDevice("test", "test"));
  const doc: Doc = {
    id: "ro1",
    kind: "task",
    v: LOCAL_SCHEMA_VERSION + 1,
    raw: { title: "Tâche verrouillée", meta: "manuel", state: "todo", due: "demain", dueTone: "soon" },
    fields: {},
    readOnly: true,
    updatedAt: new Date(0).toISOString(),
  };
  return createMemoryStorage({ ...base, docs: { [docKey("task", "ro1")]: doc } });
}

describe("PlanningProvider", () => {
  it("rend les fixtures au premier montage", () => {
    const { result } = mount(createMemoryStorage());

    expect(result.current.tasks.map((task) => task.id).sort()).toEqual(TASKS.map((task) => task.id).sort());
    expect(result.current.suggestions).toHaveLength(MAIL_SUGGESTIONS.length);
    expect(result.current.tasks.find((task) => task.id === "t10")?.title).toBe("Valider la v3 pour la démo client");
    expect(result.current.tasks.find((task) => task.id === "t10")?.description).toContain("Camille");
    expect(result.current.readOnlyIds.size).toBe(0);
    expect(result.current.sync.phase).toBe("unconfigured");
  });

  it("n'injecte les fixtures qu'une fois sous StrictMode", () => {
    const storage = createMemoryStorage();
    const { result } = renderHook(() => usePlanning(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <StrictMode>
          <PrefsProvider>
            <PlanningProvider storage={storage}>{children}</PlanningProvider>
          </PrefsProvider>
        </StrictMode>
      ),
    });

    expect(result.current.tasks.map((task) => task.id).sort()).toEqual(TASKS.map((task) => task.id).sort());
    expect(result.current.suggestions).toHaveLength(MAIL_SUGGESTIONS.length);
    expect(Object.keys(storage.read().docs).filter((key) => key.startsWith("task:"))).toHaveLength(TASKS.length);
    expect(Object.keys(storage.read().docs).filter((key) => key.startsWith("suggestion:"))).toHaveLength(MAIL_SUGGESTIONS.length);
    expect(storage.read().outbox).toHaveLength(0);
  });

  it("ne sème aucune fixture en mode api", () => {
    vi.stubEnv("VITE_MAIL_BACKEND", "api");
    window.localStorage.clear();
    const storage = createMemoryStorage();
    try {
      const { result } = mount(storage);

      expect(result.current.tasks).toHaveLength(0);
      expect(result.current.suggestions).toHaveLength(0);
      expect(result.current.events).toHaveLength(0);
      expect(Object.keys(storage.read().docs)).toHaveLength(0);
      expect(storage.read().outbox).toHaveLength(0);
    } finally {
      vi.stubEnv("VITE_MAIL_BACKEND", "demo");
    }
  });

  it("setTasks bascule un état et le persiste pour un nouveau provider", () => {
    const storage = createMemoryStorage();
    const first = mount(storage);

    act(() => {
      first.result.current.setTasks((current) =>
        current.map((task) => (task.id === "t10" ? { ...task, state: "review" as const } : task)),
      );
    });

    expect(first.result.current.tasks.find((task) => task.id === "t10")?.state).toBe("review");
    expect(storage.read().docs[docKey("task", "t10")]?.raw.state).toBe("review");
    first.unmount();

    const second = mount(storage);
    expect(second.result.current.tasks.find((task) => task.id === "t10")?.state).toBe("review");
  });

  it("conserve une tâche créée avec createTask après remontage", () => {
    const storage = createMemoryStorage();
    const first = mount(storage);
    const nouvelle: Task = {
      id: "t-nouvelle",
      title: "Préparer la rétro",
      meta: "manuel",
      state: "todo",
      due: formatDueDate("2030-01-02"),
      dueTone: dueToneFor("2030-01-02"),
      dueDate: "2030-01-02",
    };

    act(() => {
      first.result.current.setTasks((current) => createTask(current, nouvelle));
    });

    expect(first.result.current.tasks.some((task) => task.id === "t-nouvelle")).toBe(true);
    first.unmount();

    const second = mount(storage);
    const reloaded = second.result.current.tasks.find((task) => task.id === "t-nouvelle");
    expect(reloaded).toEqual(nouvelle);
  });

  it("ignore une date d'échéance corrompue venue d'un autre appareil", () => {
    const base = emptyState(createDevice("test", "test"));
    const doc: Doc = {
      id: "t-abimee",
      kind: "task",
      v: LOCAL_SCHEMA_VERSION,
      raw: {
        title: "Tâche abîmée",
        meta: "manuel",
        state: "todo",
        due: "demain",
        dueTone: "soon",
        dueDate: "n'importe quoi",
      },
      fields: {},
      readOnly: false,
      updatedAt: new Date(0).toISOString(),
    };
    const storage = createMemoryStorage({ ...base, docs: { [docKey("task", "t-abimee")]: doc } });

    const { result } = mount(storage);

    expect(result.current.tasks.find((task) => task.id === "t-abimee")).toBeDefined();
    expect(result.current.tasks.find((task) => task.id === "t-abimee")?.dueDate).toBeUndefined();
  });

  it("promouvoir la même suggestion sur deux appareils donne une seule tâche de même id", () => {
    const left = mount(createMemoryStorage());
    const right = mount(createMemoryStorage());
    const suggestion = left.result.current.suggestions[0];
    const expectedTaskId = promotedTaskId(suggestionId(`${suggestion.account}:${suggestion.mailId}`, suggestion.proposal));

    act(() => {
      left.result.current.addSuggestion(suggestion);
      right.result.current.addSuggestion(suggestion);
    });

    const leftTask = left.result.current.tasks.filter((task) => task.id === expectedTaskId);
    const rightTask = right.result.current.tasks.filter((task) => task.id === expectedTaskId);

    expect(leftTask).toHaveLength(1);
    expect(rightTask).toHaveLength(1);
    expect(leftTask[0].id).toBe(rightTask[0].id);
    expect(leftTask[0].title).toBe(suggestion.proposal);
    expect(leftTask[0].meta).toBe(`mail · ${suggestion.from}`);
    expect(leftTask[0].mailId).toBe(suggestion.mailId);
    expect(left.result.current.suggestions.some((entry) => entry.id === suggestion.id)).toBe(false);
    expect(right.result.current.suggestions.some((entry) => entry.id === suggestion.id)).toBe(false);
  });

  it("dismissSuggestion retire la suggestion sans la faire réapparaître", () => {
    const storage = createMemoryStorage();
    const first = mount(storage);
    const suggestion = first.result.current.suggestions[0];

    act(() => {
      first.result.current.dismissSuggestion(suggestion);
    });

    expect(first.result.current.suggestions.some((entry) => entry.id === suggestion.id)).toBe(false);
    expect(storage.read().docs[docKey("suggestion", suggestion.id)]?.raw.status).toBe("dismissed");
    expect(storage.read().docs[docKey("suggestion", suggestion.id)]?.deletedAt).toBeUndefined();
    first.unmount();

    const second = mount(storage);
    expect(second.result.current.suggestions.some((entry) => entry.id === suggestion.id)).toBe(false);
    expect(second.result.current.suggestions).toHaveLength(MAIL_SUGGESTIONS.length - 1);
  });

  it("refuse de muter une tâche marquée readOnly", () => {
    const storage = readOnlyStorage();
    const { result } = mount(storage);

    expect(result.current.readOnlyIds.has("ro1")).toBe(true);
    expect(result.current.tasks.find((task) => task.id === "ro1")?.state).toBe("todo");

    act(() => {
      result.current.setTasks((current) =>
        current.map((task) => (task.id === "ro1" ? { ...task, state: "done" as const } : task)),
      );
    });

    expect(result.current.tasks.find((task) => task.id === "ro1")?.state).toBe("todo");
    expect(storage.read().docs[docKey("task", "ro1")]?.raw.state).toBe("todo");
    expect(storage.read().outbox).toHaveLength(0);
  });

  it("persiste l'assigné d'une tâche et laisse le champ absent sur les autres", () => {
    const storage = createMemoryStorage();
    const first = mount(storage);

    act(() => {
      first.result.current.setTasks((current) =>
        current.map((task) => (task.id === "t10" ? { ...task, assignee: "Stéphane" } : task)),
      );
    });

    const stored = storage.read().docs[docKey("task", "t10")]?.raw;
    expect(stored?.assignee).toBe("Stéphane");
    expect(storage.read().docs[docKey("task", "t7")]?.raw).not.toHaveProperty("assignee");
    expect(first.result.current.tasks.find((task) => task.id === "t10")?.assignee).toBe("Stéphane");
    expect(first.result.current.tasks.find((task) => task.id === "t7")?.assignee).toBeUndefined();
    first.unmount();

    const second = mount(storage);
    expect(second.result.current.tasks.find((task) => task.id === "t10")?.assignee).toBe("Stéphane");
    expect(second.result.current.tasks.find((task) => task.id === "t7")?.assignee).toBeUndefined();
  });

  it("retire l'assigné quand le patch le remet à vide", () => {
    const storage = createMemoryStorage();
    const first = mount(storage);

    act(() => {
      first.result.current.setTasks((current) =>
        current.map((task) => (task.id === "t10" ? { ...task, assignee: "Stéphane" } : task)),
      );
    });
    act(() => {
      first.result.current.setTasks((current) =>
        current.map((task) => (task.id === "t10" ? { ...task, assignee: undefined } : task)),
      );
    });

    expect(storage.read().docs[docKey("task", "t10")]?.raw.assignee).toBeNull();
    expect(first.result.current.tasks.find((task) => task.id === "t10")?.assignee).toBeUndefined();
    first.unmount();

    const second = mount(storage);
    expect(second.result.current.tasks.find((task) => task.id === "t10")?.assignee).toBeUndefined();
  });

  it("recrée une tâche de rendez-vous sans récupérer les champs supprimés", () => {
    const { result } = mount(createMemoryStorage());
    const task: Task = { id: "event-task:test", title: "Suivi", state: "todo", meta: "agenda", due: "", dueTone: "none" };
    act(() => {
      result.current.setTasks((current) => [...current, { ...task, assignee: "Camille", mailId: "ancien", progress: 90 }]);
      result.current.setTasks((current) => current.filter((entry) => entry.id !== task.id));
      result.current.setTasks((current) => [...current, task]);
    });
    expect(result.current.tasks.find((entry) => entry.id === task.id)).toEqual(task);
  });

  it("pose un tombstone quand setTasks supprime une tâche", () => {
    const storage = createMemoryStorage();
    const first = mount(storage);

    act(() => {
      first.result.current.setTasks((current) => current.filter((task) => task.id !== "t7"));
    });

    expect(first.result.current.tasks.some((task) => task.id === "t7")).toBe(false);
    expect(storage.read().docs[docKey("task", "t7")]?.deletedAt).toBeTypeOf("string");
    first.unmount();

    const second = mount(storage);
    expect(second.result.current.tasks.some((task) => task.id === "t7")).toBe(false);
  });
});

describe("suggestions · fenêtre temporelle", () => {
  const H = 3_600_000;
  const now = Date.now();
  const suggestion = (id: string, timestamp?: number): MailSuggestion => ({
    id,
    mailId: `mail-${id}`,
    account: "perso",
    from: "Camille",
    subject: "Maquettes",
    proposal: `Action ${id}`,
    due: "",
    dueTone: "none",
    tone: 0,
    description: "",
    ...(timestamp === undefined ? {} : { timestamp }),
  });

  it("garde les suggestions sans horodatage et écarte celles hors fenêtre", () => {
    const list = [suggestion("demo"), suggestion("recente", now - 2 * H), suggestion("vieille", now - 60 * H)];

    expect(suggestionsInWindow(list, 48, now).map((entry) => entry.id)).toEqual(["demo", "recente"]);
    expect(suggestionsInWindow(list, 1, now).map((entry) => entry.id)).toEqual(["demo"]);
    expect(suggestionsInWindow(list, 999, now).map((entry) => entry.id)).toEqual(["demo", "recente", "vieille"]);
  });

  it("retourne true à la première proposition, false sur le doublon", () => {
    const { result } = mount(createMemoryStorage());
    const proposed = suggestion("doublon");

    let first = false;
    let second = true;
    act(() => {
      first = result.current.proposeSuggestion(proposed);
    });
    act(() => {
      second = result.current.proposeSuggestion(proposed);
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(result.current.suggestions.filter((entry) => entry.proposal === proposed.proposal)).toHaveLength(1);
  });

  it("restampe une suggestion en attente déjà connue sans écraser ses champs", () => {
    const { result } = mount(createMemoryStorage());
    const stale: MailSuggestion = { ...suggestion("restamp"), timestamp: now - 100 * H };
    const before = Date.now();

    act(() => {
      result.current.proposeSuggestion(stale);
    });
    let restamped = false;
    act(() => {
      restamped = result.current.proposeSuggestion(stale, true);
    });

    const stored = result.current.suggestions.filter((entry) => entry.proposal === stale.proposal);
    expect(restamped).toBe(true);
    expect(stored).toHaveLength(1);
    expect(stored[0].timestamp).toBeGreaterThanOrEqual(before);
    expect(stored[0]).toMatchObject({
      mailId: stale.mailId,
      account: stale.account,
      from: stale.from,
      subject: stale.subject,
      description: stale.description,
    });
  });

  it("ne restampe pas une suggestion écartée", () => {
    const { result } = mount(createMemoryStorage());
    const dropped: MailSuggestion = { ...suggestion("ecartee"), timestamp: now - 100 * H };

    act(() => {
      result.current.proposeSuggestion(dropped);
    });
    act(() => {
      result.current.dismissSuggestion(dropped);
    });
    let restamped = true;
    act(() => {
      restamped = result.current.proposeSuggestion(dropped, true);
    });

    expect(restamped).toBe(false);
    expect(result.current.suggestions.some((entry) => entry.proposal === dropped.proposal)).toBe(false);
  });

  it("projette les fixtures démo comme non-IA, avec leur compte", () => {
    const { result } = mount(createMemoryStorage());

    const ovh = result.current.suggestions.find((entry) => entry.proposal === "Envoyer la facture au comptable");
    expect(ovh?.account).toBe("pro");
    expect(ovh?.ai).toBeUndefined();
    expect(ovh?.kind).toBe("task");
  });

  it("persiste un rendez-vous avec son type et ses champs d'agenda", () => {
    const storage = createMemoryStorage();
    const first = mount(storage);
    const rendezVous: MailSuggestion = {
      ...suggestion("rdv"),
      kind: "event",
      date: "2026-01-13",
      start: "10:00",
      end: "10:30",
      location: "Visio",
    };

    act(() => {
      first.result.current.proposeSuggestion(rendezVous);
    });

    const expected = { kind: "event", date: "2026-01-13", start: "10:00", end: "10:30", location: "Visio" };
    const byProposal = (list: MailSuggestion[]) => list.find((entry) => entry.proposal === rendezVous.proposal);
    expect(byProposal(first.result.current.suggestions)).toMatchObject(expected);
    first.unmount();

    const second = mount(storage);
    expect(byProposal(second.result.current.suggestions)).toMatchObject(expected);
  });

  it("persiste le flag IA et l'identifiant de compte réel", () => {
    const storage = createMemoryStorage();
    const first = mount(storage);
    const proposed: MailSuggestion = { ...suggestion("ia-boite"), account: "alpha-42", ai: true };

    act(() => {
      first.result.current.proposeSuggestion(proposed);
    });

    const stored = first.result.current.suggestions.find((entry) => entry.proposal === proposed.proposal);
    expect(stored?.ai).toBe(true);
    expect(stored?.account).toBe("alpha-42");
    const raw = Object.values(storage.read().docs).find((doc) => doc.raw.proposal === proposed.proposal);
    expect(raw?.raw.ai).toBe(true);
    expect(raw?.raw.account).toBe("alpha-42");
    first.unmount();

    const second = mount(storage);
    const projected = second.result.current.suggestions.find((entry) => entry.proposal === proposed.proposal);
    expect(projected?.ai).toBe(true);
    expect(projected?.account).toBe("alpha-42");
  });

  it("reporte l'assigné d'une suggestion sur la tâche qu'elle crée", () => {
    const storage = createMemoryStorage();
    const first = mount(storage);
    const proposed: MailSuggestion = { ...suggestion("ia-assigne"), ai: true, assignee: "Stéphane" };

    act(() => {
      first.result.current.proposeSuggestion(proposed);
    });

    expect(first.result.current.suggestions.find((entry) => entry.proposal === proposed.proposal)?.assignee).toBe(
      "Stéphane",
    );
    first.unmount();

    const second = mount(storage);
    const reloaded = second.result.current.suggestions.find((entry) => entry.proposal === proposed.proposal)!;
    expect(reloaded.assignee).toBe("Stéphane");

    act(() => {
      second.result.current.addSuggestion(reloaded);
    });

    expect(second.result.current.tasks.find((task) => task.title === proposed.proposal)?.assignee).toBe("Stéphane");
  });

  it("persiste l'horodatage du mail source avec la suggestion", () => {
    const storage = createMemoryStorage();
    const first = mount(storage);
    const proposed = suggestion("ia-tache", now - H);

    act(() => {
      first.result.current.proposeSuggestion(proposed);
    });

    const stored = first.result.current.suggestions.find((entry) => entry.proposal === proposed.proposal);
    expect(stored?.timestamp).toBe(now - H);
    const raw = Object.values(storage.read().docs).find((doc) => doc.raw.proposal === proposed.proposal);
    expect(raw?.raw.timestamp).toBe(now - H);
    first.unmount();

    const second = mount(storage);
    expect(second.result.current.suggestions.find((entry) => entry.proposal === proposed.proposal)?.timestamp).toBe(
      now - H,
    );
  });
});

describe("PlanningProvider · interrupteurs de synchronisation", () => {
  function configuredStorage(): SyncStorage {
    const device = createDevice("Portable", "web");
    return createMemoryStorage({
      ...emptyState(device),
      account: {
        serverUrl: "http://127.0.0.1:8787",
        userId: "user-1",
        email: "roman@lavande.mail",
        accountSalt: "salt-1",
        token: "token-1",
      },
      envelopes: { devices: { [device.id]: wrapForDevice(randomDek(), device.pubKey) } },
    });
  }

  function mountWithPrefs(storage: SyncStorage, prefs: Record<string, unknown>) {
    window.localStorage.setItem("lavande.prefs", JSON.stringify(prefs));
    return renderHook(() => ({ planning: usePlanning(), prefs: usePrefs() }), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <PrefsProvider>
          <PlanningProvider storage={storage}>{children}</PlanningProvider>
        </PrefsProvider>
      ),
    });
  }

  it("met le moteur en pause quand Kanban et calendrier sont coupés : les opérations restent en file", async () => {
    const storage = configuredStorage();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { result } = mountWithPrefs(storage, { sync: { kanban: false, calendar: false } });

    expect(result.current.planning.engine.isPaused()).toBe(true);
    expect(storage.read().outbox.length).toBeGreaterThan(0);
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it("met le moteur en pause quand le maître est coupé, même Kanban actif", async () => {
    const storage = configuredStorage();
    vi.stubGlobal("fetch", vi.fn());
    const { result } = mountWithPrefs(storage, { sync: { enabled: false, kanban: true } });

    expect(result.current.planning.engine.isPaused()).toBe(true);
    vi.unstubAllGlobals();
  });

  it("attend les secrets du coffre avant de démarrer la synchro", async () => {
    const inner = configuredStorage();
    const listeners = new Set<() => void>();
    let vaulted = false;
    const storage: SyncStorage = {
      read: () => inner.read(),
      write: (state) => inner.write(state),
      subscribe(listener) {
        const stop = inner.subscribe(listener);
        listeners.add(listener);
        return () => {
          stop();
          listeners.delete(listener);
        };
      },
      vaulted: () => vaulted,
    };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ops: [], nextSeq: 0, hasMore: false }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    mountWithPrefs(storage, { sync: { kanban: true, calendar: false } });

    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();

    vaulted = true;
    act(() => {
      for (const listener of [...listeners]) listener();
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    vi.unstubAllGlobals();
  });

  it("relance la synchronisation quand le Kanban est réactivé", () => {
    const storage = configuredStorage();
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ops: [], nextSeq: 0, hasMore: false }) }));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = mountWithPrefs(storage, { sync: { kanban: false, calendar: false } });

    expect(result.current.planning.engine.isPaused()).toBe(true);

    act(() => result.current.prefs.setSync({ kanban: true }));

    expect(result.current.planning.engine.isPaused()).toBe(false);
    expect(fetchMock).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("garde le moteur actif quand seul le calendrier est synchronisé (Kanban coupé)", () => {
    const storage = configuredStorage();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ops: [], nextSeq: 0, hasMore: false }) })),
    );
    const { result } = mountWithPrefs(storage, { sync: { kanban: false, calendar: true } });

    expect(result.current.planning.engine.isPaused()).toBe(false);
    vi.unstubAllGlobals();
  });

  it("sème et projette les événements du calendrier", async () => {
    const storage = configuredStorage();
    vi.stubGlobal("fetch", vi.fn());
    const { result } = mountWithPrefs(storage, { sync: { kanban: true, calendar: true } });

    await waitFor(() => expect(result.current.planning.events.length).toBeGreaterThan(0));
    vi.unstubAllGlobals();
  });

  it("émet un événement ajouté via setEvents", async () => {
    const storage = configuredStorage();
    vi.stubGlobal("fetch", vi.fn());
    const { result } = mountWithPrefs(storage, { sync: { kanban: true, calendar: true } });

    await waitFor(() => expect(result.current.planning.events.length).toBeGreaterThan(0));
    act(() => {
      result.current.planning.setEvents((current) => [
        ...current,
        { id: "ev-new", date: "2026-03-03", start: "10:00", end: "11:00", title: "Test", tone: 0 },
      ]);
    });
    expect(result.current.planning.events.some((event) => event.id === "ev-new")).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe("PlanningProvider · mode remote (poste appairé)", () => {
  it("rend la planification du serveur au lieu du CRDT", () => {
    conn.remote = true;
    try {
      render(
        <PrefsProvider>
          <PlanningProvider storage={createMemoryStorage()}>
            <span data-testid="contenu">ok</span>
          </PlanningProvider>
        </PrefsProvider>,
      );
      expect(screen.getByTestId("planning-serveur")).toBeTruthy();
      expect(screen.getByTestId("contenu")).toBeTruthy();
    } finally {
      conn.remote = false;
    }
  });
});
