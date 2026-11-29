/**
 * Planification du Webmail : les tâches, les suggestions et les rendez-vous sont
 * tenus par `lavande-server` (`/api/planning/*`), relus par SSE
 * (`planning-updated`) — le moteur CRDT chiffré n'est pas instancié ici.
 *
 * L'interface rendue est exactement `PlanningValue`, la même que celle du mode
 * classique : les écrans (kanban, agenda, analyse, mobile) ne savent pas d'où
 * viennent les données. Le serveur garde le JSON du front tel quel, donc une
 * tâche modifiée repart entière en `PUT` ; la comparaison champ à champ évite
 * seulement d'écrire celles qui n'ont pas bougé.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { mailApi, errorText, type ServerSuggestion } from "@/lib/api";
import type { CalendarEvent } from "@/lib/calendar";
import { useCalendarReminders } from "@/lib/calendar-reminders";
import { demoReadOnly } from "@/lib/mail-backend";
import { PlanningContext, sortEvents, type PlanningValue } from "@/lib/planning-store";
import type { SyncEngine, SyncStatus } from "@/lib/sync/engine";
import { LOCAL_SCHEMA_VERSION, promotedTaskId } from "@/lib/sync/merge";
import type { SyncState } from "@/lib/sync/storage";
import { sortTasks, taskFromSuggestion, type MailSuggestion, type Task } from "@/lib/tasks";

/** Aucune tâche n'est verrouillée côté serveur : tout ce qu'on y lit s'écrit. */
const NO_READ_ONLY_IDS: Set<string> = new Set();

const NO_E2E =
  "la synchronisation chiffrée n'existe pas en webmail : le serveur tient déjà la planification";

/**
 * État de synchronisation d'un Webmail : un appareil sans compte ni clés, aucun
 * document, donc rien qui parte dans un journal chiffré.
 */
const SERVER_SYNC_STATE: SyncState = {
  proto: 1,
  device: {
    id: "webmail",
    name: "Webmail",
    platform: "web",
    pubKey: "",
    privKey: "",
    schemaVersion: LOCAL_SCHEMA_VERSION,
    opCounter: 0,
  },
  envelopes: { devices: {} },
  cursor: 0,
  docs: {},
  refs: {},
  outbox: [],
  autoSync: false,
  status: {},
};

/**
 * Le moteur E2E n'est pas monté en Webmail : les écrans qui lisent son état
 * (décisions locales, réglages) voient un appareil vierge et sans compte, et une
 * action de synchronisation chiffrée échoue franchement au lieu de faire
 * semblant d'aboutir.
 */
function createServerEngine(status: () => SyncStatus): SyncEngine {
  const refuse = (): never => {
    throw new Error(NO_E2E);
  };
  return {
    getState: () => SERVER_SYNC_STATE,
    getStatus: status,
    subscribe: () => () => {},
    start: () => () => {},
    syncNow: () => Promise.resolve(),
    emitLocal: () => {},
    readOnly: () => false,
    canEmit: () => false,
    setAutoSync: () => {},
    setPaused: () => {},
    isPaused: () => true,
    setEnabledKinds: () => {},
    createAccount: refuse,
    loginAccount: refuse,
    logoutAccount: refuse,
    pairStart: refuse,
    pairClaim: refuse,
    pairComplete: refuse,
    pairPoll: refuse,
    listDevices: refuse,
    revokeDevice: refuse,
  };
}

/**
 * Deux versions d'une même tâche (ou d'un rendez-vous) : la comparaison est
 * faite champ à champ sur l'union des clés, parce que comparer le JSON brut
 * dépendrait de l'ordre des clés, que les copies par étalement ne préservent pas
 * toujours — deux objets identiques déclencheraient alors un `PUT` inutile.
 */
function changed(before: Task | CalendarEvent, after: Task | CalendarEvent): boolean {
  const left = before as Record<string, unknown>;
  const right = after as Record<string, unknown>;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) return true;
  }
  return false;
}

type ServerStatus = { connected: boolean; lastSyncAt?: string; error?: string };

