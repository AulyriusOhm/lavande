import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useEventFollowUp } from "@/components/event-tasks";
import { NewEventSheet } from "@/screens/new-event-sheet";
import type { ReactNode } from "react";
import type { CalendarEvent } from "@/lib/calendar";
import type { MailSuggestion, Task } from "@/lib/tasks";
import type { ServerSuggestion } from "@/lib/api";
import { createMemoryStorage } from "@/lib/sync/storage";

/** Mode servi par l'hôte et routes de planification : chaque test choisit son camp. */
const server = vi.hoisted(() => ({
  webmail: false,
  demo: false,
  tasks: vi.fn(async (): Promise<{ tasks: Task[] }> => ({ tasks: [] })),
  putTask: vi.fn(async (task: unknown) => ({ task })),
  deleteTask: vi.fn(async () => undefined),
  suggestions: vi.fn(async (): Promise<{ suggestions: ServerSuggestion[] }> => ({ suggestions: [] })),
  propose: vi.fn(async () => ({ created: true, id: "sg:abc" })),
  accept: vi.fn(async (_id: string, task: unknown) => ({ task })),
  dismiss: vi.fn(async () => undefined),
  unpromote: vi.fn(async () => undefined),
  events: vi.fn(async (): Promise<{ events: CalendarEvent[] }> => ({ events: [] })),
  putEvent: vi.fn(async (event: unknown) => ({ event })),
  deleteEvent: vi.fn(async () => undefined),
  prefsGet: vi.fn(async () => ({ prefs: {} })),
  prefsPut: vi.fn(async (prefs: Record<string, unknown>) => ({ prefs })),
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
      eventsUrl: async () => "/api/events",
      serverPrefsGet: server.prefsGet,
      serverPrefsPut: server.prefsPut,
      planningTasks: server.tasks,
      planningPutTask: server.putTask,
      planningDeleteTask: server.deleteTask,
      planningSuggestions: server.suggestions,
      planningProposeSuggestion: server.propose,
      planningAcceptSuggestion: server.accept,
      planningDismissSuggestion: server.dismiss,
      planningUnpromoteSuggestion: server.unpromote,
      planningEvents: server.events,
      planningPutEvent: server.putEvent,
      planningDeleteEvent: server.deleteEvent,
    },
  };
});

vi.mock("@/lib/demo-mode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/demo-mode")>();
  return {
    ...actual,
    get demoReadOnly() {
      return server.demo;
    },
  };
});

import { PlanningProvider, usePlanning } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";

/**
 * Flux SSE factice : le Webmail en ouvre deux (réglages et planification),
 * `emit` les touche tous les deux — les tests n'ont pas à savoir lequel est
 * lequel.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  closed = false;
  private listeners: Record<string, (() => void)[]> = {};

  constructor() {
    FakeEventSource.instances = [...FakeEventSource.instances, this];
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners[type] = [...(this.listeners[type] ?? []), listener];
  }

  close() {
    this.closed = true;
  }

  static emit(type: string) {
    for (const source of FakeEventSource.instances) {
      for (const listener of source.listeners[type] ?? []) listener();
    }
  }
}

const TASK_A: Task = {
  id: "ts:a",
  title: "Valider la v3",
  meta: "mail · Perso · Camille",
  state: "todo",
  due: "vendredi",
  dueTone: "soon",
};
const TASK_B: Task = {
  id: "ts:b",
  title: "Relancer le client",
  meta: "manuel",
  state: "doing",
  due: "lundi",
  dueTone: "soft",
};
const EVENT: CalendarEvent = {
  id: "evt-1",
  date: "2027-03-04",
  start: "10:00",
  end: "10:30",
  title: "Atelier couleur",
};
const SUGGESTION: ServerSuggestion = {
  id: "sg:abc",
  mailId: "1",
  account: "perso",
  from: "Camille",
  subject: "v3",
  proposal: "Répondre à Camille",
  due: "vendredi",
  dueTone: "soon",
  tone: 0,
  description: "",
  kind: "task",
  status: "pending",
};

/** Les listes que le serveur rend au prochain `GET`. */
function serve(input: { tasks?: Task[]; suggestions?: ServerSuggestion[]; events?: CalendarEvent[] }) {
  server.tasks.mockImplementation(async () => ({ tasks: input.tasks ?? [] }));
  server.suggestions.mockImplementation(async () => ({ suggestions: input.suggestions ?? [] }));
  server.events.mockImplementation(async () => ({ events: input.events ?? [] }));
}

const mount = () =>
  renderHook(() => usePlanning(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <PrefsProvider>
        <PlanningProvider>{children}</PlanningProvider>
      </PrefsProvider>
    ),
  });

