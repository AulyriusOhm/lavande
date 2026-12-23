import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { mailApi, type ApiAccount, type ApiFolder, type ApiMessage, type ApiThread } from "@/lib/api";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

const ALPHA = "alpha";
const BETA = "beta";

const apiAccount = (id: string): ApiAccount => ({
  id,
  label: id === ALPHA ? "Perso" : "Travail",
  email: `${id}@test.fr`,
  username: `${id}@test.fr`,
  imap: { host: `imap.${id}.test`, port: 993, encryption: "tls" },
  smtp: { host: `smtp.${id}.test`, port: 465, encryption: "tls" },
  folders: 1,
});

const apiFolder = (accountId: string): ApiFolder => ({
  account_id: accountId,
  path: "INBOX",
  name: "Boîte de réception",
  role: "inbox",
  uidvalidity: 1,
  uidnext: 10,
  last_sync_at: null,
});

const apiMessage = (
  accountId: string,
  uid: number,
  messageId: string | null,
  subject: string,
): ApiMessage => ({
  account_id: accountId,
  folder_path: "INBOX",
  uid,
  uidvalidity: 1,
  thread_id: "t9",
  message_id: messageId,
  in_reply_to: null,
  references: [],
  from: { name: "Marc", email: "marc@test.fr" },
  to: [],
  cc: [],
  subject,
  date: "2026-03-04T09:00:00Z",
  flags: { unread: true, starred: false, answered: false },
  size: 100,
  pgp: "none",
  preview: "Aperçu",
  body_text: "Corps",
  body_html: null,
  attachments: [],
});

const apiThread = (messages: ApiMessage[], accountId = ALPHA): ApiThread => ({
  id: "t9",
  account_id: accountId,
  messages,
  primary: messages[messages.length - 1],
  count: messages.length,
  unread: 1,
  starred: false,
  encrypted: 0,
  attachments: 0,
  participants: ["marc@test.fr"],
  subject: messages[messages.length - 1]?.subject ?? "Cible",
  preview: "Aperçu",
});

const reply = (body: unknown) =>
  ({ ok: true, status: 200, statusText: "", json: async () => body }) as unknown as Response;

const failure = (status: number, error = "introuvable") =>
  ({
    ok: false,
    status,
    statusText: "",
    json: async () => ({ error }),
  }) as unknown as Response;

const requested: string[] = [];
const state: {
  thread: ApiThread | null;
  threadStatus: number;
  listThreads: ApiThread[];
  syncThread: ApiThread | null;
  syncCalls: number;
} = {
  thread: null,
  threadStatus: 200,
  listThreads: [],
  syncThread: null,
  syncCalls: 0,
};

