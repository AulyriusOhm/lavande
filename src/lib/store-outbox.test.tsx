import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { BackendBanner } from "@/components/backend-status";

import type { ApiAccount, ApiFolder, ApiFolderRole, ApiMessage, ApiThread } from "@/lib/api";
import { ApiError, mailApi } from "@/lib/api";
import { discardOutbox, pendingCount } from "@/lib/outbox";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

const ALPHA = "alpha";
const INBOX = "INBOX";
const ARCHIVE = "Archive";

const apiAccount = (id: string): ApiAccount => ({
  id,
  label: id,
  email: `${id}@test.fr`,
  username: `${id}@test.fr`,
  imap: { host: `imap.${id}.test`, port: 993, encryption: "tls" },
  smtp: { host: `smtp.${id}.test`, port: 465, encryption: "tls" },
  folders: 2,
});

const apiFolder = (path: string, role: ApiFolderRole): ApiFolder => ({
  account_id: ALPHA,
  path,
  name: path,
  role,
  uidvalidity: 1,
  uidnext: 2,
  last_sync_at: null,
});

const apiMessage = (uid: number): ApiMessage => ({
  account_id: ALPHA,
  folder_path: INBOX,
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
  flags: { unread: true, starred: false, answered: false },
  size: 512,
  pgp: "none",
  preview: `Aperçu ${uid}`,
  body_text: `Corps ${uid}`,
  body_html: null,
  attachments: [],
});

const apiThread = (message: ApiMessage): ApiThread => ({
  id: message.thread_id,
  account_id: message.account_id,
  messages: [message],
  primary: message,
  count: 1,
  unread: message.flags.unread ? 1 : 0,
  starred: message.flags.starred,
  encrypted: 0,
  attachments: 0,
  participants: [message.from.email],
  subject: message.subject,
  preview: message.preview,
});

const reply = (body: unknown, status = 200) =>
  ({
    ok: status < 400,
    status,
    statusText: "",
    json: async () => body,
  }) as unknown as Response;

type Options = { folderRoles?: ApiFolderRole[]; failThreads?: boolean };

function mockBackend(options: Options = {}) {
  const roles = options.folderRoles ?? ["inbox", "archive"];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), "http://localhost");
    const path = decodeURIComponent(pathname);
    if (path === "/api/accounts") return reply([apiAccount(ALPHA)]);
    if (path.endsWith("/folder-counts")) return reply([{ path: INBOX, total: 2, unread: 2 }]);
    if (path.endsWith("/sync")) return reply({ reports: [] });
    if (path.endsWith("/search")) return reply([]);
    const threads = /\/api\/accounts\/([^/]+)\/folders\/([^/]+)\/threads$/.exec(path);
    if (threads) {
      if (options.failThreads) return reply({ error: "réseau coupé", kind: "network" }, 503);
      if (threads[2] !== INBOX) return reply([]);
      return reply([apiThread(apiMessage(1)), apiThread(apiMessage(2))]);
    }
    const folders = /\/api\/accounts\/([^/]+)\/folders$/.exec(path);
    if (folders) {
      return reply(
        roles.map((role) => apiFolder(role === "archive" ? ARCHIVE : INBOX, role)),
      );
    }
    return reply([]);
  });
}

function mount(banner?: "desktop" | "mobile") {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PrefsProvider>
      <PlanningProvider storage={createMemoryStorage()}>
        <MailStoreProvider>
          {banner && <BackendBanner variant={banner} />}
          {children}
        </MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>
  );
  return renderHook(() => useMailStore(), { wrapper });
}

beforeEach(() => {
  window.localStorage.clear();
  discardOutbox();
  vi.stubEnv("VITE_MAIL_BACKEND", "api");
  vi.stubGlobal("EventSource", undefined);
});

