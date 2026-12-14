import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const httpFetchMock = vi.fn();
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: httpFetchMock }));

type ConnectionModule = typeof import("@/lib/connection");

const reply = (body: unknown, status = 200): Response =>
  ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

/** La coquille se reconnaît à cette marque : `inTauriShell` la lit à l'appel. */
function shell(on: boolean): void {
  const scope = window as unknown as Record<string, unknown>;
  if (on) scope.__TAURI_INTERNALS__ = {};
  else delete scope.__TAURI_INTERNALS__;
}

/** Module neuf à chaque scénario : l'état de connexion est un singleton. */
async function loadConnection(): Promise<ConnectionModule> {
  vi.resetModules();
  return await import("@/lib/connection");
}

function serveConnection(mode: unknown, serverUrl: unknown, hasToken: unknown): void {
  invokeMock.mockImplementation(async (command: string) => {
    if (command !== "get_connection") return null;
    return { mode, serverUrl, hasToken };
  });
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

describe("connection · lecture du mode", () => {
  it("remote avec jeton et URL : isRemote vrai et URL sans slash final", async () => {
    shell(true);
    serveConnection("remote", "https://lavande.exemple/", true);
    const connection = await loadConnection();
    await connection.connectionReady;

    expect(invokeMock).toHaveBeenCalledWith("get_connection");
    expect(connection.isRemote()).toBe(true);
    expect(connection.remoteServerUrl()).toBe("https://lavande.exemple");
    expect(connection.connectionMode()).toBe("remote");
  });

  it("remote sans jeton retombe en local : état dégradé, le démon reste", async () => {
    shell(true);
    serveConnection("remote", "https://lavande.exemple", false);
    const connection = await loadConnection();
    await connection.connectionReady;

    expect(connection.isRemote()).toBe(false);
    expect(connection.remoteServerUrl()).toBeNull();
    expect(connection.connectionMode()).toBe("local");
  });

  it("remote sans URL retombe en local", async () => {
    shell(true);
    serveConnection("remote", null, true);
    const connection = await loadConnection();
    await connection.connectionReady;

    expect(connection.isRemote()).toBe(false);
    expect(connection.connectionMode()).toBe("local");
  });

  it("mode local : isRemote faux", async () => {
    shell(true);
    serveConnection("local", null, false);
    const connection = await loadConnection();
    await connection.connectionReady;

    expect(connection.isRemote()).toBe(false);
    expect(connection.connectionMode()).toBe("local");
  });

  it("coquille sans la commande : local, jamais d'erreur remontée", async () => {
    shell(true);
    invokeMock.mockRejectedValue(new Error("command get_connection not found"));
    const connection = await loadConnection();

    await expect(connection.connectionReady).resolves.toBeUndefined();
    expect(connection.isRemote()).toBe(false);
    expect(connection.connectionMode()).toBe("local");
  });

  it("webmail : la coquille n'est pas interrogée", async () => {
    shell(false);
    vi.stubEnv("VITE_WEBMAIL", "1");
    const connection = await loadConnection();
    await connection.connectionReady;

    expect(invokeMock).not.toHaveBeenCalled();
    expect(connection.isRemote()).toBe(false);
    expect(connection.connectionMode()).toBe("webmail");
  });

  it("navigateur de bureau : local", async () => {
    shell(false);
    const connection = await loadConnection();
    await connection.connectionReady;

    expect(invokeMock).not.toHaveBeenCalled();
    expect(connection.connectionMode()).toBe("local");
  });
});

describe("connection · appairage", () => {
  it("échange le code puis écrit URL et jeton côté coquille", async () => {
    shell(true);
    serveConnection("local", null, false);
    const fetchMock = httpFetchMock.mockImplementation(async () =>
      reply({ device_id: "0123456789abcdef", device_token: "lvd_jeton", name: "PC Lavande", kind: "pc" }),
    );

    const connection = await loadConnection();
    await connection.connectionReady;
    const state = await connection.pairWithServer(" https://lavande.exemple/ ", "abc123");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://lavande.exemple/auth/pairing/redeem");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      code: "ABC123",
      name: "Lavande PC",
      kind: "pc",
    });
    expect(invokeMock).toHaveBeenCalledWith("store_connection", {
      serverUrl: "https://lavande.exemple",
      deviceToken: "lvd_jeton",
    });
    expect(state).toEqual({ mode: "remote", serverUrl: "https://lavande.exemple", hasToken: true });
    expect(connection.isRemote()).toBe(true);
  });

  it("appareil Android : le type annoncé est android", async () => {
    shell(true);
    serveConnection("local", null, false);
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36",
    );
    const fetchMock = httpFetchMock.mockImplementation(async () => reply({ device_token: "lvd_jeton" }));

    const connection = await loadConnection();
    await connection.connectionReady;
    await connection.pairWithServer("https://lavande.exemple", "abc123");

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).kind).toBe("android");
  });

  it("code refusé : le message du serveur remonte, rien n'est écrit", async () => {
    shell(true);
    serveConnection("local", null, false);
    httpFetchMock.mockImplementation(async () =>
      reply({ error: "code d'appairage inconnu, expiré ou déjà utilisé", kind: "config" }, 400),
    );

    const connection = await loadConnection();
    await connection.connectionReady;

    await expect(connection.pairWithServer("https://lavande.exemple", "ABC123")).rejects.toThrow(
      "code d'appairage inconnu, expiré ou déjà utilisé",
    );
    expect(invokeMock).not.toHaveBeenCalledWith("store_connection", expect.anything());
    expect(connection.isRemote()).toBe(false);
  });

  it("serveur muet : l'appairage abandonne au délai, rien n'est écrit", async () => {
    vi.useFakeTimers();
    shell(true);
    serveConnection("local", null, false);
    httpFetchMock.mockImplementation(() => new Promise<Response>(() => undefined));
    const connection = await loadConnection();
    await connection.connectionReady;
    const pending = connection.pairWithServer("https://lavande.exemple", "ABC123").then(
      () => null,
      (error: unknown) => error,
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(httpFetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    const error = await pending;
    expect(String((error as Error).message)).toContain("délai dépassé");
    expect(invokeMock).not.toHaveBeenCalledWith("store_connection", expect.anything());
  }, 1000);

  it("URL invalide : refus avant tout appel réseau", async () => {
    shell(true);
    serveConnection("local", null, false);
    const fetchMock = httpFetchMock;

    const connection = await loadConnection();
    await connection.connectionReady;

    await expect(connection.pairWithServer("lavande.exemple", "ABC123")).rejects.toThrow(
      "URL serveur invalide",
    );
    await expect(connection.pairWithServer("ftp://lavande.exemple", "ABC123")).rejects.toThrow(
      "schéma non supporté",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serveur muet sur le jeton : erreur explicite", async () => {
    shell(true);
    serveConnection("local", null, false);
    httpFetchMock.mockImplementation(async () => reply({ device_id: "0123456789abcdef" }));

    const connection = await loadConnection();
    await connection.connectionReady;

    await expect(connection.pairWithServer("https://lavande.exemple", "ABC123")).rejects.toThrow(
      "le serveur n'a pas rendu de jeton d'appareil",
    );
  });

  it("déconnexion : commande coquille puis retour en local", async () => {
    shell(true);
    serveConnection("remote", "https://lavande.exemple", true);
    const connection = await loadConnection();
    await connection.connectionReady;
    expect(connection.isRemote()).toBe(true);

    await connection.disconnectFromServer();

    expect(invokeMock).toHaveBeenCalledWith("disconnect_server");
    expect(connection.isRemote()).toBe(false);
    expect(connection.connectionMode()).toBe("local");
  });

  it("hors coquille : l'appairage est refusé", async () => {
    shell(false);
    const connection = await loadConnection();
    await connection.connectionReady;

    await expect(connection.pairWithServer("https://lavande.exemple", "ABC123")).rejects.toThrow(
      "n'existe que dans l'application",
    );
  });
});
