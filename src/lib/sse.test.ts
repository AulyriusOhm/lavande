import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";

const invokeMock = vi.fn();
const httpFetchMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
// En remote la requête part par le plugin HTTP (côté Rust), pas par le webview.
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: httpFetchMock }));

type SseModule = typeof import("@/lib/sse");

const encoder = new TextEncoder();

/** Corps de flux piloté par le test : `push` ajoute des trames, `end` coupe. */
function bodyStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(source) {
      controller = source;
    },
  });
  return {
    body: stream,
    push: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  };
}

function shell(on: boolean): void {
  const scope = window as unknown as Record<string, unknown>;
  if (on) scope.__TAURI_INTERNALS__ = {};
  else delete scope.__TAURI_INTERNALS__;
}

async function loadSse(): Promise<SseModule> {
  vi.resetModules();
  return await import("@/lib/sse");
}

/** Coquille au mode demandé ; le jeton d'appareil n'existe qu'en remote. */
async function boot(mode: "local" | "remote"): Promise<SseModule> {
  shell(true);
  invokeMock.mockImplementation(async (command: string) => {
    if (command === "get_connection") {
      return mode === "remote"
        ? { mode: "remote", serverUrl: "https://lavande.exemple", hasToken: true }
        : { mode: "local", serverUrl: null, hasToken: false };
    }
    if (command === "device_token") return "lvd_appareil";
    return "";
  });
  return await loadSse();
}

class FakeEventSource {
  static opened: { url: string; source: FakeEventSource }[] = [];
  readonly listeners: Record<string, ((event: MessageEvent<string>) => void)[]> = {};
  closed = false;

  constructor(readonly url: string) {
    FakeEventSource.opened = [...FakeEventSource.opened, { url, source: this }];
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
    this.listeners[type] = [...(this.listeners[type] ?? []), listener];
  }

  close() {
    this.closed = true;
  }

  static emit(type: string, data: string) {
    for (const { source } of FakeEventSource.opened) {
      for (const listener of source.listeners[type] ?? []) {
        listener({ data } as MessageEvent<string>);
      }
    }
  }
}

beforeEach(() => {
  invokeMock.mockReset();
  httpFetchMock.mockReset();
  FakeEventSource.opened = [];
});