afterEach(() => {
  discardOutbox();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("mutation optimiste · outbox", () => {
  it("garde le mail déplacé quand le réseau refuse et laisse l'outbox le rejouer", async () => {
    mockBackend();
    const move = vi.spyOn(mailApi, "move").mockRejectedValue(new Error("réseau coupé"));
    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(2));
    expect(result.current.folderStats("inbox").total).toBe(2);

    const mail = result.current.mails[0];
    act(() => result.current.mailAction("archive", mail));

    expect(result.current.mails.some((entry) => entry.id === mail.id)).toBe(false);
    await waitFor(() => expect(result.current.notices.at(-1)?.message).toBe("En attente de synchronisation"));
    expect(move).toHaveBeenCalledTimes(1);
    expect(pendingCount()).toBe(1);
    expect(result.current.mails).toHaveLength(1);
    expect(result.current.folderStats("inbox").total).toBe(1);
    expect(result.current.folderStats("archive").total).toBe(1);
  });

  it("applique le déplacement et prévient quand le serveur accepte", async () => {
    mockBackend();
    const move = vi.spyOn(mailApi, "move").mockResolvedValue(undefined);
    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(2));

    act(() => result.current.mailAction("archive", result.current.mails[0]));

    expect(result.current.mails).toHaveLength(1);
    await waitFor(() => expect(result.current.notices.at(-1)?.message).toBe("Message archivé"));
    expect(move).toHaveBeenCalledWith(ALPHA, { from_path: INBOX, uidvalidity: 1, uid: 1, to_path: ARCHIVE });
    expect(pendingCount()).toBe(0);
  });

  it("range un mail dans un dossier quelconque puis le met en attente si le réseau tombe", async () => {
    mockBackend();
    const move = vi.spyOn(mailApi, "move").mockRejectedValue(new Error("réseau coupé"));
    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(2));

    const mail = result.current.mails[0];
    act(() => result.current.moveToFolder(mail, "Perso"));

    expect(result.current.mails.some((entry) => entry.id === mail.id)).toBe(false);
    await waitFor(() => expect(pendingCount()).toBe(1));
    expect(move).toHaveBeenCalledWith(ALPHA, { from_path: INBOX, uidvalidity: 1, uid: 1, to_path: "Perso" });
  });

  it("ne transfère pas une étoile vers la nouvelle génération du même UID", async () => {
    mockBackend();
    const flags = vi.spyOn(mailApi, "setFlags").mockResolvedValue(undefined);
    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(2));
    const mail = result.current.mails[0];
    const old = { ...mail, source: { ...mail.source!, uidValidity: 44 }, unread: false };
    act(() => result.current.openMessage(old));
    act(() => result.current.toggleStar(old));
    expect(result.current.mails[0].starred).toBe(false);
    expect(flags.mock.calls[0][1].uidvalidity).toBe(44);
  });

  it("actualise sans rejouer un déplacement refusé pour UIDVALIDITY obsolète", async () => {
    mockBackend();
    const move = vi.spyOn(mailApi, "move").mockRejectedValue(new ApiError("Dossier recréé", "uidvalidity", 409));
    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(2));
    act(() => result.current.mailAction("archive", result.current.mails[0]));
    await waitFor(() => expect(result.current.notices.at(-1)?.message).toContain("dossier a changé"));
    expect(move).toHaveBeenCalledTimes(1);
    expect(pendingCount()).toBe(0);
    await waitFor(() => expect(result.current.mails).toHaveLength(2));
  });

  it("ne réinsère pas une ancienne opération après changement de connexion", async () => {
    mockBackend();
    let reject!: () => void;
    vi.spyOn(mailApi, "move").mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(2));
    act(() => result.current.mailAction("archive", result.current.mails[0]));
    discardOutbox();
    await act(async () => reject());
    expect(pendingCount()).toBe(0);
  });

  it("une réponse tardive ne rejoue pas une étoile déjà retirée", async () => {
    mockBackend();
    let reject!: () => void;
    const flags = vi.spyOn(mailApi, "setFlags").mockResolvedValue(undefined)
      .mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(2));
    const id = result.current.mails[0].id;
    act(() => result.current.toggleStar(id));
    act(() => result.current.toggleStar(id));
    await act(async () => reject());
    await waitFor(() => expect(pendingCount()).toBe(0), { timeout: 3_000 });
    expect(flags.mock.calls.at(-1)?.[1].starred).toBe(false);
  });

  it("garde l'étoile cochée quand le réseau refuse le drapeau", async () => {
    mockBackend();
    const setFlags = vi.spyOn(mailApi, "setFlags").mockRejectedValue(new Error("réseau coupé"));
    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(2));

    const mail = result.current.mails[0];
    act(() => result.current.toggleStar(mail.id));

    expect(result.current.mails[0].starred).toBe(true);
    await waitFor(() => expect(pendingCount()).toBe(1));
    expect(setFlags).toHaveBeenCalledWith(ALPHA, {
      folder_path: INBOX,
      uidvalidity: 1,
      uid: 1,
      unread: true,
      starred: true,
    });
    expect(result.current.mails[0].starred).toBe(true);
  });

  it("garde la notification d'un dossier introuvable et n'enfile rien", async () => {
    mockBackend({ folderRoles: ["inbox"] });
    const move = vi.spyOn(mailApi, "move").mockResolvedValue(undefined);
    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(2));

    const mail = result.current.mails[0];
    act(() => result.current.mailAction("archive", mail));

    expect(result.current.notices.at(-1)?.message).toBe(
      "Dossier « Archives » introuvable sur ce compte.",
    );
    expect(result.current.mails).toHaveLength(2);
    expect(move).not.toHaveBeenCalled();
    expect(pendingCount()).toBe(0);
  });
});

