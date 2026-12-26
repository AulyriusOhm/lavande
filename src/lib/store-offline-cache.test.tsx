import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearListCache } from "@/lib/offline-cache";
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
  clearListCache();
  vi.unstubAllGlobals();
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
