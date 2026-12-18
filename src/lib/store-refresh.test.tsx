import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ApiAccount, ApiFolder } from "@/lib/api";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

const ALPHA = "alpha";

const apiAccount = (): ApiAccount => ({
  id: ALPHA,
  label: "Perso",
  email: "alpha@test.fr",
  username: "alpha@test.fr",
  imap: { host: "imap.alpha.test", port: 993, encryption: "tls" },
  smtp: { host: "smtp.alpha.test", port: 465, encryption: "tls" },
  folders: 1,
});

const apiFolder = (): ApiFolder => ({
  account_id: ALPHA,
  path: "INBOX",
  name: "Boîte de réception",
  role: "inbox",
  uidvalidity: 1,
  uidnext: 2,
  last_sync_at: null,
});

const reply = (body: unknown) =>
  ({ ok: true, status: 200, statusText: "", json: async () => body }) as unknown as Response;

// Les lectures concurrentes de la liste et des dossiers IA sont dédupliquées en une requête.
const LIST_REQUESTS_PER_REFRESH = 1;
const calls = { list: 0, accounts: 0, sync: 0 };

class FakeEventSource {
  static current: FakeEventSource | null = null;
  private listeners: Record<string, ((event: MessageEvent<string>) => void)[]> = {};
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
    this.listeners[type] = [...(this.listeners[type] ?? []), listener];
  }
  close() {}
  constructor() {
    FakeEventSource.current = this;
  }
  emit(type: string, payload: unknown = "") {
    const data = typeof payload === "string" ? payload : JSON.stringify(payload);
    for (const listener of this.listeners[type] ?? []) {
      listener({ data } as MessageEvent<string>);
    }
  }
}

function mockBackend() {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost");
    const path = decodeURIComponent(pathname);
    const method = init?.method ?? "GET";
    if (path.endsWith("/sync")) {
      calls.sync += 1;
      return reply({ reports: [] });
    }
    if (method !== "GET") return reply({});
    if (path.endsWith("/api/accounts")) {
      calls.accounts += 1;
      return reply([apiAccount()]);
    }
    if (path.endsWith("/folders")) return reply([apiFolder()]);
    if (path.endsWith("/zimbra/info")) return reply({});
    if (path.endsWith("/folder-counts")) return reply([]);
    if (path.endsWith("/folders/INBOX/threads")) {
      calls.list += 1;
      return reply([]);
    }
    if (path.endsWith("/ai/decisions")) return reply([]);
    if (path.endsWith("/ai/decision/config")) return reply({ ready: false });
    return reply([]);
  });
}

function mount() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PrefsProvider>
      <PlanningProvider storage={createMemoryStorage()}>
        <MailStoreProvider>{children}</MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>
  );
  return renderHook(() => useMailStore(), { wrapper });
}

async function stableList(): Promise<void> {
  let previous = -1;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (calls.list === previous) return;
    previous = calls.list;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function readyAndSettled() {
  const mounted = mount();
  await waitFor(() => expect(mounted.result.current.phase).toBe("ready"));
  await waitFor(() => expect(calls.sync).toBeGreaterThanOrEqual(1));
  await waitFor(() => expect(mounted.result.current.threadsLoading).toBe(false));
  await stableList();
  await waitFor(() => expect(mounted.result.current.threadsLoading).toBe(false));
  return mounted;
}

beforeEach(() => {
  window.localStorage.clear();
  calls.list = 0;
  calls.accounts = 0;
  calls.sync = 0;
  FakeEventSource.current = null;
  vi.stubEnv("VITE_MAIL_BACKEND", "api");
  mockBackend();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("rafraîchissement automatique de la liste", () => {
  it("recharge une liste périmée au retour, une seule fois malgré des événements simultanés", async () => {
    vi.stubGlobal("EventSource", undefined);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    const { result } = await readyAndSettled();
    expect(result.current.phase).toBe("ready");
    const base = calls.list;
    const now = Date.now() + 60_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("lavande:app-resume"));
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(calls.list).toBe(base + LIST_REQUESTS_PER_REFRESH));
    await waitFor(() => expect(result.current.threadsLoading).toBe(false));

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(calls.list).toBe(base + LIST_REQUESTS_PER_REFRESH);

    clock.mockReturnValue(now + 60_000);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(calls.list).toBe(base + LIST_REQUESTS_PER_REFRESH * 2));
    clock.mockRestore();
  });

  it("déduplique les rechargements forcés demandés par le groupe de notifications", async () => {
    vi.stubGlobal("EventSource", undefined);
    const { result } = await readyAndSettled();
    const base = calls.list;
    const accountsBefore = calls.accounts;

    await act(async () => {
      result.current.refreshInbox();
      result.current.refreshInbox();
    });

    await waitFor(() => expect(calls.list).toBe(base + LIST_REQUESTS_PER_REFRESH));
    await waitFor(() => expect(calls.accounts).toBeGreaterThan(accountsBefore));
    await waitFor(() => expect(result.current.threadsLoading).toBe(false));
    expect(calls.list).toBe(base + LIST_REQUESTS_PER_REFRESH);
  });

  it("recharge la liste après une coupure puis reprise du flux SSE", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const { result } = await readyAndSettled();
    await waitFor(() => expect(FakeEventSource.current).not.toBeNull());
    const source = FakeEventSource.current as FakeEventSource;
    const base = calls.list;
    const now = Date.now() + 60_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);

    act(() => {
      source.emit("error");
    });
    expect(calls.list).toBe(base);

    act(() => {
      source.emit("open");
      source.emit("open");
    });

    await waitFor(() => expect(calls.list).toBe(base + LIST_REQUESTS_PER_REFRESH));
    await waitFor(() => expect(result.current.threadsLoading).toBe(false));
    expect(calls.list).toBe(base + LIST_REQUESTS_PER_REFRESH);
    clock.mockRestore();
  });

  it("conserve la détection Zimbra quand un compte est relu", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const { result } = await readyAndSettled();
    await waitFor(() => expect(result.current.accounts[0]?.zimbra).toBe(true));
    const source = FakeEventSource.current as FakeEventSource;
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/api/accounts")) {
        return reply([{ ...apiAccount(), label: "Perso renommé" }]);
      }
      return await original(input, init);
    });

    act(() => source.emit("mail", { type: "account-reauth", account_id: ALPHA }));

    await waitFor(() => expect(result.current.accounts[0]?.label).toBe("Perso renommé"));
    expect(result.current.accounts[0]?.zimbra).toBe(true);
  });

  it("conserve les compteurs des comptes dont la relecture échoue", async () => {
    vi.stubGlobal("EventSource", undefined);
    let failing = false;
    let failures = 0;
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/folder-counts")) {
        if (failing) {
          failures += 1;
          throw new Error("réseau coupé");
        }
        return reply([{ path: "INBOX", total: 3, unread: 2 }]);
      }
      return await original(input, init);
    });
    const { result } = mount();
    await waitFor(() => expect(result.current.folderStats("inbox")).toEqual({ total: 3, unread: 2 }));

    failing = true;
    act(() => result.current.syncFolder());
    await waitFor(() => expect(failures).toBeGreaterThanOrEqual(1));
    await waitFor(() => expect(result.current.threadsLoading).toBe(false));

    expect(result.current.folderStats("inbox")).toEqual({ total: 3, unread: 2 });
  });
});
