import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { mailApi, type ApiAccount, type ApiFolder, type ApiMessage, type ApiThread } from "@/lib/api";
import { PhoneApp } from "@/mobile/phone-app";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider, usePlanning } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";
import { isoDate } from "@/lib/tasks";
import { NOTIFICATION_OPEN_EVENT } from "@/lib/notification-open";

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: () => Promise.resolve({ unregister: async () => {} }),
  getVersion: async () => "0.0.0-test",
}));
vi.mock("@tauri-apps/plugin-process", () => ({
  exit: vi.fn(async () => {}),
  relaunch: vi.fn(async () => {}),
}));

if (!window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) => ({
      media,
      matches: false,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

const ALPHA = "alpha";
const BETA = "beta";

const apiAccount = (id: string): ApiAccount => ({
  id,
  label: id === ALPHA ? "Perso" : "Travail",
  email: `${id}@test.fr`,
  username: `${id}@test.fr`,
  imap: { host: "imap.test", port: 993, encryption: "tls" },
  smtp: { host: "smtp.test", port: 465, encryption: "tls" },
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

const apiMessage = (uid: number, messageId: string, subject: string): ApiMessage => ({
  account_id: ALPHA,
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
  body_text: "Corps du message ciblé",
  body_html: null,
  attachments: [],
});

const thread = (): ApiThread => {
  const messages = [
    apiMessage(1, "<m1@x>", "Ancien message"),
    apiMessage(9, "<m9@x>", "Cible notification"),
  ];
  return {
    id: "t9",
    account_id: ALPHA,
    messages,
    primary: messages[1],
    count: 2,
    unread: 2,
    starred: false,
    encrypted: 0,
    attachments: 0,
    participants: ["marc@test.fr"],
    subject: "Cible notification",
    preview: "Aperçu",
  };
};

const reply = (body: unknown) =>
  ({ ok: true, status: 200, statusText: "", json: async () => body }) as unknown as Response;

const listRequests = { count: 0 };

function mockBackend() {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost");
    const path = decodeURIComponent(pathname);
    const method = init?.method ?? "GET";
    if (path.endsWith("/sync")) return reply({ reports: [] });
    if (method !== "GET") return reply({});
    if (path.endsWith("/api/accounts")) return reply([apiAccount(ALPHA), apiAccount(BETA)]);
    if (path.endsWith("/api/accounts/alpha/folders")) return reply([apiFolder(ALPHA)]);
    if (path.endsWith("/api/accounts/beta/folders")) return reply([apiFolder(BETA)]);
    if (path.endsWith("/zimbra/info")) return reply({});
    if (path.endsWith("/folder-counts")) return reply([]);
    if (/\/api\/accounts\/[^/]+\/threads\/[^/]+$/.test(path)) return reply(thread());
    if (path.endsWith("/folders/INBOX/threads")) {
      listRequests.count += 1;
      return reply([]);
    }
    if (path.endsWith("/ai/decisions")) return reply([]);
    if (path.endsWith("/ai/decision/config")) return reply({ ready: false });
    return reply([]);
  });
}

let pendingPayloads: unknown[] = [];

const widgetTime = new Date(2031, 2, 17, 14, 35).getTime() / 1000;

function CalendarSync() {
  const { setEvents } = usePlanning();
  return <button onClick={() => setEvents([{
    id: "rdv-1", title: "Atelier widget", date: "2031-03-17", start: "14:35", end: "15:35",
  }])}>Synchroniser le rendez-vous</button>;
}

function mount(syncCalendar = false) {
  return render(
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          {syncCalendar && <CalendarSync />}
          <MailStoreProvider>
            <PhoneApp />
          </MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  listRequests.count = 0;
  pendingPayloads = [];
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string) => {
    if (command !== "plugin:lavandebgsync|consume_pending_open") return undefined;
    return pendingPayloads.length > 0 ? pendingPayloads.shift() : { kind: "none" };
  });
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    value: {},
  });
  Element.prototype.scrollTo = function (this: Element) {};
  Element.prototype.scrollIntoView = function (this: Element) {};
  vi.stubEnv("VITE_MAIL_BACKEND", "api");
  vi.stubGlobal("EventSource", undefined);
  mockBackend();
});

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("ouverture depuis une notification Android dans PhoneApp", () => {
  it("ouvre un fil du widget sans Message-ID", async () => {
    pendingPayloads = [{ kind: "mail", account: ALPHA, threadId: "t9" }];
    mount();
    await waitFor(() => expect(document.body.textContent).toContain("Corps du message ciblé"));
  });

  it("ouvre la rédaction puis le jour local de l’agenda à chaud", async () => {
    pendingPayloads = [{ kind: "compose" }];
    mount();
    await screen.findByPlaceholderText("Objet du message");
    pendingPayloads = [{ kind: "agenda", time: widgetTime }];
    window.dispatchEvent(new Event(NOTIFICATION_OPEN_EVENT));
    await waitFor(() => expect(document.querySelector('[aria-current="page"]')?.getAttribute("aria-label")).toBe("Agenda"));
    expect(document.querySelector('button[aria-pressed="true"][aria-label*="mars"]')?.textContent).toContain("17");
    expect(document.body.textContent).toContain("2031");
  });

  it("interprète minuit local demain comme un jour pour l’agenda et la création", async () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(0, 0, 0, 0);
    const time = tomorrow.getTime() / 1000;
    pendingPayloads = [{ kind: "agenda", time }];
    mount();
    await waitFor(() => expect(document.querySelector('[aria-current="page"]')?.getAttribute("aria-label")).toBe("Agenda"));
    expect(document.querySelector('button[aria-pressed="true"][aria-label]')?.textContent).toBe(String(tomorrow.getDate()));
    pendingPayloads = [{ kind: "create", time }];
    window.dispatchEvent(new Event(NOTIFICATION_OPEN_EVENT));
    await screen.findByPlaceholderText("Titre du rendez-vous");
    expect(document.querySelector("#event-date")).toHaveProperty("value", isoDate(tomorrow));
    expect(screen.getByLabelText("Heure de début")).toHaveProperty("value", "10:00");
  });

  it("ouvre la création à l’heure locale du widget", async () => {
    pendingPayloads = [{ kind: "create", time: widgetTime }];
    mount();
    await screen.findByPlaceholderText("Titre du rendez-vous");
    expect(screen.getByLabelText("Heure de début")).toHaveProperty("value", "14:35");
  });

  it("attend le rendez-vous synchronisé avant d’ouvrir son détail", async () => {
    pendingPayloads = [{ kind: "event", id: "rdv-1", time: widgetTime }];
    mount(true);
    await waitFor(() => expect(document.body.textContent).toContain("2031"));
    fireEvent.click(screen.getByText("Synchroniser le rendez-vous"));
    expect((await screen.findByLabelText("Détail du rendez-vous")).textContent).toContain("Atelier widget");
  });

  it("un second toucher change le mois déjà monté et annule le détail en attente", async () => {
    pendingPayloads = [{ kind: "event", id: "rdv-1", time: widgetTime }];
    mount(true);
    await waitFor(() => expect(document.body.textContent).toContain("2031"));
    pendingPayloads = [{ kind: "agenda", time: new Date(2032, 4, 12).getTime() / 1000 }];
    window.dispatchEvent(new Event(NOTIFICATION_OPEN_EVENT));
    await waitFor(() => expect(document.body.textContent).toContain("2032"));
    fireEvent.click(screen.getByText("Synchroniser le rendez-vous"));
    expect(screen.queryByLabelText("Détail du rendez-vous")).toBeNull();
    expect(document.querySelector('button[aria-pressed="true"][aria-label*="mai"]')?.textContent).toBe("12");
  });

  it("ouvre le bon message au lancement à froid, même absent de la liste en cache", async () => {
    pendingPayloads = [
      { kind: "mail", account: ALPHA, messageId: "<m9@x>", threadId: "t9" },
    ];
    mount();

    await waitFor(() => expect(document.body.textContent).toContain("Cible notification"));
    expect(document.body.textContent).toContain("Corps du message ciblé");
    expect(invokeMock).toHaveBeenCalledWith("plugin:lavandebgsync|consume_pending_open");
  });

  it("ouvre le message à chaud quand MainActivity signale une nouvelle cible", async () => {
    mount();
    await waitFor(() => expect(listRequests.count).toBeGreaterThan(0));
    pendingPayloads = [
      { kind: "mail", account: ALPHA, messageId: "<m9@x>", threadId: "t9" },
    ];

    window.dispatchEvent(new Event(NOTIFICATION_OPEN_EVENT));

    await waitFor(() => expect(document.body.textContent).toContain("Corps du message ciblé"));
    expect(document.body.textContent).toContain("Cible notification");
  });

  it("affiche le mail récupéré par UID même si ni sa liste ni son fil ne le contiennent", async () => {
    const message = vi.spyOn(mailApi, "message")
      .mockRejectedValueOnce({ status: 404 })
      .mockResolvedValueOnce(apiMessage(11, "<m11@x>", "Cible isolée"));
    pendingPayloads = [{ kind: "mail", account: ALPHA, messageId: "<m11@x>", uid: 11 }];
    mount();
    await waitFor(() => expect(document.body.textContent).toContain("Cible isolée"));
    expect(document.body.textContent).toContain("Corps du message ciblé");
    expect(document.body.textContent).not.toContain("Cible notification");
    expect(message).toHaveBeenCalledTimes(2);
  });

  it("au toucher depuis un autre compte, revient sur la réception ciblée sans ouvrir le fil étranger", async () => {
    mount();
    const accountButton = await screen.findByLabelText("Changer de compte");
    fireEvent.click(accountButton);
    fireEvent.click(await screen.findByText("alpha@test.fr"));
    await waitFor(() => expect(accountButton.textContent).toContain("Perso"));
    const lists = vi.spyOn(mailApi, "threads");
    pendingPayloads = [{ kind: "mail", account: BETA, threadId: "t9", messageId: "<m9@x>" }];
    window.dispatchEvent(new Event(NOTIFICATION_OPEN_EVENT));
    await waitFor(() => expect(accountButton.textContent).toContain("Travail"));
    expect(lists.mock.calls.some(([id, path, limit]) => id === BETA && path === "INBOX" && limit !== 200)).toBe(true);
    expect(document.body.textContent).not.toContain("Corps du message ciblé");
  });

  it("n'ouvre pas une réponse tardive après un second toucher sur le groupe", async () => {
    let release!: (value: ApiThread) => void;
    const pending = new Promise<ApiThread>((resolve) => { release = resolve; });
    const read = vi.spyOn(mailApi, "thread").mockReturnValueOnce(pending);
    pendingPayloads = [{ kind: "mail", account: ALPHA, threadId: "t9", messageId: "<m9@x>" }];
    mount();
    await waitFor(() => expect(read).toHaveBeenCalledWith(ALPHA, "t9"));
    pendingPayloads = [{ kind: "inbox" }];
    window.dispatchEvent(new Event(NOTIFICATION_OPEN_EVENT));
    await waitFor(() => expect(pendingPayloads).toHaveLength(0));
    await act(async () => release(thread()));
    expect(document.body.textContent).not.toContain("Corps du message ciblé");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("ouvre la boîte de réception rafraîchie pour une notification de groupe", async () => {
    mount();
    await waitFor(() => expect(listRequests.count).toBeGreaterThan(0));
    const before = listRequests.count;

    pendingPayloads = [{ kind: "inbox" }];
    window.dispatchEvent(new Event(NOTIFICATION_OPEN_EVENT));

    await waitFor(() => expect(listRequests.count).toBeGreaterThan(before));
    expect(document.querySelector('[aria-current="page"]')?.getAttribute("aria-label")).toBe("Boîte");
    expect(document.body.textContent).not.toContain("Corps du message ciblé");
  });
});