afterEach(() => {
  shell(false);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("subscribeEvents · mode remote", () => {
  it("lit le flux par le plugin HTTP, jeton et curseur en en-têtes, trames routées", async () => {
    const sse = await boot("remote");
    const flux = bodyStream();
    const fetchMock = httpFetchMock.mockImplementation(async () => ({
      ok: true,
      status: 200,
      body: flux.body,
    }));
    const webviewFetch = vi.fn();
    vi.stubGlobal("fetch", webviewFetch);
    vi.stubGlobal("EventSource", FakeEventSource);

    const mails: string[] = [];
    const prefs: string[] = [];
    const subscription = sse.subscribeEvents({
      handlers: { mail: (data) => mails.push(data), "prefs-updated": (data) => prefs.push(data) },
      lastEventId: "7",
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://lavande.exemple/api/events");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer lvd_appareil");
    expect(headers["last-event-id"]).toBe("7");
    expect(headers.accept).toBe("text/event-stream");

    // Commentaire de keep-alive ignoré, data multiligne recollée, type routé.
    flux.push("id: 8\nevent: mail\ndata: {\"inserted\":\ndata: 4}\n\n");
    flux.push("id: 9\nevent: prefs-updated\ndata: une\ndata: deux\n\n");
    flux.push("id: 10\nevent: inconnu\ndata: ignoré\n\n");

    await waitFor(() => expect(prefs).toEqual(["une\ndeux"]));
    expect(mails).toEqual(["{\"inserted\":\n4}"]);
    expect(FakeEventSource.opened).toHaveLength(0);
    expect(webviewFetch).not.toHaveBeenCalled();
    subscription.close();
  });

  it("reconnecte avec le dernier id reçu quand le flux tombe", async () => {
    const sse = await boot("remote");
    const flux = bodyStream();
    const fetchMock = httpFetchMock.mockImplementation(async () => ({
      ok: true,
      status: 200,
      body: flux.body,
    }));

    const received: string[] = [];
    const subscription = sse.subscribeEvents({ handlers: { mail: (data) => received.push(data) } });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    flux.push("id: 12\nevent: mail\ndata: premier\n\n");
    await waitFor(() => expect(received).toEqual(["premier"]));

    flux.end();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 4000 });
    const [, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["last-event-id"]).toBe("12");
    subscription.close();
  });

  it("partage le transport distant sans mélanger un curseur explicite", async () => {
    const sse = await boot("remote");
    const live = bodyStream();
    const replay = bodyStream();
    httpFetchMock.mockResolvedValueOnce({ ok: true, body: live.body })
      .mockResolvedValueOnce({ ok: true, body: replay.body });
    const onMail = vi.fn();
    const onTask = vi.fn();
    const onReplay = vi.fn();
    const first = sse.subscribeEvents({ handlers: { mail: onMail } });
    const second = sse.subscribeEvents({ handlers: { task: onTask } });
    const third = sse.subscribeEvents({ handlers: { mail: onReplay }, lastEventId: "4" });
    await waitFor(() => expect(httpFetchMock).toHaveBeenCalledTimes(2));
    live.push("event: mail\ndata: recent\n\nevent: task\ndata: todo\n\n");
    replay.push("event: mail\ndata: old\n\n");
    await waitFor(() => expect(onReplay).toHaveBeenCalledWith("old"));
    expect(onMail.mock.calls).toEqual([["recent"]]);
    expect(onTask.mock.calls).toEqual([["todo"]]);
    first.close();
    second.close();
    third.close();
  });

  it("signale open puis error, comme le fait EventSource", async () => {
    const sse = await boot("remote");
    const flux = bodyStream();
    httpFetchMock.mockImplementation(async () => ({ ok: true, status: 200, body: flux.body }));
    const steps: string[] = [];

    const subscription = sse.subscribeEvents({
      handlers: { open: () => steps.push("open"), error: () => steps.push("error") },
    });

    await waitFor(() => expect(steps).toEqual(["open"]));
    flux.end();
    await waitFor(() => expect(steps).toEqual(["open", "error"]));
    subscription.close();
  });

  it("close() interrompt le flux en cours", async () => {
    const sse = await boot("remote");
    const flux = bodyStream();
    let signal: AbortSignal | undefined;
    const fetchMock = httpFetchMock.mockImplementation(
      async (_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return { ok: true, status: 200, body: flux.body };
      },
    );

    const subscription = sse.subscribeEvents({ handlers: { mail: () => undefined } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    subscription.close();

    expect(signal?.aborted).toBe(true);
  });

  it("flux refusé : la reconnexion patiente sans jeter", async () => {
    const sse = await boot("remote");
    const fetchMock = httpFetchMock.mockImplementation(async () => ({
      ok: false,
      status: 401,
      body: null,
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const subscription = sse.subscribeEvents({ handlers: { mail: () => undefined } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(warn).toHaveBeenCalled(), { timeout: 2000 });
    expect(String(warn.mock.calls[0]?.[0])).toContain("flux d'événements");
    subscription.close();
  });
});

describe("subscribeEvents · local et webmail", () => {
  it("partage le flux jusqu'au dernier désabonnement", async () => {
    const sse = await boot("local");
    vi.stubGlobal("EventSource", FakeEventSource);
    const first = sse.subscribeEvents({ handlers: { mail: vi.fn() } });
    await waitFor(() => expect(FakeEventSource.opened).toHaveLength(1));
    FakeEventSource.emit("open", "");
    const open = vi.fn();
    const update = vi.fn();
    const second = sse.subscribeEvents({ handlers: { open, "planning-updated": update } });
    await waitFor(() => expect(open).toHaveBeenCalledOnce());
    first.close();
    expect(FakeEventSource.opened).toHaveLength(1);
    expect(FakeEventSource.opened[0].source.closed).toBe(false);
    FakeEventSource.emit("planning-updated", "ok");
    expect(update).toHaveBeenCalledWith("ok");
    second.close();
    expect(FakeEventSource.opened[0].source.closed).toBe(true);
  });

  it("local : EventSource sur l'URL du démon, handlers branchés", async () => {
    const sse = await boot("local");
    vi.stubGlobal("EventSource", FakeEventSource);

    const received: string[] = [];
    const subscription = sse.subscribeEvents({ handlers: { mail: (data) => received.push(data) } });

    await waitFor(() => expect(FakeEventSource.opened).toHaveLength(1));
    expect(FakeEventSource.opened[0]?.url).toMatch(/\/api\/events$/);

    FakeEventSource.emit("mail", "{\"inserted\":3}");
    expect(received).toEqual(["{\"inserted\":3}"]);

    subscription.close();
    expect(FakeEventSource.opened[0]?.source.closed).toBe(true);
  });

  it("sans EventSource dans la plateforme, aucun flux n'est ouvert", async () => {
    const sse = await boot("local");
    vi.stubGlobal("EventSource", undefined);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const subscription = sse.subscribeEvents({ handlers: { mail: () => undefined } });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(httpFetchMock).not.toHaveBeenCalled();
    subscription.close();
  });
});
