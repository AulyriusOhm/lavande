import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
const httpFetchMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
// En remote la requête part par le plugin HTTP (côté Rust), pas par le webview.
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: httpFetchMock }));

type ApiModule = typeof import("@/lib/api");

const reply = (body: unknown, status = 200): Response =>
  ({ ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body }) as unknown as Response;

function shell(on: boolean): void {
  const scope = window as unknown as Record<string, unknown>;
  if (on) scope.__TAURI_INTERNALS__ = {};
  else delete scope.__TAURI_INTERNALS__;
}

/** Jeton rendu par la commande demandée : appareil en remote, démon en local. */
function serveTokens(tokens: Record<string, string>): void {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === "get_connection") return { mode: "local", serverUrl: null, hasToken: false };
    return tokens[command] ?? "";
  });
}

async function loadApi(): Promise<ApiModule> {
  vi.resetModules();
  return await import("@/lib/api");
}

/** Coquille en remote appairé : `get_connection` répond le mode attendu. */
async function bootRemote(serverUrl = "https://lavande.exemple"): Promise<ApiModule> {
  shell(true);
  invokeMock.mockImplementation(async (command: string) => {
    if (command === "get_connection") return { mode: "remote", serverUrl, hasToken: true };
    if (command === "device_token") return "lvd_appareil";
    return "";
  });
  return await loadApi();
}

beforeEach(() => {
  invokeMock.mockReset();
  httpFetchMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  shell(false);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("api · mode remote", () => {
  it("appelle le serveur appairé par le plugin HTTP, jeton d'appareil en en-tête", async () => {
    const api = await bootRemote();
    const fetchMock = httpFetchMock.mockImplementation(async () => reply([]));
    const webviewFetch = vi.fn();
    vi.stubGlobal("fetch", webviewFetch);

    await api.mailApi.accounts();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://lavande.exemple/api/accounts");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer lvd_appareil");
    expect(webviewFetch).not.toHaveBeenCalled();
    expect(api.isWebmail).toBe(false);
  });

  it("un refus du serveur remonte l'enveloppe d'erreur comme en local", async () => {
    const api = await bootRemote();
    httpFetchMock.mockImplementation(async () =>
      reply({ error: "jeton d'appareil révoqué", kind: "auth" }, 401),
    );

    await expect(api.mailApi.accounts()).rejects.toMatchObject({
      message: "jeton d'appareil révoqué",
      kind: "auth",
      status: 401,
    });
  });

  it("le flux d'événements garde le jeton en en-tête, jamais en query", async () => {
    const api = await bootRemote();
    const url = await api.mailApi.eventsUrl();
    expect(url).toBe("https://lavande.exemple/api/events");
    expect(url).not.toContain("token=");
  });
});

describe("api · mode remote · délais et mutations", () => {
  it("un corps de réponse qui ne finit pas est borné par le délai", async () => {
    vi.useFakeTimers();
    const api = await bootRemote();
    let signal: AbortSignal | undefined;
    httpFetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return {
        ok: true,
        status: 200,
        json: () => new Promise(() => undefined),
        text: () => new Promise(() => undefined),
      } as unknown as Response;
    });
    const pending = api.mailApi.accounts().then(
      () => null,
      (error: unknown) => error,
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(httpFetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    const error = await pending;
    expect(error).toMatchObject({ name: "ApiError", kind: "timeout", status: 0 });
    expect(String((error as Error).message)).toContain("délai dépassé");
    expect(signal?.aborted).toBe(true);
  }, 1000);

  it("n'essaie jamais deux fois une mutation après une panne", async () => {
    vi.useFakeTimers();
    const api = await bootRemote();
    httpFetchMock.mockRejectedValue(new Error("connection refused"));
    const pending = api.mailApi.renameAccount("a1", "Bureau").then(
      () => null,
      (error: unknown) => error,
    );

    await vi.advanceTimersByTimeAsync(0);
    const error = await pending;
    expect(error).toMatchObject({ name: "ApiError", kind: "network" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(httpFetchMock).toHaveBeenCalledTimes(1);
  });

  it("réessaie une lecture GET après une erreur réseau transitoire", async () => {
    vi.useFakeTimers();
    const api = await bootRemote();
    httpFetchMock
      .mockRejectedValueOnce("error sending request for url (https://lavande.exemple/api/accounts/a1/folders/Outbox/threads)")
      .mockResolvedValueOnce(reply([]));

    const pending = api.mailApi.threads("a1", "Outbox", 50, 0);
    await vi.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toEqual([]);
    expect(httpFetchMock).toHaveBeenCalledTimes(2);
  });

  it("abandonne après 3 tentatives sur une coupure réseau persistante", async () => {
    vi.useFakeTimers();
    const api = await bootRemote();
    httpFetchMock.mockRejectedValue("error sending request for url (https://lavande.exemple/api/accounts)");

    const pending = api.mailApi.accounts().then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(1_500);
    const error = await pending;
    expect(error).toMatchObject({ name: "ApiError", kind: "network", status: 0 });
    expect(httpFetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("api · mode local", () => {
  it("appelle le démon embarqué par le webview, avec son jeton", async () => {
    shell(true);
    serveTokens({ mail_daemon_token: "demon_local" });
    const api = await loadApi();
    const fetchMock = vi.fn(async () => reply([]));
    vi.stubGlobal("fetch", fetchMock);

    await api.mailApi.accounts();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:8790/api/accounts");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer demon_local");
    expect(httpFetchMock).not.toHaveBeenCalled();
  });

  it("le flux d'événements porte le jeton en query (EventSource)", async () => {
    shell(true);
    serveTokens({ mail_daemon_token: "demon_local" });
    const api = await loadApi();

    expect(await api.mailApi.eventsUrl()).toBe(
      "http://127.0.0.1:8790/api/events?token=demon_local",
    );
  });

  it("remote sans jeton : le démon local reste la cible", async () => {
    shell(true);
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "get_connection") {
        return { mode: "remote", serverUrl: "https://lavande.exemple", hasToken: false };
      }
      if (command === "mail_daemon_token") return "demon_local";
      return "";
    });
    const api = await loadApi();
    const fetchMock = vi.fn(async () => reply([]));
    vi.stubGlobal("fetch", fetchMock);

    await api.mailApi.accounts();

    const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:8790/api/accounts");
  });
});

describe("api · mode webmail", () => {
  it("garde la base du site, le webview fetch et aucun jeton", async () => {
    shell(false);
    vi.stubEnv("VITE_WEBMAIL", "1");
    const api = await loadApi();
    const fetchMock = vi.fn(async () => reply([]));
    vi.stubGlobal("fetch", fetchMock);

    await api.mailApi.accounts();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${import.meta.env.BASE_URL}api/accounts`);
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
    expect(api.isWebmail).toBe(true);
    expect(httpFetchMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