function mockBackend() {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost");
    const path = decodeURIComponent(pathname);
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      requested.push(`${method} ${path}`);
      if (path.endsWith("/sync")) {
        state.syncCalls += 1;
        if (state.syncThread) state.listThreads = [state.syncThread];
        return reply({ reports: [] });
      }
      return reply({});
    }
    requested.push(path);
    if (path.endsWith("/api/accounts")) return reply([apiAccount(ALPHA), apiAccount(BETA)]);
    if (path.endsWith("/api/accounts/alpha/folders")) return reply([apiFolder(ALPHA)]);
    if (path.endsWith("/api/accounts/beta/folders")) return reply([apiFolder(BETA)]);
    if (path.endsWith("/zimbra/info")) return reply({});
    if (path.endsWith("/folder-counts")) return reply([]);
    if (/\/api\/accounts\/[^/]+\/threads\/[^/]+$/.test(path)) {
      if (state.threadStatus !== 200 || state.thread == null) {
        return failure(state.threadStatus === 200 ? 404 : state.threadStatus);
      }
      return reply(state.thread);
    }
    if (path.endsWith("/folders/INBOX/messages/9")) return state.thread ? reply(state.thread.primary) : failure(404);
    if (path.endsWith("/folders/INBOX/threads")) return reply(state.listThreads);
    if (path.endsWith("/sync")) {
      state.syncCalls += 1;
      return reply({ reports: [] });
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

beforeEach(() => {
  window.localStorage.clear();
  requested.length = 0;
  state.thread = null;
  state.threadStatus = 200;
  state.listThreads = [];
  state.syncThread = null;
  state.syncCalls = 0;
  vi.stubEnv("VITE_MAIL_BACKEND", "api");
  vi.stubGlobal("EventSource", undefined);
  mockBackend();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("ouverture ciblée depuis une notification Android", () => {
  it("ouvre le message exact, absent de la liste en cache, en lisant son fil", async () => {
    const older = apiMessage(ALPHA, 1, "<m1@x>", "Ancien");
    const wanted = apiMessage(ALPHA, 9, "<m9@x>", "Cible");
    state.thread = apiThread([older, wanted]);
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    requested.length = 0;

    let opened = false;
    await act(async () => {
      opened = await result.current.openNotificationTarget({
        kind: "mail",
        account: ALPHA,
        messageId: "<m9@x>",
        threadId: "t9",
      });
    });

    expect(opened).toBe(true);
    await waitFor(() => expect(result.current.openMail?.source?.uid).toBe(9));
    expect(result.current.openMail?.subject).toBe("Cible");
    expect(result.current.openMail?.account).toBe(ALPHA);
    expect(requested).toContain("/api/accounts/alpha/threads/t9");
    expect(requested.some((path) => path.includes("/accounts/beta/threads"))).toBe(false);
    expect(requested.some((path) => path.includes("/accounts/beta/sync"))).toBe(false);
  });

  it("retrouve un message absent du fil local après synchro de l'inbox, sans ouvrir un autre message", async () => {
    const older = apiMessage(ALPHA, 1, "<m1@x>", "Ancien");
    const wanted = apiMessage(ALPHA, 9, "<m9@x>", "Cible");
    state.thread = null;
    state.listThreads = [];
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    requested.length = 0;
    state.syncCalls = 0;
    state.syncThread = apiThread([older, wanted]);

    let opened = false;
    await act(async () => {
      opened = await result.current.openNotificationTarget({
        kind: "mail",
        account: ALPHA,
        messageId: "<m9@x>",
        threadId: "t9",
      });
    });

    expect(opened).toBe(true);
    await waitFor(() => expect(result.current.openMail?.subject).toBe("Cible"));
    expect(state.syncCalls).toBe(1);
    expect(requested.some((path) => path.endsWith("/api/accounts/alpha/sync"))).toBe(true);
    expect(requested.some((path) => path.includes("/accounts/beta/threads"))).toBe(false);
    expect(requested.some((path) => path.includes("/accounts/beta/sync"))).toBe(false);
  });

  it("respecte un compte aux mails désactivés sans aucune lecture réseau", async () => {
    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({
        perimeters: { [BETA]: { mails: false, calendar: true, contacts: true } },
      }),
    );
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    requested.length = 0;

    let opened = true;
    await act(async () => {
      opened = await result.current.openNotificationTarget({
        kind: "mail",
        account: BETA,
        messageId: "<m9@x>",
        threadId: "t9",
      });
    });

    expect(opened).toBe(false);
    expect(result.current.openMail).toBeNull();
    expect(requested.some((path) => path.includes("/accounts/beta/"))).toBe(false);
  });

  it("refuse un compte inconnu et une réponse de fil d'un autre compte", async () => {
    state.thread = apiThread(
      [apiMessage(BETA, 9, "<m9@x>", "Autre compte")],
      ALPHA,
    );
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    requested.length = 0;

    let unknown = true;
    let crossed = true;
    await act(async () => {
      unknown = await result.current.openNotificationTarget({
        kind: "mail",
        account: "inconnu",
        messageId: "<m9@x>",
      });
      crossed = await result.current.openNotificationTarget({
        kind: "mail",
        account: ALPHA,
        messageId: "<m9@x>",
        threadId: "t9",
      });
    });

    expect(unknown).toBe(false);
    expect(crossed).toBe(false);
    expect(result.current.openMail).toBeNull();
    expect(requested.some((path) => path.includes("inconnu"))).toBe(false);
  });

  it("refuse un fil dont l'identité annoncée appartient à un autre compte", async () => {
    state.thread = apiThread(
      [apiMessage(BETA, 9, "<m9@x>", "Autre compte")],
      BETA,
    );
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    requested.length = 0;

    let opened = true;
    await act(async () => {
      opened = await result.current.openNotificationTarget({
        kind: "mail",
        account: ALPHA,
        messageId: "<m9@x>",
        threadId: "t9",
      });
    });

    expect(opened).toBe(false);
    expect(result.current.openMail).toBeNull();
  });

  it("ouvre directement le message SSE sans synchronisation et refuse un UID réattribué", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    state.thread = apiThread([apiMessage(ALPHA, 9, "<nouveau@x>", "Cible SSE")]);
    const target = { kind: "mail", account: ALPHA, folderPath: "INBOX", uid: 9 } as const;
    await act(async () => {
      expect(await result.current.openNotificationTarget({ ...target, messageId: "<ancien@x>" })).toBe(false);
    });
    expect(result.current.openMail).toBeNull();
    const before = state.syncCalls;
    await act(async () => {
      expect(await result.current.openNotificationTarget({ ...target, messageId: "<nouveau@x>" })).toBe(true);
    });
    expect(result.current.openMail?.subject).toBe("Cible SSE");
    expect(state.syncCalls).toBe(before);
  });

  it("relit l'UID après la synchro du bon compte même hors des 200 premiers fils", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    act(() => result.current.setAccount(BETA));
    await waitFor(() => expect(result.current.threadsLoading).toBe(false));
    const wanted = apiMessage(ALPHA, 9, "<m9@x>", "Cible après synchro");
    const message = vi.spyOn(mailApi, "message")
      .mockRejectedValueOnce({ status: 404 })
      .mockResolvedValueOnce(wanted);
    const sync = vi.spyOn(mailApi, "sync");
    await act(async () => {
      expect(await result.current.openNotificationTarget({
        kind: "mail", account: ALPHA, uid: 9, messageId: "<m9@x>",
      })).toBe(true);
    });
    expect(message.mock.calls).toEqual([[ALPHA, "INBOX", 9], [ALPHA, "INBOX", 9]]);
    expect(sync.mock.calls).toEqual([[ALPHA, "INBOX"]]);
    expect(sync.mock.invocationCallOrder[0]).toBeGreaterThan(message.mock.invocationCallOrder[0]);
    expect(sync.mock.invocationCallOrder[0]).toBeLessThan(message.mock.invocationCallOrder[1]);
    expect(result.current.account).toBe(ALPHA);
    expect(result.current.folder).toBe("inbox");
    expect(result.current.openMail?.subject).toBe(wanted.subject);
  });

  it("retente le fil tardif sans choisir le primaire voisin ni répéter la synchro", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    const other = apiMessage(ALPHA, 1, "<m1@x>", "Autre");
    const wanted = apiMessage(ALPHA, 9, "<m9@x>", "Tardif");
    vi.spyOn(mailApi, "thread")
      .mockResolvedValueOnce(apiThread([other]))
      .mockResolvedValueOnce(apiThread([other]))
      .mockResolvedValue(apiThread([wanted, other]));
    const sync = vi.spyOn(mailApi, "sync");
    await act(async () => {
      expect(await result.current.openNotificationTarget({
        kind: "mail", account: ALPHA, threadId: "t9", messageId: "<m9@x>",
      })).toBe(true);
    });
    expect(sync.mock.calls).toEqual([[ALPHA, "INBOX"]]);
    expect(result.current.openMail?.subject).toBe("Tardif");
    expect(result.current.messageOpenSeq).toBe(1);
  });

  it("ne substitue pas le primaire d'un fil à un UID manquant", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    state.thread = apiThread([apiMessage(ALPHA, 1, null, "Autre")]);
    state.listThreads = [state.thread];
    await act(async () => {
      expect(await result.current.openNotificationTarget({
        kind: "mail", account: ALPHA, threadId: "t9", uid: 9,
      })).toBe(false);
    });
    expect(result.current.openMail).toBeNull();
    expect(result.current.account).toBe(ALPHA);
    expect(result.current.mails[0]?.subject).toBe("Autre");
  });

  it("arrête les lectures et le repli si l'UID est refusé après synchro", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    const before = result.current.account;
    const message = vi.spyOn(mailApi, "message")
      .mockRejectedValueOnce({ status: 404 })
      .mockRejectedValueOnce({ status: 403 });
    const threads = vi.spyOn(mailApi, "threads");
    await act(async () => {
      expect(await result.current.openNotificationTarget({ kind: "mail", account: BETA, uid: 9 })).toBe(false);
    });
    expect(message).toHaveBeenCalledTimes(2);
    expect(threads).not.toHaveBeenCalledWith(BETA, "INBOX", 200, 0);
    expect(result.current.account).toBe(before);
    expect(result.current.openMail).toBeNull();
  });

  it("annule la cible pendant la synchro sans changer de compte", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    const before = result.current.account;
    const controller = new AbortController();
    vi.spyOn(mailApi, "sync").mockImplementationOnce(async () => {
      controller.abort();
      return { reports: [] };
    });
    const threads = vi.spyOn(mailApi, "threads");
    await act(async () => {
      expect(await result.current.openNotificationTarget({
        kind: "mail", account: BETA, messageId: "<m9@x>",
      }, controller.signal)).toBe(false);
    });
    expect(controller.signal.aborted).toBe(true);
    expect(threads).not.toHaveBeenCalledWith(BETA, "INBOX", 200, 0);
    expect(result.current.account).toBe(before);
    expect(result.current.openMail).toBeNull();
  });

  it("retrouve un message non caché par le localisateur INBOX uid validé", async () => {
    const wanted = apiMessage(ALPHA, 9, null, "Sans message_id");
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    requested.length = 0;
    state.syncThread = apiThread([wanted]);

    let opened = false;
    await act(async () => {
      opened = await result.current.openNotificationTarget({
        kind: "mail",
        account: ALPHA,
        folderPath: "INBOX",
        uid: 9,
      });
    });

    expect(opened).toBe(true);
    await waitFor(() => expect(result.current.openMail?.source?.uid).toBe(9));
    expect(result.current.openMail?.subject).toBe("Sans message_id");
  });

  it("recharge la liste après avoir récupéré un mail absent du cache", async () => {
    const wanted = apiMessage(ALPHA, 9, "<m9@x>", "Cible");
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    requested.length = 0;
    state.thread = apiThread([wanted]);

    await act(async () => {
      await result.current.openNotificationTarget({
        kind: "mail",
        account: ALPHA,
        messageId: "<m9@x>",
        threadId: "t9",
      });
    });

    await waitFor(() =>
      expect(requested.filter((path) => path.endsWith("/folders/INBOX/threads")).length).toBeGreaterThan(0),
    );
  });

  it("n'insiste pas après un refus d'authentification du fil", async () => {
    state.threadStatus = 401;
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    await waitFor(() => expect(result.current.threadsLoading).toBe(false));
    await new Promise((resolve) => setTimeout(resolve, 20));
    requested.length = 0;

    let opened = true;
    await act(async () => {
      opened = await result.current.openNotificationTarget({
        kind: "mail",
        account: ALPHA,
        messageId: "<m9@x>",
        threadId: "t9",
      });
    });

    expect(opened).toBe(false);
    expect(requested).toContain("/api/accounts/alpha/threads/t9");
    expect(requested.some((path) => path.endsWith("/api/accounts/alpha/sync"))).toBe(false);
    expect(requested.some((path) => path.endsWith("/folders/INBOX/threads"))).toBe(false);
  });
});
