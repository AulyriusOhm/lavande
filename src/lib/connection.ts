/**
 * Mode de connexion de la coquille : `local` (démon embarqué sur la boucle
 * locale) ou `remote` (client de `lavande-server`). La coquille Rust fait foi
 * (`connection.json` + `device-token`), le front se contente de la lire au
 * démarrage. Hors coquille il n'y a rien à lire : le mode est local, et le
 * webmail parle au serveur avec son cookie de session.
 */

export type ConnectionState = {
  mode: "local" | "remote";
  serverUrl: string | null;
  hasToken: boolean;
};

/** Ce que rend la commande `get_connection` (camelCase côté Rust). */
type RawConnection = {
  mode?: unknown;
  serverUrl?: unknown;
  hasToken?: unknown;
};

const LOCAL: ConnectionState = { mode: "local", serverUrl: null, hasToken: false };

export type ConnectionChangeReason = "init" | "change";

let state: ConnectionState = LOCAL;
let loading: Promise<void> | null = null;
const listeners = new Set<(reason: ConnectionChangeReason) => void>();

/** Abonne un consommateur aux changements de connexion (`init` au démarrage, `change` sur appairage/déconnexion). */
export function subscribeConnection(listener: (reason: ConnectionChangeReason) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyConnection(reason: ConnectionChangeReason): void {
  for (const listener of listeners) listener(reason);
}

/** Coquille Tauri (bureau ou Android), par opposition au navigateur. */
export function inTauriShell(): boolean {
  return typeof window !== "undefined" && ("isTauri" in window || "__TAURI_INTERNALS__" in window);
}

/**
 * Le mode fait foi, sauf pour l'état dégradé : un mode remote sans jeton
 * d'appareil n'est pas utilisable et la coquille Rust relance alors le démon
 * local. Le front reste donc en local dans ce cas.
 */
function effective(raw: RawConnection): ConnectionState {
  const serverUrl =
    typeof raw.serverUrl === "string" ? raw.serverUrl.trim().replace(/\/+$/, "") : "";
  if (raw.mode !== "remote" || raw.hasToken !== true || serverUrl === "") return LOCAL;
  return { mode: "remote", serverUrl, hasToken: true };
}

async function invokeConnection(): Promise<RawConnection> {
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<RawConnection>("get_connection");
}

/** Relit l'état côté coquille ; sans coquille, le mode local est immuable. */
export async function readConnection(): Promise<ConnectionState> {
  if (!inTauriShell()) return LOCAL;
  const next = effective(await invokeConnection());
  const changed =
    next.mode !== state.mode ||
    next.serverUrl !== state.serverUrl ||
    next.hasToken !== state.hasToken;
  state = next;
  if (changed) notifyConnection("init");
  return state;
}

async function load(): Promise<void> {
  try {
    await readConnection();
  } catch {
    // Commande absente ou illisible : le mode local reste le défaut historique.
    state = LOCAL;
  }
}

/** Lecture unique de l'état, à appeler au plus tôt. */
export function initConnection(): Promise<void> {
  loading ??= load();
  return loading;
}

/** Résolue dès que le mode est connu : tout appel réseau l'attend. */
export const connectionReady: Promise<void> = initConnection();

/** Vrai quand l'app parle à `lavande-server` avec un jeton d'appareil. */
export function isRemote(): boolean {
  return state.mode === "remote";
}

export function remoteServerUrl(): string | null {
  return isRemote() ? state.serverUrl : null;
}

export function connectionMode(): "webmail" | "remote" | "local" {
  if (isRemote()) return "remote";
  return !inTauriShell() && import.meta.env.VITE_WEBMAIL === "1" ? "webmail" : "local";
}

/** Nom déclaré à l'appairage : il apparaît dans la liste des appareils du webmail. */
function pairingName(kind: "android" | "pc"): string {
  return kind === "android" ? "Lavande Android" : "Lavande PC";
}

/**
 * Nature de l'appareil annoncée au serveur : il la montre dans sa liste, et
 * l'app Android appairée y est reconnue comme telle.
 */
function pairingKind(): "android" | "pc" {
  return /Android/i.test(navigator.userAgent) ? "android" : "pc";
}

/** Longueur d'un code d'appairage, pour le champ de saisie. */
export const CODE_LENGTH = 6;

/** Délai maximal de l'échange du code d'appairage (en-têtes et corps). */
const PAIR_TIMEOUT_MS = 15_000;

/** URL du serveur sans slash final ; le schéma doit être http(s). */
function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("URL serveur invalide : http(s)://hôte attendu");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`schéma non supporté : ${url.protocol.replace(":", "")}`);
  }
  return trimmed.replace(/\/+$/, "");
}