/** Attend que la planification du serveur soit chargée. */
const loaded = () => waitFor(() => expect(server.tasks).toHaveBeenCalled());

beforeEach(() => {
  window.localStorage.clear();
  server.webmail = true;
  server.demo = false;
  for (const mock of Object.values(server)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  server.tasks.mockImplementation(async () => ({ tasks: [] }));
  server.suggestions.mockImplementation(async () => ({ suggestions: [] }));
  server.events.mockImplementation(async () => ({ events: [] }));
  server.putTask.mockImplementation(async (task: unknown) => ({ task }));
  server.accept.mockImplementation(async (_id: string, task: unknown) => ({ task }));
  server.putEvent.mockImplementation(async (event: unknown) => ({ event }));
  server.propose.mockImplementation(async () => ({ created: true, id: "sg:abc" }));
  server.prefsGet.mockImplementation(async () => ({ prefs: {} }));
  server.prefsPut.mockImplementation(async (prefs: Record<string, unknown>) => ({ prefs }));
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function mountMobileMailEvent() {
  const close = vi.fn();
  const create = vi.fn();
  const notify = vi.fn();
  function Form() {
    const followUp = useEventFollowUp(notify);
    return (
      <NewEventSheet
        draft={{ title: "Revue mobile", mailId: "mail-mobile", date: "2099-01-09" }}
        onCreate={create}
        onCreateWithFollowUp={followUp.save}
        onClose={() => { followUp.cancel(); close(); }}
      />
    );
  }
  render(<PrefsProvider><PlanningProvider><Form /></PlanningProvider></PrefsProvider>);
  return { close, create, notify };
}

describe("planification · webmail", () => {
  it("attend la confirmation du rendez-vous mobile et ne crée pas de suivi sur échec", async () => {
    server.putEvent.mockRejectedValueOnce(new Error("Écriture refusée"));
    const { close, create, notify } = mountMobileMailEvent();
    await loaded();
    const option = screen.getByRole("checkbox", { name: /tâche de suivi/ });
    expect(option).toHaveProperty("checked", false);
    fireEvent.click(option);
    const submit = screen.getByRole("button", { name: "Créer le rendez-vous" });
    fireEvent.click(submit);
    expect(await screen.findByText("Écriture refusée")).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(server.putTask).not.toHaveBeenCalled();
    let confirmTask!: () => void;
    server.putTask.mockImplementationOnce((task) => new Promise((resolve) => {
      confirmTask = () => resolve({ task });
    }));
    fireEvent.click(submit);
    await waitFor(() => expect(server.putTask).toHaveBeenCalledOnce());
    expect(server.putTask).toHaveBeenCalledWith(expect.objectContaining({
      title: "Faire le suivi : Revue mobile", mailId: "mail-mobile", dueDate: "2099-01-12",
    }));
    expect(close).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledExactlyOnceWith("Rendez-vous créé · suivi demandé");
    await act(async () => confirmTask());
  });

  it("annule le suivi mobile même si la confirmation arrive après fermeture", async () => {
    let confirm!: () => void;
    server.putEvent.mockImplementationOnce((event) => new Promise((resolve) => {
      confirm = () => resolve({ event });
    }));
    const { close, notify } = mountMobileMailEvent();
    await loaded();
    fireEvent.click(screen.getByRole("checkbox", { name: /tâche de suivi/ }));
    fireEvent.click(screen.getByRole("button", { name: "Créer le rendez-vous" }));
    await waitFor(() => expect(server.putEvent).toHaveBeenCalledOnce());
    expect(server.putTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    await act(async () => confirm());
    expect(notify).not.toHaveBeenCalled();
    expect(server.putTask).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("ignore la réponse ancienne arrivée après une relecture", async () => {
    let resolve!: (value: { tasks: Task[] }) => void;
    server.tasks.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const { result } = mount();
    await loaded();
    serve({ tasks: [TASK_B] });
    await act(async () => { await result.current.syncNow(); });
    await act(async () => resolve({ tasks: [TASK_A] }));
    expect(result.current.tasks).toEqual([TASK_B]);
  });

  it("charge les tâches, les suggestions en attente et les rendez-vous du serveur", async () => {
    serve({
      tasks: [TASK_B, TASK_A],
      suggestions: [SUGGESTION, { ...SUGGESTION, id: "sg:deja", status: "dismissed" }],
      events: [EVENT],
    });
    const { result } = mount();
    await loaded();

    await waitFor(() => expect(result.current.tasks).toHaveLength(2));
    // Le serveur rend les tâches par date d'écriture ; l'affichage les trie.
    expect(result.current.tasks.map((task) => task.id)).toEqual(["ts:a", "ts:b"]);
    expect(result.current.suggestions.map((suggestion) => suggestion.id)).toEqual(["sg:abc"]);
    expect(result.current.events).toEqual([EVENT]);
    expect(result.current.readOnlyIds.size).toBe(0);
    expect(server.suggestions).toHaveBeenCalledTimes(1);
    expect(server.events).toHaveBeenCalledTimes(1);
  });

  it("n'écrit que les tâches qui ont changé, et supprime celles qui ont disparu", async () => {
    serve({ tasks: [TASK_A, TASK_B] });
    const { result } = mount();
    await waitFor(() => expect(result.current.tasks).toHaveLength(2));

    const added: Task = { ...TASK_A, id: "ts:c", title: "Préparer la démo" };
    act(() =>
      result.current.setTasks((current) => [
        ...current
          .filter((task) => task.id !== "ts:b")
          .map((task): Task => (task.id === "ts:a" ? { ...task, state: "done" } : task)),
        added,
      ]),
    );

    expect(result.current.tasks.map((task) => task.id).sort()).toEqual(["ts:a", "ts:c"]);
    await waitFor(() => expect(server.deleteTask).toHaveBeenCalledWith("ts:b"));
    expect(server.putTask).toHaveBeenCalledTimes(2);
    expect(server.putTask).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ts:a", state: "done" }),
    );
    expect(server.putTask).toHaveBeenCalledWith(expect.objectContaining({ id: "ts:c" }));
    expect(server.putTask).not.toHaveBeenCalledWith(expect.objectContaining({ id: "ts:b" }));
  });

  it("garde l'erreur d'une écriture échouée après sa relecture", async () => {
    serve({ tasks: [TASK_A] });
    const { result } = mount();
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));
    const reads = server.tasks.mock.calls.length;

    server.putTask.mockRejectedValue(new Error("disque plein"));
    act(() =>
      result.current.setTasks((current) =>
        current.map((task) => ({ ...task, title: "Nouveau titre" })),
      ),
    );

    await waitFor(() => expect(server.tasks.mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(result.current.sync.error).toBe("disque plein"));
  });

  it("n'écrit pas une tâche reposée à l'identique", async () => {
    serve({ tasks: [TASK_A] });
    const { result } = mount();
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));

    act(() => result.current.setTasks((current) => [...current]));
    act(() => result.current.setTasks((current) => current.map((task) => ({ ...task }))));

    await waitFor(() => expect(server.tasks).toHaveBeenCalled());
    expect(server.putTask).not.toHaveBeenCalled();
    expect(server.deleteTask).not.toHaveBeenCalled();
  });

  it("écrit et supprime les rendez-vous de la même façon", async () => {
    serve({ events: [EVENT] });
    const { result } = mount();
    await waitFor(() => expect(result.current.events).toHaveLength(1));

    const moved: CalendarEvent = { ...EVENT, start: "14:00", end: "14:30" };
    act(() => result.current.setEvents(() => [moved, { ...EVENT, id: "evt-2", title: "Déjeuner" }]));
    await waitFor(() => expect(server.putEvent).toHaveBeenCalledTimes(2));
    expect(server.putEvent).toHaveBeenCalledWith(moved);

    act(() => result.current.setEvents((current) => current.filter((event) => event.id !== "evt-1")));
    await waitFor(() => expect(server.deleteEvent).toHaveBeenCalledWith("evt-1"));
  });

  it("ajoute une suggestion à la planification en acceptant la tâche promue", async () => {
    serve({ suggestions: [SUGGESTION] });
    const { result } = mount();
    await waitFor(() => expect(result.current.suggestions).toHaveLength(1));

    act(() => result.current.addSuggestion(result.current.suggestions[0]));
    await waitFor(() => expect(server.accept).toHaveBeenCalledTimes(1));
    expect(server.accept).toHaveBeenCalledWith(
      "sg:abc",
      expect.objectContaining({ id: "ts:abc", title: "Répondre à Camille", state: "todo" }),
    );
    expect(server.propose).not.toHaveBeenCalled();
  });

  it("propose d'abord une suggestion que le serveur ne connaît pas encore", async () => {
    const { result } = mount();
    await loaded();

    const fresh: MailSuggestion = { ...SUGGESTION, id: "", proposal: "Envoyer le devis" };
    act(() => result.current.addSuggestion(fresh));
    await waitFor(() => expect(server.propose).toHaveBeenCalledTimes(1));
    expect(server.propose).toHaveBeenCalledWith(fresh);
    await waitFor(() =>
      expect(server.accept).toHaveBeenCalledWith(
        "sg:abc",
        expect.objectContaining({ title: "Envoyer le devis" }),
      ),
    );
  });

  it("ne propose que ce qui est nouveau et défait une promotion par les routes du serveur", async () => {
    serve({ suggestions: [SUGGESTION] });
    const { result } = mount();
    await waitFor(() => expect(result.current.suggestions).toHaveLength(1));

    // Déjà en attente côté serveur et pas reposée : rien ne repart, comme en CRDT.
    act(() => expect(result.current.proposeSuggestion(SUGGESTION)).toBe(false));
    // Reposée : la suggestion remonte en tête de liste.
    act(() => expect(result.current.proposeSuggestion(SUGGESTION, true)).toBe(true));
    await waitFor(() => expect(server.propose).toHaveBeenCalledTimes(1));
    expect(server.propose).toHaveBeenCalledWith(SUGGESTION, true);

    act(() => result.current.dismissSuggestion(SUGGESTION));
    act(() => result.current.unpromote(SUGGESTION));

    await waitFor(() => expect(server.dismiss).toHaveBeenCalledWith("sg:abc"));
    expect(server.unpromote).toHaveBeenCalledWith("sg:abc");
    expect(server.propose).toHaveBeenCalledTimes(1);
  });

  it("relit la planification sur planning-updated sans rien réécrire", async () => {
    serve({ tasks: [TASK_A] });
    const { result } = mount();
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));
    await waitFor(() => expect(FakeEventSource.instances).not.toHaveLength(0));

    serve({ tasks: [TASK_A, TASK_B] });
    act(() => FakeEventSource.emit("open"));
    act(() => FakeEventSource.emit("planning-updated"));

    await waitFor(() => expect(result.current.tasks).toHaveLength(2));
    expect(result.current.sync.phase).toBe("synced");
    expect(server.putTask).not.toHaveBeenCalled();
    expect(server.deleteTask).not.toHaveBeenCalled();
    expect(server.propose).not.toHaveBeenCalled();
  });

  it("ne signale plus la synchronisation comme connectée quand le flux se ferme", async () => {
    const { result } = mount();
    await loaded();
    act(() => expect(result.current.sync.phase).toBe("offline"));

    act(() => FakeEventSource.emit("open"));
    await waitFor(() => expect(result.current.sync.phase).toBe("synced"));

    act(() => FakeEventSource.emit("error"));
    await waitFor(() => expect(result.current.sync.phase).toBe("offline"));
    expect(result.current.sync.pending).toBe(0);
  });
});

