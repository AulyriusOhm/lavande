import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { remoteFetch } from "@/lib/fetch";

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
});
