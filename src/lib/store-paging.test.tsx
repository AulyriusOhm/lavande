import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInboxPaging } from "@/lib/use-inbox-paging";
import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { mailApi, type ApiAccount, type ApiFolder, type ApiMessage, type ApiThread } from "@/lib/api";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

const ALPHA = "alpha";
const FIRST_PAGE = 50;
const SECOND_PAGE = 3;

const apiAccount = (): ApiAccount => ({
  id: ALPHA,
  label: ALPHA,
  email: `${ALPHA}@test.fr`,
  username: `${ALPHA}@test.fr`,
  imap: { host: `imap.${ALPHA}.test`, port: 993, encryption: "tls" },
  smtp: { host: `smtp.${ALPHA}.test`, port: 465, encryption: "tls" },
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

const apiMessage = (uid: number): ApiMessage => ({
  account_id: ALPHA,
  folder_path: "INBOX",
  uid,
  uidvalidity: 1,
  thread_id: `t-${uid}`,
  message_id: `<${uid}@test.fr>`,
  in_reply_to: null,
  references: [],
  from: { name: "Camille", email: "camille@test.fr" },
  to: [{ name: null, email: `${ALPHA}@test.fr` }],
  cc: [],
  subject: `Sujet ${uid}`,
  date: "2026-01-05T10:00:00Z",
  flags: { unread: false, starred: false, answered: false },
  size: 512,
  pgp: "none",
  preview: `Aperçu ${uid}`,
  body_text: `Corps ${uid}`,
  body_html: null,
  attachments: [],
});

const apiThread = (uid: number): ApiThread => {
  const primary = apiMessage(uid);
  return {
    id: primary.thread_id,
    account_id: ALPHA,
    messages: [primary],
    primary,
    count: 1,
    unread: 0,
    starred: false,
    encrypted: 0,
    attachments: 0,
    participants: [primary.from.email],
    subject: primary.subject,
    preview: primary.preview,
  };
};

const THREADS = Array.from({ length: FIRST_PAGE + SECOND_PAGE }, (_, index) => apiThread(index + 1));

const reply = (body: unknown, status = 200) =>
  ({ ok: status < 300, status, statusText: "", json: async () => body }) as unknown as Response;

function mockBackend(threads = THREADS) {
  const offsets: number[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname, searchParams } = new URL(String(input), "http://localhost");
    const path = decodeURIComponent(pathname);
    if (path.endsWith("/api/accounts")) return reply([apiAccount()]);
    const match = path.match(/\/api\/accounts\/([^/]+)\/folders(?:\/([^/]+)\/threads)?$/);
    if (!match) throw new Error(`requête inattendue : ${path}`);
    const [, , folderPath] = match;
    if (folderPath === undefined) return reply([apiFolder()]);
    const limit = Number(searchParams.get("limit"));
    const offset = Number(searchParams.get("offset"));
    offsets.push(offset);
    return reply(threads.slice(offset, offset + limit));
  });
  return offsets;
}

function mount(list: HTMLDivElement | null = null) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PrefsProvider>
      <PlanningProvider storage={createMemoryStorage()}>
        <MailStoreProvider>{children}</MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>
  );
  const container = { current: list };
  const hook = renderHook(() => {
    const store = useMailStore();
    useInboxPaging(container, store.hasMore && !store.threadsLoading, store.loadMore);
    return store;
  }, { wrapper });
  const waitForPage = (size: number) => waitFor(() => {
    expect(hook.result.current.mails).toHaveLength(size);
    expect(hook.result.current.threadsLoading).toBe(false);
  });
  return { result: hook.result, waitForPage };
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("EventSource", undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("pagination des fils en mode api", () => {
  it("charge la première page puis la suivante", async () => {
    const offsets = mockBackend();
    const { result, waitForPage } = mount();

    await waitForPage(FIRST_PAGE);
    expect(result.current.pages).toBe(1);
    expect(result.current.hasMore).toBe(true);

    act(() => result.current.loadMore());

    await waitForPage(FIRST_PAGE + SECOND_PAGE);
    expect(result.current.hasMore).toBe(false);
    expect(offsets).toEqual([0, 0, FIRST_PAGE]);
  });

  it("précharge une seule page par approche du bas et s'arrête à la fin", async () => {
    const offsets = mockBackend(Array.from({ length: 103 }, (_, i) => apiThread(i + 1)));
    const list = document.createElement("div");
    Object.defineProperties(list, { clientHeight: { value: 500 }, scrollHeight: { value: 4000 } });
    const scroll = (scrollTop: number) => fireEvent.scroll(list, { target: { scrollTop } });
    const { result, waitForPage } = mount(list);
    await waitForPage(50);
    scroll(2999);
    expect(result.current.pages).toBe(1);
    act(() => {
      scroll(3000);
      scroll(3100);
    });
    await waitForPage(100);
    scroll(3050);
    expect(result.current.pages).toBe(2);
    scroll(3200);
    await waitForPage(103);
    scroll(3300);
    expect(result.current.hasMore).toBe(false);
    expect(offsets).toEqual([0, 0, 50, 100]);
  });

  it("ne duplique pas un fil à la frontière de deux pages", async () => {
    mockBackend([...THREADS.slice(0, FIRST_PAGE), ...THREADS.slice(FIRST_PAGE - 1)]);
    const { result, waitForPage } = mount();
    await waitForPage(FIRST_PAGE);
    act(() => result.current.loadMore());
    await waitForPage(THREADS.length);
    expect(result.current.hasMore).toBe(false);
    const ids = result.current.mails.map((mail) => mail.id);
    expect(ids).toHaveLength(THREADS.length);
    expect(new Set(ids).size).toBe(THREADS.length);
  });

  it("ne recharge pas la deuxième page quand la détection Zimbra se termine", async () => {
    let finishProbe!: () => void;
    const probe = new Promise<void>((resolve) => { finishProbe = resolve; });
    vi.spyOn(mailApi, "zimbraInfo").mockReturnValue(probe);
    const offsets = mockBackend();
    const { result, waitForPage } = mount();
    await waitForPage(FIRST_PAGE);
    act(() => result.current.loadMore());
    await waitForPage(THREADS.length);

    await act(async () => finishProbe());
    expect(result.current.accounts[0].zimbra).toBe(true);
    expect(offsets.filter((offset) => offset === FIRST_PAGE)).toHaveLength(1);
    expect(result.current.mails).toHaveLength(THREADS.length);
  });

  it("ne recharge pas les pages déjà affichées sur 500 fils", async () => {
    const offsets = mockBackend(Array.from({ length: 500 }, (_, i) => apiThread(i + 1)));
    const { result, waitForPage } = mount();
    for (let page = 1; page <= 10; page++) {
      await waitForPage(page * FIRST_PAGE);
      if (page < 10) act(() => result.current.loadMore());
    }
    expect(offsets).toEqual([0, 0, 50, 100, 150, 200, 250, 300, 350, 400, 450]);
  });
});
