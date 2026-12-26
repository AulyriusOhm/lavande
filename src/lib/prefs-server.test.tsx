import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

/** Mode et document servi par l'hôte : mutables, chaque test choisit le sien. */
const server = vi.hoisted(() => ({
  webmail: false,
  demo: false,
  get: vi.fn(async () => ({ prefs: {} as Record<string, unknown> })),
  put: vi.fn(async (prefs: Record<string, unknown>) => ({ prefs })),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      get webmail() {
        return server.webmail;
      },
      serverPrefsGet: server.get,
      serverPrefsPut: server.put,
      eventsUrl: async () => "/api/events",
    },
  };
});

vi.mock("@/lib/demo-mode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/demo-mode")>();
  return {
    ...actual,
    get demoReadOnly() {
      return server.demo;
    },
  };
});

import { DEFAULT_NOTIFICATIONS, PrefsProvider, usePrefs } from "@/lib/prefs";
import { DEFAULT_SUMMARY } from "@/lib/summary";

class FakeEventSource {
  static current: FakeEventSource | null = null;
  closed = false;
  private listeners: Record<string, (() => void)[]> = {};

  constructor() {
    FakeEventSource.current = this;
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners[type] = [...(this.listeners[type] ?? []), listener];
  }

  close() {
    this.closed = true;
  }

  emit(type: string) {
    for (const listener of this.listeners[type] ?? []) listener();
  }
}

const mount = () =>
  renderHook(() => usePrefs(), {
    wrapper: ({ children }: { children: ReactNode }) => <PrefsProvider>{children}</PrefsProvider>,
  });

const stored = () =>
  JSON.parse(window.localStorage.getItem("lavande.prefs") ?? "{}") as Record<string, unknown>;

/** Laisse passer le debounce du PUT (500 ms) avant de conclure à son absence. */
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
  });
};

const SENT_FIELDS = [
  "aiReplyEnabled",
  "aiTasks",
  "attachPublicKey",
  "calendarEnabled",
  "environments",
  "folderOrder",
  "hiddenFolders",
  "kanban",
  "mergedFolders",
  "notifications",
  "perimeters",
  "pgpAccounts",
  "pgpEncrypt",
  "pgpSign",
  "planningEnabled",
  "signatures",
  "summary",
  "teamContext",
];

