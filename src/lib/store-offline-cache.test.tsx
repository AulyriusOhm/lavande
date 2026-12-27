import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearListCache, setOfflineBodiesEnabled } from "@/lib/offline-cache";
import { mailApi } from "@/lib/api";
import { discardOutbox, OUTBOX_STORAGE_KEY, pendingCount } from "@/lib/outbox";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider, usePrefs } from "@/lib/prefs";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

const accounts = ["alpha", "beta", "gamma"];

function mockBackend(unavailable: string[] = [], pending?: Promise<void>) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), "http://localhost");
    if (pathname === "/api/accounts") {
      return Response.json(accounts.map((id) => ({
        id, label: id, email: `${id}@test.fr`, folders: 1,
        imap: { host: "imap.test.fr", port: 993, encryption: "tls" },
      })));
    }
    const match = /\/api\/accounts\/([^/]+)\/folders(\/INBOX\/threads)?$/.exec(pathname);
    if (!match) return Response.json([]);
    const [, id, threads] = match;
    if (!threads) {
      return Response.json([{ account_id: id, path: "INBOX", name: "INBOX", role: "inbox" }]);
    }
    await pending;
    if (unavailable.includes(id)) return Response.json({ error: "indisponible" }, { status: 503 });
    const message = {
      account_id: id, folder_path: "INBOX", uid: 1, uidvalidity: 1, thread_id: id,
      from: { email: `${id}@test.fr` }, to: [], cc: [], subject: id, preview: id,
      flags: { unread: false, starred: false, answered: false }, attachments: [],
    };
    return Response.json([{ id, primary: message, messages: [message] }]);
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
  const { result, unmount } = renderHook(() => ({ store: useMailStore(), prefs: usePrefs() }), { wrapper });
  return { result, unmount, listed: () => result.current.store.mails.map((mail) => mail.account) };
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("EventSource", undefined);
  mockBackend();
});

afterEach(() => {
  discardOutbox();
  vi.restoreAllMocks();
  clearListCache();
  vi.unstubAllGlobals();
});

it("redémarre sans serveur, ouvre un corps déjà lu, isole les comptes et rejoue à la reconnexion", async () => {
  setOfflineBodiesEnabled(true);
  const online = mount();
  await waitFor(() => expect(online.listed()).toEqual(accounts));
  const message = vi.spyOn(mailApi, "message").mockResolvedValue({
    account_id: "alpha", folder_path: "INBOX", uid: 1, uidvalidity: 1, thread_id: "alpha",
    from: { name: null, email: "alpha@test.fr" }, to: [], cc: [], subject: "alpha", preview: "alpha",
    message_id: null, in_reply_to: null, references: [], date: null, size: 128, pgp: "none", body_html: null,
    body_text: "Texte complet privé", flags: { unread: false, starred: false, answered: false }, attachments: [],
  });
  act(() => online.result.current.store.openMessage(online.result.current.store.mails[0]));
  await waitFor(() => expect(online.result.current.store.openMail?.body).toEqual(["Texte complet privé"]));
  online.unmount();

  vi.stubGlobal("fetch", async () => { throw new TypeError("réseau coupé"); });
  const flags = vi.spyOn(mailApi, "setFlags").mockResolvedValue(undefined);
  const offline = mount();
  await waitFor(() => expect(offline.result.current.store.offlineAt).toBeTypeOf("number"));
  expect(offline.result.current.store.phase).toBe("offline");
  expect(offline.result.current.store.mails.map((m) => m.body)).toEqual([["Texte complet privé"], [], []]);
  act(() => offline.result.current.store.setAccount("alpha"));
  await waitFor(() => expect(offline.listed()).toEqual(["alpha"]));
  act(() => offline.result.current.store.openMessage(offline.result.current.store.mails[0]));
  expect(offline.result.current.store.openMail?.body).toEqual(["Texte complet privé"]);
  expect(message).toHaveBeenCalledOnce();
  await act(async () => {
    const found = await offline.result.current.store.searchMails("privé");
    expect(found.map((m) => m.account)).toEqual(["alpha"]);
  });
  act(() => offline.result.current.store.toggleStar(offline.result.current.store.mails[0]));
  await waitFor(() => expect(pendingCount()).toBe(1));
  expect(flags).not.toHaveBeenCalled();
  expect(JSON.parse(localStorage.getItem(OUTBOX_STORAGE_KEY)!)).toMatchObject([{ accountId: "alpha", kind: "flags" }]);
  offline.unmount();

  const restored = mount();
  await waitFor(() => expect(restored.listed()).toEqual(accounts));
  expect(restored.result.current.store.mails.map((m) => m.starred)).toEqual([true, false, false]);
  mockBackend();
  act(() => { window.dispatchEvent(new Event("online")); });
  await waitFor(() => expect(pendingCount()).toBe(0));
  expect(flags.mock.calls).toEqual([["alpha", { folder_path: "INBOX", uidvalidity: 1, uid: 1, unread: false, starred: true }]]);
  expect(restored.result.current.store.phase).toBe("ready");
});