export function ServerPlanningProvider({ children }: { children: ReactNode }) {
  const [tasks, setTasksState] = useState<Task[]>([]);
  const [events, setEventsState] = useState<CalendarEvent[]>([]);
  const [rows, setRows] = useState<ServerSuggestion[]>([]);
  const [status, setStatus] = useState<ServerStatus>({ connected: false });

  /** Dernières listes appliquées : `setTasks` et `setEvents` en diffent. */
  const tasksRef = useRef<Task[]>(tasks);
  const eventsRef = useRef<CalendarEvent[]>(events);
  const rowsRef = useRef<ServerSuggestion[]>(rows);
  /** Écritures en vol : une relecture appliquée maintenant rendrait l'état d'avant. */
  const writes = useRef(0);

  /** Relit les trois listes. Le serveur fait foi : c'est lui qui tient l'état. */
  const reload = useCallback(async () => {
    // Une écriture en vol rendrait l'état d'avant l'écriture : sa propre
    // relecture, à la fin, fera le travail.
    if (writes.current > 0) return;
    try {
      const [loadedTasks, loadedSuggestions, loadedEvents] = await Promise.all([
        mailApi.planningTasks(),
        mailApi.planningSuggestions(),
        mailApi.planningEvents(),
      ]);
      if (writes.current > 0) return;
      const nextTasks = sortTasks(loadedTasks.tasks);
      const nextEvents = sortEvents(loadedEvents.events);
      tasksRef.current = nextTasks;
      eventsRef.current = nextEvents;
      rowsRef.current = loadedSuggestions.suggestions;
      setTasksState(nextTasks);
      setEventsState(nextEvents);
      setRows(loadedSuggestions.suggestions);
      // Une lecture réussie efface l'erreur de la précédente.
      setStatus((current) => ({
        connected: current.connected,
        lastSyncAt: new Date().toISOString(),
      }));
    } catch (error) {
      setStatus((current) => ({ ...current, error: errorText(error) }));
    }
  }, []);

  /**
   * Écriture côté serveur : l'état local est déjà à jour (l'interface ne doit pas
   * attendre le réseau), et la relecture qui suit remet l'état d'aplomb — y
   * compris les modifications faites depuis un autre appareil.
   */
  const write = useCallback(
    (action: () => Promise<unknown>) => {
      writes.current += 1;
      void action()
        .catch((error: unknown) => {
          console.warn(`planification non enregistrée : ${errorText(error)}`);
          setStatus((current) => ({ ...current, error: errorText(error) }));
        })
        .finally(() => {
          writes.current -= 1;
          void reload();
        });
    },
    [reload],
  );

  // Montage : les trois listes, puis le flux du serveur. Toute mutation de
  // planification (la nôtre ou celle d'un autre appareil) publie
  // `planning-updated` ; la relecture ne réémet rien, donc pas de boucle.
  useEffect(() => {
    void reload();
    if (typeof EventSource === "undefined") return;
    let source: EventSource | null = null;
    let closed = false;
    void mailApi.eventsUrl().then((url) => {
      if (closed) return;
      source = new EventSource(url);
      source.addEventListener("open", () =>
        setStatus((current) => ({ ...current, connected: true, error: undefined })),
      );
      source.addEventListener("error", () =>
        setStatus((current) => ({ ...current, connected: false })),
      );
      source.addEventListener("planning-updated", () => void reload());
    });
    return () => {
      closed = true;
      source?.close();
    };
  }, [reload]);

  const suggestions = useMemo(() => rows.filter((row) => row.status === "pending"), [rows]);

  useCalendarReminders(events);

  const setTasks = useCallback<Dispatch<SetStateAction<Task[]>>>(
    (action) => {
      if (demoReadOnly) return;
      const previous = tasksRef.current;
      const next = sortTasks(typeof action === "function" ? action(previous) : action);
      tasksRef.current = next;
      setTasksState(next);

      const previousById = new Map(previous.map((task) => [task.id, task]));
      const nextIds = new Set(next.map((task) => task.id));
      for (const task of next) {
        const before = previousById.get(task.id);
        if (before !== undefined && !changed(before, task)) continue;
        write(() => mailApi.planningPutTask(task));
      }
      for (const task of previous) {
        if (nextIds.has(task.id)) continue;
        write(() => mailApi.planningDeleteTask(task.id));
      }
    },
    [write],
  );

  const setEvents = useCallback<Dispatch<SetStateAction<CalendarEvent[]>>>(
    (action) => {
      if (demoReadOnly) return;
      const previous = eventsRef.current;
      const next = sortEvents(typeof action === "function" ? action(previous) : action);
      eventsRef.current = next;
      setEventsState(next);

      const previousById = new Map(previous.map((event) => [event.id, event]));
      const nextIds = new Set(next.map((event) => event.id));
      for (const event of next) {
        const before = previousById.get(event.id);
        if (before !== undefined && !changed(before, event)) continue;
        write(() => mailApi.planningPutEvent(event));
      }
      for (const event of previous) {
        if (nextIds.has(event.id)) continue;
        write(() => mailApi.planningDeleteEvent(event.id));
      }
    },
    [write],
  );

  /** « Ajouter à la planif » : le serveur crée la tâche et accepte la suggestion
   * d'une seule écriture. Une suggestion jamais passée par le serveur (analyse
   * faite dans le navigateur) est d'abord proposée : son identifiant `sg:` est le
   * sien, et la tâche promue s'en déduit. */
  const addSuggestion = useCallback(
    (suggestion: MailSuggestion) => {
      if (demoReadOnly) return;
      const accept = (id: string) =>
        mailApi.planningAcceptSuggestion(id, taskFromSuggestion(suggestion, promotedTaskId(id)));
      // Un identifiant `sg:…` (celui de `src/lib/sync/merge.ts`) vient du serveur :
      // la suggestion y existe déjà. Sinon le serveur calcule le sien.
      const known = suggestion.id.startsWith("sg:") ? suggestion.id : null;
      write(() =>
        known === null
          ? mailApi.planningProposeSuggestion(suggestion).then(({ id }) => accept(id))
          : accept(known),
      );
    },
    [write],
  );

  const proposeSuggestion = useCallback(
    (suggestion: MailSuggestion, restamp = false) => {
      const stored = rowsRef.current.find((row) => row.id === suggestion.id);
      // Même contrat que le CRDT classique : une suggestion déjà en attente ne
      // repart pas, sauf pour être reposée (`restamp`) ; une suggestion
      // acceptée ou masquée ne redevient pas une décision à prendre.
      if (stored !== undefined && !(restamp && stored.status === "pending")) return false;
      if (demoReadOnly) return true;
      write(() => mailApi.planningProposeSuggestion(suggestion, restamp));
      return true;
    },
    [write],
  );

  const dismissSuggestion = useCallback(
    (suggestion: MailSuggestion) => {
      if (demoReadOnly) return;
      write(() => mailApi.planningDismissSuggestion(suggestion.id));
    },
    [write],
  );

  const unpromote = useCallback(
    (suggestion: MailSuggestion) => {
      if (demoReadOnly) return;
      write(() => mailApi.planningUnpromoteSuggestion(suggestion.id));
    },
    [write],
  );

  const sync = useMemo<SyncStatus>(
    () => ({
      phase: status.connected ? "synced" : "offline",
      pending: 0,
      ...(status.lastSyncAt === undefined ? {} : { lastSyncAt: status.lastSyncAt }),
      ...(status.error === undefined ? {} : { error: status.error }),
    }),
    [status],
  );
  const syncRef = useRef(sync);
  syncRef.current = sync;
  const engine = useMemo(() => createServerEngine(() => syncRef.current), []);

  const value = useMemo<PlanningValue>(
    () => ({
      tasks,
      suggestions,
      events,
      setTasks,
      setEvents,
      addSuggestion,
      proposeSuggestion,
      dismissSuggestion,
      readOnlyIds: NO_READ_ONLY_IDS,
      sync,
      syncNow: reload,
      unpromote,
      engine,
    }),
    [
      addSuggestion,
      dismissSuggestion,
      engine,
      events,
      reload,
      proposeSuggestion,
      setEvents,
      setTasks,
      suggestions,
      sync,
      tasks,
      unpromote,
    ],
  );

  return <PlanningContext.Provider value={value}>{children}</PlanningContext.Provider>;
}
