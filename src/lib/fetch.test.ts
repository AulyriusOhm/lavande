import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_CONCURRENT_REMOTE, remoteFetch, withTimeout } from "@/lib/fetch";

const httpFetchMock = vi.fn();

vi.mock("@tauri-apps/plugin-http", () => ({ fetch: httpFetchMock }));

beforeEach(() => {
  httpFetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("remoteFetch", () => {
  it("passe par le plugin HTTP, jamais par le fetch du webview", async () => {
    const webviewFetch = vi.fn();
    vi.stubGlobal("fetch", webviewFetch);
    const response = { ok: true, status: 200 };
    httpFetchMock.mockImplementation(async () => response);

    const init: RequestInit = { headers: { authorization: "Bearer lvd_appareil" } };
    expect(await remoteFetch("https://lavande.exemple/api/health", init)).toBe(response);
    expect(httpFetchMock).toHaveBeenCalledWith("https://lavande.exemple/api/health", init);
    expect(webviewFetch).not.toHaveBeenCalled();
  });

  it("rend un AbortError quand le signal est levé, comme le fetch du webview", async () => {
    const controller = new AbortController();
    httpFetchMock.mockImplementation(async () => {
      controller.abort();
      throw new Error("Request cancelled");
    });

    await expect(
      remoteFetch("https://lavande.exemple/api/health", { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("laisse remonter une panne réseau telle quelle", async () => {
    httpFetchMock.mockImplementation(async () => {
      throw new Error("connection refused");
    });

    await expect(remoteFetch("https://lavande.exemple/api/health", {})).rejects.toThrow(
      "connection refused",
    );
  });

  it("surface le message d'une chaîne levée par le plugin", async () => {
    httpFetchMock.mockImplementation(async () => {
      throw "error trying to connect: dns error: failed to lookup address information";
    });

    const error = await remoteFetch("https://lavande.exemple/api/health", {}).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("dns error");
    expect((error as Error).message).toContain("requête réseau impossible");
  });

  it("nomme la panne quand le plugin ne dit rien", async () => {
    httpFetchMock.mockImplementation(async () => {
      throw { code: 0 };
    });

    await expect(remoteFetch("https://lavande.exemple/api/health", {})).rejects.toThrow(
      "requête réseau impossible (plugin HTTP)",
    );
  });

  it("plafonne la concurrence pour éviter la saturation TLS/socket", async () => {
    let active = 0;
    let peak = 0;
    const releases: Array<() => void> = [];
    httpFetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          active += 1;
          peak = Math.max(peak, active);
          releases.push(() => {
            active -= 1;
            resolve({ ok: true, status: 200 });
          });
        }),
    );

    const total = MAX_CONCURRENT_REMOTE + 4;
    const pending = Array.from({ length: total }, (_, i) =>
      remoteFetch(`https://lavande.exemple/api/item/${i}`, {}),
    );

    await vi.waitFor(() => expect(releases).toHaveLength(MAX_CONCURRENT_REMOTE));
    expect(peak).toBe(MAX_CONCURRENT_REMOTE);

    while (releases.length > 0) {
      releases.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    await expect(Promise.all(pending)).resolves.toHaveLength(total);
    expect(peak).toBe(MAX_CONCURRENT_REMOTE);
  });

  it("annule une requête en file d'attente sans solliciter le plugin", async () => {
    const releases: Array<() => void> = [];
    httpFetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push(() => resolve({ ok: true, status: 200 }));
        }),
    );

    const active = Array.from({ length: MAX_CONCURRENT_REMOTE }, (_, i) =>
      remoteFetch(`https://lavande.exemple/api/busy/${i}`, {}),
    );
    await vi.waitFor(() => expect(releases).toHaveLength(MAX_CONCURRENT_REMOTE));

    const controller = new AbortController();
    const queued = remoteFetch("https://lavande.exemple/api/queued", {
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();

    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(httpFetchMock).toHaveBeenCalledTimes(MAX_CONCURRENT_REMOTE);

    for (const release of releases) release();
    await Promise.all(active);
  });
});

describe("withTimeout", () => {
  it("rejette en AbortError au délai et prévient l'appelant", async () => {
    vi.useFakeTimers();
    try {
      const expired = vi.fn();
      const pending = withTimeout(new Promise<never>(() => undefined), 15_000, expired).catch(
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(15_000);
      const error = await pending;
      expect(error).toMatchObject({ name: "AbortError" });
      expect(expired).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rend la valeur avant le délai et annule son minuteur", async () => {
    vi.useFakeTimers();
    try {
      const expired = vi.fn();
      await expect(withTimeout(Promise.resolve("ok"), 15_000, expired)).resolves.toBe("ok");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(expired).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