it("ne restaure pas l’ancien propriétaire si le compte a changé avant une panne des dossiers", async () => {
  const online = mount();
  await waitFor(() => expect(online.listed()).toEqual(accounts));
  online.unmount();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    if (!String(input).endsWith("/api/accounts")) throw new TypeError("réseau coupé");
    return Response.json(accounts.map((id) => ({
      id, label: id, email: `${id}@nouveau.fr`, folders: 1,
      imap: { host: "imap.test.fr", port: 993, encryption: "tls" },
    })));
  });
  const changed = mount();
  await waitFor(() => expect(changed.result.current.store.phase).toBe("offline"));
  expect(changed.listed()).toEqual([]);
  expect(localStorage.getItem("lavande.mailbox.v1")).toBeNull();
});

it("prévient du risque de perte à la fermeture si la file ne tient pas dans le stockage local", async () => {
  const view = mount();
  await waitFor(() => expect(view.listed()).toEqual(accounts));
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const save = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === OUTBOX_STORAGE_KEY) throw new DOMException("Quota", "QuotaExceededError");
    save.call(this, key, value);
  });
  act(() => view.result.current.store.toggleStar(view.result.current.store.mails[0]));
  await waitFor(() => expect(view.result.current.store.notices.at(-1)?.message).toContain("perdues à la fermeture"));
  expect(pendingCount()).toBe(1);
  expect(localStorage.getItem(OUTBOX_STORAGE_KEY)).toBeNull();
});

it("ne restaure rien sur refus d’authentification", async () => {
  const online = mount();
  await waitFor(() => expect(online.listed()).toEqual(accounts));
  online.unmount();
  vi.stubGlobal("fetch", async () => Response.json({ kind: "auth", error: "refusé" }, { status: 401 }));
  const refused = mount();
  await waitFor(() => expect(refused.result.current.store.phase).toBe("offline"));
  expect(refused.listed()).toEqual([]);
  expect(refused.result.current.store.accounts).toEqual([]);
  refused.unmount();
  vi.stubGlobal("fetch", async () => { throw new TypeError("réseau coupé"); });
  const offline = mount();
  await waitFor(() => expect(offline.result.current.store.phase).toBe("offline"));
  expect(offline.result.current.store.accounts).toEqual([]);
  expect(offline.listed()).toEqual([]);
});

it("affiche le résultat partiel sans remplacer la dernière liste complète hors ligne", async () => {
  const online = mount();
  await waitFor(() => expect(online.listed()).toEqual(accounts));

  mockBackend(["beta"]);
  act(() => online.result.current.store.refreshInbox());
  await waitFor(() => expect(online.listed()).toEqual(["alpha", "gamma"]));
  expect(online.result.current.store.offlineAt).toBeNull();
  online.unmount();

  mockBackend(accounts);
  const offline = mount();
  await waitFor(() => expect(offline.result.current.store.offlineAt).toBeTypeOf("number"));
  expect(offline.listed()).toEqual(accounts);
});

it("écarte le compte désactivé dès la prélecture puis au repli hors ligne", async () => {
  const online = mount();
  await waitFor(() => expect(online.listed()).toEqual(accounts));

  let release!: () => void;
  mockBackend(accounts, new Promise<void>((resolve) => { release = resolve; }));
  act(() => online.result.current.prefs.setAccountPerimeter("beta", { mails: false }));
  expect(online.listed()).toEqual(["alpha", "gamma"]);
  online.unmount();

  const offline = mount();
  await waitFor(() => expect(offline.result.current.store.threadsLoading).toBe(true));
  expect(offline.listed()).toEqual(["alpha", "gamma"]);

  release();
  await waitFor(() => expect(offline.result.current.store.offlineAt).toBeTypeOf("number"));
  expect(offline.listed()).toEqual(["alpha", "gamma"]);
});
