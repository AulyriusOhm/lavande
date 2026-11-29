import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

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
});

afterEach(() => {
  shell(false);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("api · mode remote", () => {
  it("appelle le serveur appairé avec le jeton d'appareil en en-tête", async () => {
    const api = await bootRemote();
    const fetchMock = vi.fn(async () => reply([]));
    vi.stubGlobal("fetch", fetchMock);

    await api.mailApi.accounts();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://lavande.exemple/api/accounts");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer lvd_appareil");
    expect(api.isWebmail).toBe(false);
  });

  it("le flux d'événements garde le jeton en en-tête, jamais en query", async () => {
    const api = await bootRemote();
    const url = await api.mailApi.eventsUrl();
    expect(url).toBe("https://lavande.exemple/api/events");
    expect(url).not.toContain("token=");
  });
});

describe("api · mode local", () => {
  it("appelle le démon embarqué avec son jeton", async () => {
    shell(true);
    serveTokens({ mail_daemon_token: "demon_local" });
    const api = await loadApi();
    const fetchMock = vi.fn(async () => reply([]));
    vi.stubGlobal("fetch", fetchMock);

    await api.mailApi.accounts();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:8790/api/accounts");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer demon_local");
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
  it("garde la base du site et ne porte aucun jeton", async () => {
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
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