/** Message d'erreur du serveur (`{ error }`), repli sur le statut HTTP. */
async function failure(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    const message =
      body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
    if (typeof message === "string" && message.trim() !== "") return message;
  } catch {
    // Corps absent ou non JSON : le statut suffit.
  }
  return `le serveur a répondu ${response.status}`;
}

/**
 * Échange le code affiché par le webmail contre un jeton d'appareil. Le point
 * d'entrée est le seul sans authentification : c'est le code qui l'est.
 */
async function redeem(serverUrl: string, code: string): Promise<string> {
  // L'appairage est une requête cross-origin (tauri:// → https) et la route
  // /auth/pairing/redeem est hors couche CORS : le fetch du webview échouerait
  // (« Load failed »). On passe par le plugin HTTP natif, comme le reste du remote.
  const { remoteFetch, withTimeout } = await import("@/lib/fetch");
  const controller = new AbortController();
  const operation = (async () => {
    const response = await remoteFetch(`${serverUrl}/auth/pairing/redeem`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: code.trim().toUpperCase(),
        name: pairingName(pairingKind()),
        kind: pairingKind(),
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(await failure(response));
    const body = (await response.json()) as { device_token?: unknown };
    if (typeof body.device_token !== "string" || body.device_token === "") {
      throw new Error("le serveur n'a pas rendu de jeton d'appareil");
    }
    return body.device_token;
  })();
  try {
    return await withTimeout(operation, PAIR_TIMEOUT_MS, () => controller.abort());
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("le serveur n'a pas répondu : délai dépassé");
    }
    throw error;
  }
}

/**
 * Échange le code d'appairage contre un jeton d'appareil sans encore basculer
 * la coquille en mode remote : permet d'inspecter le serveur et de migrer les
 * données locales (#106) tant que le démon embarqué tourne encore.
 */
export async function redeemPairingCode(
  serverUrl: string,
  code: string,
): Promise<{ serverUrl: string; deviceToken: string }> {
  if (!inTauriShell()) throw new Error("l'appairage serveur n'existe que dans l'application");
  const url = normalizeServerUrl(serverUrl);
  const deviceToken = await redeem(url, code.trim());
  return { serverUrl: url, deviceToken };
}

/**
 * Enregistre l'URL du serveur et le jeton d'appareil côté coquille Rust.
 * Le mode remote prend effet au démarrage suivant.
 */
export async function commitServerConnection(
  serverUrl: string,
  deviceToken: string,
): Promise<ConnectionState> {
  if (!inTauriShell()) throw new Error("l'appairage serveur n'existe que dans l'application");
  const url = normalizeServerUrl(serverUrl);
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("store_connection", { serverUrl: url, deviceToken });
  state = { mode: "remote", serverUrl: url, hasToken: true };
  notifyConnection("change");
  return state;
}

/**
 * Appaire l'app à `lavande-server` : le code est échangé, puis l'URL et le
 * jeton sont écrits par la coquille Rust. Le mode remote ne prend effet qu'au
 * démarrage suivant (le démon embarqué est décidé là, côté Rust).
 */
export async function pairWithServer(serverUrl: string, code: string): Promise<ConnectionState> {
  const { serverUrl: url, deviceToken } = await redeemPairingCode(serverUrl, code);
  return commitServerConnection(url, deviceToken);
}

/** Retour au mode local : la coquille supprime l'URL et le jeton. */
export async function disconnectFromServer(): Promise<void> {
  if (!inTauriShell()) throw new Error("la déconnexion serveur n'existe que dans l'application");
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("disconnect_server");
  state = LOCAL;
  notifyConnection("change");
}