describe("cache de lecture hors-ligne", () => {
  it.each(["desktop", "mobile"] as const)("indique la copie locale et réessaie depuis le bandeau %s", async (variant) => {
    mockBackend();
    const online = mount();
    await waitFor(() => expect(online.result.current.mails).toHaveLength(2));
    expect(online.result.current.offlineAt).toBeNull();
    online.unmount();

    mockBackend({ failThreads: true });
    const { result } = mount(variant);

    await waitFor(() => {
      expect(result.current.mails).toHaveLength(2);
      expect(typeof result.current.offlineAt).toBe("number");
    });
    expect(result.current.mails[0].subject).toBe("Sujet 1");
    expect(screen.getByRole("status").textContent).toContain("Courrier hors ligne");
    mockBackend();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(result.current.offlineAt).toBeNull());
    expect(screen.queryByRole("status")).toBeNull();
    expect(result.current.mails).toHaveLength(2);
  });

  it("réessaie aussi la connexion aux comptes après un démarrage sans serveur", async () => {
    mockBackend();
    const online = mount();
    await waitFor(() => expect(online.result.current.mails).toHaveLength(2));
    online.unmount();
    vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
    const { result } = mount("mobile");
    await screen.findByText(/Courrier hors ligne/);
    expect(result.current.phase).toBe("offline");
    mockBackend();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(result.current.mails).toHaveLength(2);
  });

  it("prévient sans rien inventer quand aucune liste n'est en cache", async () => {
    mockBackend({ failThreads: true });
    const { result } = mount();

    await waitFor(() => expect(result.current.phase).toBe("ready"));
    await waitFor(() =>
      expect(result.current.notices.at(-1)?.message).toBe("config · réseau coupé"),
    );
    expect(result.current.mails).toHaveLength(0);
    expect(result.current.offlineAt).toBeNull();
  });
});

describe("suppressions rapides en rafale (#97)", () => {
  it("ne fait jamais réapparaître un mail dont la suppression est encore en vol lors d'un rechargement", async () => {
    const serverUids = new Set([1, 2, 3]);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), "http://localhost");
      const path = decodeURIComponent(pathname);
      if (path === "/api/accounts") return reply([apiAccount(ALPHA)]);
      if (path.endsWith("/folder-counts")) {
        return reply([{ path: INBOX, total: serverUids.size, unread: serverUids.size }]);
      }
      if (path.endsWith("/sync")) return reply({ reports: [] });
      if (path.endsWith("/search")) return reply([]);
      const threads = /\/api\/accounts\/([^/]+)\/folders\/([^/]+)\/threads$/.exec(path);
      if (threads) {
        if (threads[2] !== INBOX) return reply([]);
        return reply([...serverUids].map((uid) => apiThread(apiMessage(uid))));
      }
      const folders = /\/api\/accounts\/([^/]+)\/folders$/.exec(path);
      if (folders) {
        return reply([apiFolder(INBOX, "inbox"), apiFolder("Trash", "trash")]);
      }
      return reply([]);
    });

    // Mail 1 termine vite, Mail 2 reste en vol pendant que GET /threads recharge la boîte.
    let resolveMove2!: () => void;
    vi.spyOn(mailApi, "move").mockImplementation((_accountId, payload) => {
      if (payload.uid === 1) {
        serverUids.delete(1);
        return Promise.resolve(undefined);
      }
      return new Promise<void>((resolve) => {
        resolveMove2 = () => {
          serverUids.delete(payload.uid);
          resolve();
        };
      });
    });

    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(3));

    const [mail1, mail2, mail3] = result.current.mails;
    act(() => {
      result.current.mailAction("delete", mail1);
      result.current.mailAction("delete", mail2);
    });

    expect(result.current.mails.map((entry) => entry.id)).toEqual([mail3.id]);

    // Mail 1 a terminé et déclenché un GET /threads qui renvoie encore [2, 3] : Mail 2 ne réapparaît pas.
    await waitFor(() =>
      expect(result.current.notices.at(-1)?.message).toBe("Message déplacé vers la corbeille"),
    );
    expect(result.current.mails.map((entry) => entry.id)).toEqual([mail3.id]);

    // Quand Mail 2 finit à son tour, seul Mail 3 reste.
    act(() => resolveMove2());
    await waitFor(() => expect(serverUids.size).toBe(1));
    expect(result.current.mails.map((entry) => entry.id)).toEqual([mail3.id]);
  });

  it("ne fait pas réapparaître un mail en attente dans l'outbox lors d'un rechargement ultérieur", async () => {
    mockBackend();
    vi.spyOn(mailApi, "move").mockRejectedValue(new Error("réseau coupé"));
    const { result } = mount();
    await waitFor(() => expect(result.current.mails).toHaveLength(2));

    const [mail1, mail2] = result.current.mails;
    act(() => result.current.mailAction("archive", mail1));

    await waitFor(() => expect(pendingCount()).toBe(1));
    expect(result.current.mails.map((entry) => entry.id)).toEqual([mail2.id]);

    // Un rechargement (ex. sync / autre action) renvoie encore [1, 2] côté serveur : mail1 reste masqué.
    await act(async () => {
      await result.current.refreshMailbox();
    });
    expect(result.current.mails.map((entry) => entry.id)).toEqual([mail2.id]);
  });
});