describe("planification · démo en lecture seule", () => {
  it("n'écrit rien, ni tâche ni suggestion", async () => {
    server.demo = true;
    serve({ tasks: [TASK_A], suggestions: [SUGGESTION], events: [EVENT] });
    const { result } = mount();
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));

    act(() => result.current.setTasks((current) => current.map((task): Task => ({ ...task, state: "done" }))));
    act(() => result.current.setEvents(() => []));
    act(() => result.current.addSuggestion(result.current.suggestions[0]));
    act(() => result.current.dismissSuggestion(result.current.suggestions[0]));
    act(() => result.current.unpromote(result.current.suggestions[0]));
    act(() => result.current.proposeSuggestion({ ...SUGGESTION, id: "", proposal: "Autre" }));

    await waitFor(() => expect(server.tasks).toHaveBeenCalled());
    expect(server.putTask).not.toHaveBeenCalled();
    expect(server.deleteTask).not.toHaveBeenCalled();
    expect(server.putEvent).not.toHaveBeenCalled();
    expect(server.deleteEvent).not.toHaveBeenCalled();
    expect(server.accept).not.toHaveBeenCalled();
    expect(server.propose).not.toHaveBeenCalled();
    expect(server.dismiss).not.toHaveBeenCalled();
    expect(server.unpromote).not.toHaveBeenCalled();
  });
});

describe("planification · coquille classique", () => {
  it("ne touche jamais aux routes de planification du serveur", async () => {
    server.webmail = false;
    vi.stubEnv("VITE_MAIL_BACKEND", "demo");
    const storage = createMemoryStorage();
    const { result } = renderHook(() => usePlanning(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <PrefsProvider>
          <PlanningProvider storage={storage}>{children}</PlanningProvider>
        </PrefsProvider>
      ),
    });
    await waitFor(() => expect(result.current.tasks.length).toBeGreaterThan(0));

    act(() => result.current.addSuggestion(SUGGESTION));
    act(() => result.current.setEvents((current) => [...current, EVENT]));
    act(() => result.current.setTasks((current) => current.map((task): Task => ({ ...task, state: "done" }))));

    for (const route of [
      server.tasks,
      server.putTask,
      server.deleteTask,
      server.suggestions,
      server.propose,
      server.accept,
      server.dismiss,
      server.unpromote,
      server.events,
      server.putEvent,
      server.deleteEvent,
    ]) {
      expect(route).not.toHaveBeenCalled();
    }
    expect(result.current.tasks.every((task) => task.state === "done")).toBe(true);
    vi.unstubAllEnvs();
  });
});
