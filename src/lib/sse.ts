/**
 * Flux d'événements du serveur, un seul point d'entrée pour les écrans.
 *
 * En local et en webmail, `EventSource` fait le travail (comportement
 * historique, jeton du démon en query ou cookie de session). En mode remote il
 * ne convient plus : il ne porte pas d'en-tête, et le serveur n'accepte le
 * jeton d'appareil `lvd_` que dans `Authorization`. On lit donc le corps en
 * streaming et on rejoue `Last-Event-ID` à chaque reconnexion, ce qui rend au
 * client les trames perdues pendant la coupure.
 */
import { apiBase, apiToken, errorText, mailApi } from "@/lib/api";
import { connectionReady, isRemote, subscribeConnection } from "@/lib/connection";
import { remoteFetch } from "@/lib/fetch";

export type EventHandlers = Record<string, (data: string) => void>;

export type Subscription = { close: () => void };

/** Délai avant reprise : doublé à chaque coupure, plafonné. */
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30_000;

/** Une trame SSE : `id` pour la reprise, `event` pour le routage, `data` utile. */
type Frame = { id: string | null; event: string; data: string };

/** Découpe un bloc de trames (`id:`/`event:`/`data:`, lignes `:` = commentaires). */
function parseBlock(block: string): Frame | null {
  let id: string | null = null;
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line === "" || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const raw = colon === -1 ? "" : line.slice(colon + 1);
    const value = raw.startsWith(" ") ? raw.slice(1) : raw;
    if (field === "id") id = value;
    else if (field === "event") event = value === "" ? "message" : value;
    else if (field === "data") data.push(value);
  }
  // Sans `data` il n'y a rien à livrer : `id` seul ne sert qu'à la reprise.
  if (data.length === 0) return null;
  return { id, event, data: data.join("\n") };
}

/** Lit le corps au fil de l'eau ; l'abandon du flux fait échouer `reader.read()`. */
async function readBody(
  body: ReadableStream<Uint8Array>,
  onFrame: (frame: Frame) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
    let split = buffer.indexOf("\n\n");
    while (split !== -1) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const frame = parseBlock(block);
      if (frame !== null) onFrame(frame);
      split = buffer.indexOf("\n\n");
    }
  }
}

/**
 * Remote : lecture en streaming par le plugin HTTP (le serveur est d'une autre
 * origine que le webview, le fetch du webview échouerait sur le CORS), jeton et
 * curseur en en-têtes.
 */
function streamRemote(handlers: EventHandlers, initialId?: string): Subscription {
  const controller = new AbortController();
  let closed = false;
  let lastId = initialId ?? null;
  let retry = RETRY_MIN_MS;
  let timer = 0;

  const dispatch = (frame: Frame) => {
    if (frame.id !== null) lastId = frame.id;
    handlers[frame.event]?.(frame.data);
  };

  const connect = async (): Promise<void> => {
    if (closed) return;
    try {
      const [base, token] = await Promise.all([apiBase(), apiToken()]);
      const headers: Record<string, string> = { accept: "text/event-stream" };
      if (token) headers.authorization = `Bearer ${token}`;
      if (lastId !== null) headers["last-event-id"] = lastId;
      const response = await remoteFetch(`${base}/events`, {
        headers,
        signal: controller.signal,
      });
      if (!response.ok || response.body === null) {
        throw new Error(`flux d'événements refusé (${response.status})`);
      }
      // Le flux est ouvert : la prochaine coupure repart du délai court.
      retry = RETRY_MIN_MS;
      handlers.open?.("");
      await readBody(response.body, dispatch);
    } catch (error) {
      // Jeton révoqué, réseau coupé : on retente, le serveur reste seul juge.
      if (closed || controller.signal.aborted) return;
      console.warn(`flux d'événements interrompu : ${errorText(error)}`);
    }
    if (closed) return;
    // Coupure : l'écran passe en déconnecté, la reprise suit avec le curseur.
    handlers.error?.("");
    const delay = retry;
    retry = Math.min(RETRY_MAX_MS, retry * 2);
    timer = window.setTimeout(() => void connect(), delay);
  };

  void connect();

  return {
    close: () => {
      closed = true;
      window.clearTimeout(timer);
      controller.abort();
    },
  };
}

/** Local et webmail : `EventSource` s'occupe de la reprise lui-même. */
function streamSource(handlers: EventHandlers) {
  let source: EventSource | null = null;
  let closed = false;
  const listen = (name: string) => {
    source?.addEventListener(name, (event?: MessageEvent<string>) => handlers[name](event?.data ?? ""));
  };
  if (typeof EventSource !== "undefined") {
    void mailApi.eventsUrl().then((url) => {
      if (closed) return;
      source = new EventSource(url);
      Object.keys(handlers).forEach(listen);
    });
  }
  return {
    listen,
    close: () => {
      closed = true;
      source?.close();
      source = null;
    },
  };
}

function createSharedStream() {
  const listeners = new Set<EventHandlers>();
  const handlers: EventHandlers = Object.create(null);
  let opened = false;
  const source = isRemote() ? null : streamSource(handlers);
  const transport = source ?? streamRemote(handlers);
  const listen = (name: string) => {
    if (handlers[name]) return;
    handlers[name] = (data) => {
      if (name === "open") opened = true;
      if (name === "error") opened = false;
      for (const subscriber of listeners) {
        try {
          subscriber[name]?.(data);
        } catch (error) {
          console.error(`événement ${name} :`, error);
        }
      }
    };
    source?.listen(name);
  };
  listen("open");
  listen("error");
  return {
    close: transport.close,
    add(subscriber: EventHandlers): Subscription {
      Object.keys(subscriber).forEach(listen);
      listeners.add(subscriber);
      if (opened) subscriber.open?.("");
      return {
        close: () => {
          listeners.delete(subscriber);
          if (listeners.size > 0) return;
          transport.close();
          if (shared === this) shared = null;
        },
      };
    },
  };
}

let shared: ReturnType<typeof createSharedStream> | null = null;
subscribeConnection((reason) => {
  if (reason !== "change") return;
  shared?.close();
  shared = null;
});

/**
 * Abonne `handlers` aux événements du serveur. Les noms `open` et `error`
 * signalent l'état du lien comme le fait `EventSource` ; `data` est alors vide.
 * Le mode n'est connu qu'une fois `connectionReady` résolue : l'abonnement est
 * donc différé d'un microtour, jamais perdu.
 */
export function subscribeEvents({
  handlers,
  lastEventId,
}: {
  handlers: EventHandlers;
  lastEventId?: string;
}): Subscription {
  let stream: Subscription | null = null;
  let closed = false;
  void connectionReady.then(() => {
    if (closed) return;
    if (lastEventId !== undefined && isRemote()) {
      stream = streamRemote(handlers, lastEventId);
      return;
    }
    shared ??= createSharedStream();
    stream = shared.add({ ...handlers });
  });
  return {
    close: () => {
      closed = true;
      stream?.close();
      stream = null;
    },
  };
}
