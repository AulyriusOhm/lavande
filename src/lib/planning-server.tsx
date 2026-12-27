/** Planification côté serveur (`/api/planning/*` + SSE `planning-updated`), même contrat `PlanningValue`. */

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
import { subscribeEvents } from "@/lib/sse";
import type { SyncEngine, SyncStatus } from "@/lib/sync/engine";
import { LOCAL_SCHEMA_VERSION, promotedTaskId } from "@/lib/sync/merge";
import type { SyncState } from "@/lib/sync/storage";
import { sortTasks, taskFromSuggestion, type MailSuggestion, type Task } from "@/lib/tasks";

/** Aucune tâche n'est verrouillée côté serveur : tout ce qu'on y lit s'écrit. */
const NO_READ_ONLY_IDS: Set<string> = new Set();

const NO_E2E =
  "la synchronisation chiffrée n'existe pas en mode serveur : le serveur tient déjà la planification";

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

/** Stub de synchronisation E2E inactif côté serveur/webmail. */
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

/** Comparaison champ à champ indépendante de l'ordre des clés (évite des PUT inutiles). */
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
  const generation = useRef(0);

  /** Relit les trois listes. Le serveur fait foi : c'est lui qui tient l'état. */
  const reload = useCallback(async (preserveError = false) => {
    // Une écriture en vol rendrait l'état d'avant l'écriture : sa propre
    // relecture, à la fin, fera le travail.
    if (writes.current > 0) return;
    const read = ++generation.current;
    try {
      const [loadedTasks, loadedSuggestions, loadedEvents] = await Promise.all([
        mailApi.planningTasks(),
        mailApi.planningSuggestions(),
        mailApi.planningEvents(),
      ]);
      if (read !== generation.current) return;
      const nextTasks = sortTasks(loadedTasks.tasks);
      const nextEvents = sortEvents(loadedEvents.events);
      tasksRef.current = nextTasks;
      eventsRef.current = nextEvents;
      rowsRef.current = loadedSuggestions.suggestions;
      setTasksState(nextTasks);
      setEventsState(nextEvents);
      setRows(loadedSuggestions.suggestions);
      // Une lecture réussie efface l'erreur de la précédente, sauf si elle
      // vient de l'écriture qui déclenche cette relecture.
      setStatus((current) => ({
        connected: current.connected,
        lastSyncAt: new Date().toISOString(),
        ...(preserveError && current.error !== undefined ? { error: current.error } : {}),
      }));
    } catch (error) {
      if (read !== generation.current) return;
      setStatus((current) => ({ ...current, error: errorText(error) }));
    }
  }, []);

  /** Écriture serveur optimiste suivie d'une relecture. */
  const writeChain = useRef<Promise<unknown>>(Promise.resolve());
  const write = useCallback(
    <T,>(action: () => Promise<T>) => {
      generation.current += 1;
      writes.current += 1;
      const pending = writeChain.current.then(() => action());
      writeChain.current = pending
        .catch((error: unknown) => {
          console.warn(`planification non enregistrée : ${errorText(error)}`);
          setStatus((current) => ({ ...current, error: errorText(error) }));
        })
        .finally(() => {
          writes.current -= 1;
          void reload(true);
        });
      return pending;
    },
    [reload],
  );

  // Montage : les trois listes, puis le flux du serveur. Toute mutation de
  // planification (la nôtre ou celle d'un autre appareil) publie
  // `planning-updated` ; la relecture ne réémet rien, donc pas de boucle.
  useEffect(() => {
    void reload();
    const stream = subscribeEvents({
      handlers: {
        open: () => setStatus((current) => ({ ...current, connected: true, error: undefined })),
        error: () => setStatus((current) => ({ ...current, connected: false })),
        "planning-updated": () => void reload(),
      },
    });
    return () => stream.close();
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

  const createEventConfirmed = useCallback(async (event: CalendarEvent) => {
    if (demoReadOnly || eventsRef.current.some((entry) => entry.id === event.id)) {
      throw new Error("Création du rendez-vous impossible");
    }
    const response = await write(() => mailApi.planningPutEvent(event));
    if (response?.event?.id !== event.id) throw new Error("Enregistrement du rendez-vous non confirmé");
  }, [write]);

  /** Crée la tâche et accepte la suggestion (propose d'abord si l'id `sg:` n'existe pas côté serveur). */
  const addSuggestion = useCallback(
    (suggestion: MailSuggestion, environment?: string) => {
      if (demoReadOnly) return;
      const accept = (id: string) =>
        mailApi.planningAcceptSuggestion(
          id,
          taskFromSuggestion(suggestion, promotedTaskId(id), environment),
        );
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
      createEventConfirmed,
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
      createEventConfirmed,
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
