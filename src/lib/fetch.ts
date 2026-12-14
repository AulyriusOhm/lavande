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
export async function remoteFetch(url: string, init: RequestInit): Promise<Response> {
  const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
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