beforeEach(() => {
  window.localStorage.clear();
  server.webmail = false;
  server.demo = false;
  server.get.mockReset().mockImplementation(async () => ({ prefs: {} }));
  server.put.mockReset().mockImplementation(async (prefs: Record<string, unknown>) => ({ prefs }));
  FakeEventSource.current = null;
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("préférences · coquille classique", () => {
  it("garde tout en local et ne parle jamais au serveur", async () => {
    const { result } = mount();

    act(() => result.current.setSignature("alpha", { html: "<p>moi</p>" }));
    act(() => result.current.setSummary({ mode: "rolling" }));
    act(() => result.current.setThreadView("inline"));
    await settle();

    expect(server.get).not.toHaveBeenCalled();
    expect(server.put).not.toHaveBeenCalled();
    expect(stored().signatures).toEqual({ alpha: { html: "<p>moi</p>", enabled: true } });
    expect((stored().summary as Record<string, unknown>).mode).toBe("rolling");
    expect(stored().threadView).toBe("inline");
  });
});

describe("préférences · webmail", () => {
  it("relit le document du serveur au montage et garde les réglages de l'appareil", async () => {
    server.webmail = true;
    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({ threadView: "inline", inboxPanes: { rail: 300, list: 500 } }),
    );
    server.get.mockImplementation(async () => ({
      prefs: {
        summary: { enabled: false, mode: "rolling", rollingDays: 30 },
        signatures: { alpha: { html: "<p>équipe</p>", enabled: true } },
        perimeters: { alpha: { mails: false, calendar: true, contacts: false } },
      },
    }));

    const { result } = mount();
    await waitFor(() => expect(result.current.summary.mode).toBe("rolling"));

    expect(result.current.summary.enabled).toBe(false);
    expect(result.current.signatures.alpha.html).toBe("<p>équipe</p>");
    expect(result.current.perimeters.alpha).toEqual({ mails: false, calendar: true, contacts: false });
    expect(result.current.threadView).toBe("inline");
    expect(result.current.inboxPanes).toEqual({ rail: 300, list: 500 });

    await settle();
    expect(server.get).toHaveBeenCalledTimes(1);
    expect(server.put).not.toHaveBeenCalled();
    // Cache local : le prochain montage peint les bonnes valeurs avant le serveur.
    expect(stored().perimeters).toEqual({ alpha: { mails: false, calendar: true, contacts: false } });
    expect(stored().threadView).toBe("inline");
  });

  it("remonte les réglages serveur en une requête, sans les réglages de l'appareil", async () => {
    server.webmail = true;
    const { result } = mount();
    await waitFor(() => expect(server.get).toHaveBeenCalled());

    act(() => result.current.setSignature("alpha", { html: "<p>moi</p>" }));
    act(() => result.current.setAccountPerimeter("alpha", { mails: false }));
    const merged = { enabled: true, label: "Tous", folders: ["INBOX", "Informatique"] };
    act(() => result.current.setMergedFolder("alpha", merged));
    act(() => result.current.setSummary({ mode: "rolling" }));
    await waitFor(() => expect(server.put).toHaveBeenCalledTimes(1), { timeout: 3000 });

    const sent = server.put.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(SENT_FIELDS);
    expect(sent.mergedFolders).toEqual({ alpha: merged });
    expect(sent.signatures).toEqual({ alpha: { html: "<p>moi</p>", enabled: true } });
    expect(sent.perimeters).toEqual({ alpha: { mails: false, calendar: true, contacts: false } });
    expect((sent.summary as Record<string, unknown>).mode).toBe("rolling");
  });

  it("ne pousse rien pour un réglage d'appareil", async () => {
    server.webmail = true;
    const { result } = mount();
    await waitFor(() => expect(server.get).toHaveBeenCalled());

    act(() => result.current.setThreadView("inline"));
    act(() => result.current.setInboxPanes({ rail: 300 }));
    const tab = `umbra:${"B".repeat(43)}=`;
    act(() => result.current.setExtensionTab(tab));
    await settle();

    expect(server.put).not.toHaveBeenCalled();
    expect(stored().threadView).toBe("inline");
    expect(stored().inboxPanes).toEqual({ rail: 300, list: 420 });
    expect(stored().extensionTab).toBe(tab);
  });

  it("relit le document sur prefs-updated sans le renvoyer", async () => {
    server.webmail = true;
    const { result } = mount();
    await waitFor(() => expect(FakeEventSource.current).not.toBeNull());
    await waitFor(() => expect(server.get).toHaveBeenCalledTimes(1));

    server.get.mockImplementation(async () => ({
      prefs: { notifications: { ...DEFAULT_NOTIFICATIONS, enabled: false, calendar: false } },
    }));
    act(() => (FakeEventSource.current as FakeEventSource).emit("prefs-updated"));

    await waitFor(() => expect(server.get).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.notifications.enabled).toBe(false));
    await settle();

    expect(result.current.notifications.calendar).toBe(false);
    expect(server.put).not.toHaveBeenCalled();
  });

  it("ferme le flux au démontage", async () => {
    server.webmail = true;
    const { unmount } = mount();
    await waitFor(() => expect(FakeEventSource.current).not.toBeNull());

    const source = FakeEventSource.current as FakeEventSource;
    unmount();
    expect(source.closed).toBe(true);
  });

  it("renvoie le réglage serveur après un PUT refusé", async () => {
    server.webmail = true;
    server.put.mockRejectedValueOnce(new Error("réseau coupé"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = mount();
    await waitFor(() => expect(server.get).toHaveBeenCalled());

    act(() => result.current.setSummary({ mode: "rolling" }));
    await waitFor(() => expect(server.put).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await waitFor(() => expect(warn).toHaveBeenCalled());

    act(() => result.current.setThreadView("inline"));
    await waitFor(() => expect(server.put).toHaveBeenCalledTimes(2), { timeout: 3000 });
    const sent = server.put.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect((sent.summary as Record<string, unknown>).mode).toBe("rolling");
    warn.mockRestore();
  });

  it("garde les réglages en mémoire quand le stockage local refuse l'écriture", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota plein");
    });
    try {
      const { result } = mount();
      act(() => result.current.setSummary({ mode: "rolling" }));
      expect(result.current.summary.mode).toBe("rolling");
    } finally {
      setItem.mockRestore();
    }
  });

  it("garde l'état local quand le serveur ne répond pas", async () => {
    server.webmail = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    server.get.mockImplementation(async () => {
      throw new Error("réseau coupé");
    });

    const { result } = mount();
    await waitFor(() => expect(server.get).toHaveBeenCalled());

    act(() => result.current.setSummary({ mode: "rolling" }));
    expect(result.current.summary.mode).toBe("rolling");
    expect(stored().summary).toEqual({ ...DEFAULT_SUMMARY, mode: "rolling" });
    expect(warn).toHaveBeenCalled();
  });

  it("n'écrit rien en démo lecture seule", async () => {
    server.webmail = true;
    server.demo = true;
    const { result } = mount();
    await waitFor(() => expect(server.get).toHaveBeenCalled());

    act(() => result.current.setSummary({ mode: "rolling" }));
    act(() => result.current.setSignature("alpha", { html: "<p>x</p>" }));
    await settle();

    expect(server.put).not.toHaveBeenCalled();
    expect(result.current.summary).toEqual(DEFAULT_SUMMARY);
    expect(stored().signatures).toEqual({});
  });
});
