/**
 * Requêtes vers un serveur d'une autre origine que le webview.
 *
 * En mode remote le webview tourne sous `tauri://localhost` et parle à
 * `https://…` : le `fetch` du webview échouerait faute d'en-têtes CORS
 * (« Load failed » sous WebKitGTK). La requête passe donc par le plugin HTTP,
 * joué côté Rust par reqwest, qui ignore le CORS. La `Response` rendue est
 * standard (ok/status/headers/json/blob/text, corps en `ReadableStream`), donc
 * les appelants n'ont rien à changer. Le local (boucle locale) et le webmail
 * (même origine, cookie de session) gardent le `fetch` du webview.
 */
/**
 * Plafond de requêtes HTTP simultanées vers le serveur distant.
 *
 * `@tauri-apps/plugin-http` crée un `reqwest::Client` neuf par appel (aucun
 * pool de connexions ni réutilisation TLS). Sans plafond, l'ouverture ou la
 * reprise mobile déclenche des dizaines de handshakes TCP/TLS en parallèle
 * (`targets` + `aiTargets`), ce qui sature la pile réseau Android et provoque
 * des « error sending request for url » intermittents.
 */
export const MAX_CONCURRENT_REMOTE = 6;

let inFlightRemote = 0;
const remoteQueue: Array<() => void> = [];

function acquireRemoteSlot(signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("requête annulée", "AbortError"));
  }
  if (inFlightRemote < MAX_CONCURRENT_REMOTE) {
    inFlightRemote += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      const index = remoteQueue.indexOf(grant);
      if (index !== -1) remoteQueue.splice(index, 1);
      reject(new DOMException("requête annulée", "AbortError"));
    };
    const grant = () => {
      signal?.removeEventListener("abort", onAbort);
      inFlightRemote += 1;
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    remoteQueue.push(grant);
  });
}

function releaseRemoteSlot(): void {
  inFlightRemote = Math.max(0, inFlightRemote - 1);
  const next = remoteQueue.shift();
  if (next) next();
}

export async function remoteFetch(url: string, init: RequestInit): Promise<Response> {
  const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
  await acquireRemoteSlot(init.signal);
  try {
    return await tauriFetch(url, init);
  } catch (error) {
    // Le plugin signale une annulation par une erreur simple ; le webview rend
    // un `AbortError`, que `transport` traduit en délai dépassé.
    if (init.signal?.aborted) throw new DOMException("requête annulée", "AbortError");
    const detail =
      typeof error === "string" ? error : error instanceof Error ? error.message : "";
    throw new Error(
      detail.trim() !== ""
        ? `requête réseau impossible : ${detail}`
        : "requête réseau impossible (plugin HTTP)",
    );
  } finally {
    releaseRemoteSlot();
  }
}

/**
 * Borne une opération réseau : la promesse rejette en AbortError au délai,
 * même si le transport sous-jacent ignore l'abandon (lecture d'un corps figé).
 */
export function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new DOMException("délai dépassé", "AbortError"));
      onTimeout?.();
    }, timeoutMs);
  });
  return Promise.race([operation, expired]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
