import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DesktopSearch } from "@/desktop/search";
import type { ApiAccount, ApiFolder, ApiFolderRole, ApiMessage } from "@/lib/api";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { MailStoreProvider } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

vi.stubEnv("VITE_MAIL_BACKEND", "api");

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

const account: ApiAccount = {
  id: ALPHA,
  label: "Perso",
  email: "perso@test.fr",
  username: "perso@test.fr",
  imap: { host: "imap.test.fr", port: 993, encryption: "tls" },
  smtp: { host: "smtp.test.fr", port: 465, encryption: "tls" },
  folders: 2,
};

const folder = (path: string, role: ApiFolderRole): ApiFolder => ({
  account_id: ALPHA,
  path,
  name: path,
  role,
  uidvalidity: 1,
  uidnext: 2,
  last_sync_at: null,
});

const FOLDERS = [folder("INBOX", "inbox"), folder("Projets", "other")];

const message = (uid: number, folderPath = "INBOX"): ApiMessage => ({
  account_id: ALPHA,
  folder_path: folderPath,
  uid,
  uidvalidity: 1,
  thread_id: `t-${uid}`,
  message_id: `<${uid}@test.fr>`,
  in_reply_to: null,
  references: [],
  from: { name: "Camille", email: "camille@test.fr" },
  to: [{ name: null, email: "perso@test.fr" }],
  cc: [],
  subject: `Facture ${uid}`,
  date: "2026-01-05T10:00:00Z",
  flags: { unread: false, starred: false, answered: false },
  size: 512,
  pgp: "none",
  preview: "Aperçu de la facture",
  body_text: "Corps",
  body_html: null,
  attachments: [],
});

const reply = (body: unknown) =>
  ({ ok: true, status: 200, statusText: "", json: async () => body }) as unknown as Response;

let searches: URLSearchParams[] = [];
let answer: (params: URLSearchParams) => ApiMessage[] | Promise<ApiMessage[]> = () => [];
let contacts: unknown[] = [];

function mockBackend() {
  searches = [];
  contacts = [];
  answer = () => [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { pathname, searchParams } = new URL(String(input), "http://localhost");
    const path = decodeURIComponent(pathname);
    if (path.endsWith("/api/accounts")) return reply([account]);
    if (path.endsWith("/sync")) return reply({ reports: [] });
    if (path.endsWith("/folder-counts")) return reply([]);
    if (path.endsWith("/api/contacts")) return reply(contacts);
    if (path.endsWith("/search")) {
      searches.push(searchParams);
      return reply(await answer(searchParams));
    }
    const match = /\/accounts\/([^/]+)\/folders(?:\/([^/]+)\/threads)?$/.exec(path);
    if (!match) throw new Error(`requête inattendue : ${path}`);
    if (match[2] === undefined) return reply(FOLDERS);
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
  return render(<DesktopSearch open onClose={() => {}} />, { wrapper });
}

const input = () => screen.getByLabelText("Rechercher dans tous les comptes");
const status = () => screen.getByRole("status").textContent ?? "";

function type(value: string) {
  fireEvent.change(input(), { target: { value } });
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("palette PC · pagination", () => {
  it("regroupe les conversations sur les deux pages et conserve les filtres", async () => {
    mockBackend();
    answer = (params) =>
      params.get("offset") === null
        ? Array.from({ length: 50 }, (_, index) => message(index + 1))
        : [{ ...message(99), thread_id: "t-1" }, message(100)];
    mount();

    type("facture");
    fireEvent.click(screen.getByRole("button", { name: "Avec fichier" }));
    await waitFor(() => expect(status()).toBe("50 conversations · 50 messages"));

    fireEvent.click(screen.getByRole("button", { name: "Charger plus" }));

    await waitFor(() => expect(status()).toBe("51 conversations · 52 messages"));
    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(51);
    const lastBefore = rows[49].querySelector("button")!;
    expect(document.activeElement).toBe(lastBefore);
    fireEvent.keyDown(lastBefore, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[50].querySelector("button"));
    expect(rows[50].getAttribute("aria-selected")).toBe("true");
    expect(rows[49].querySelectorAll('button[tabindex="0"]')).toHaveLength(0);
    expect(searches[0].get("q")).toBe("facture");
    expect(searches[1].get("offset")).toBe("50");
    expect(searches[1].get("has_attachment")).toBe("true");
    expect(screen.queryByRole("button", { name: "Charger plus" })).toBeNull();
  });
});

describe("palette PC · réponses tardives", () => {
  it("ne réaffiche pas la réponse de la frappe précédente après celle de la nouvelle recherche", async () => {
    mockBackend();
    let release!: (messages: ApiMessage[]) => void;
    const slow = new Promise<ApiMessage[]>((resolve) => { release = resolve; });
    answer = (params) => params.get("q") === "ancienne" ? slow : [message(42)];
    mount();
    type("ancienne");
    await waitFor(() => expect(searches[0]?.get("q")).toBe("ancienne"));
    type("nouvelle");
    await screen.findByText("Facture 42");
    await act(async () => release([message(1)]));
    expect(screen.getByText("Facture 42")).toBeTruthy();
    expect(screen.queryByText("Facture 1")).toBeNull();
    expect(status()).toBe("1 conversation · 1 message");
  });

  it("écarte une page arrivée pendant le délai et n’hérite pas de son bouton de pagination", async () => {
    mockBackend();
    let release!: (messages: ApiMessage[]) => void;
    const slow = new Promise<ApiMessage[]>((resolve) => { release = resolve; });
    answer = (params) => {
      if (params.get("q") === "nouvelle") return [message(99)];
      if (params.has("offset")) return slow;
      return Array.from({ length: 50 }, (_, index) => message(index + 1));
    };
    mount();
    type("ancienne");
    const more = await screen.findByRole("button", { name: "Charger plus" });
    fireEvent.click(more);
    expect(more.hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(searches[1]?.get("offset")).toBe("50"));
    type("nouvelle");
    await act(async () => release([message(51)]));
    expect(screen.queryByRole("grid")).toBeNull();
    expect(more.isConnected).toBe(false);
    expect(status()).toBe("Recherche de « nouvelle »…");
    await screen.findByText("Facture 99");
    expect(screen.queryByRole("button", { name: "Charger plus" })).toBeNull();
    expect(status()).toBe("1 conversation · 1 message");
  });
});

describe("palette PC · contacts du démon", () => {
  it("liste le carnet dans l'état vide", async () => {
    mockBackend();
    contacts = [
      {
        email: "pantaleo.s@grenoble.archi.fr",
        name: "Pantaleo Sanchez",
        received: 4,
        sent: 1,
        last_seen: "2026-11-10T10:00:00Z",
      },
    ];
    mount();

    await waitFor(() => expect(screen.getByText("Pantaleo Sanchez")).toBeTruthy());
    expect(screen.getByText("5 messages")).toBeTruthy();
  });
});

describe("palette PC · étiquette de dossier", () => {
  it("nomme le dossier personnalisé au lieu de « Boîte de réception »", async () => {
    mockBackend();
    answer = () => [message(1, "Projets")];
    mount();

    type("facture");
    await waitFor(() => expect(status()).toBe("1 conversation · 1 message"));

    expect(screen.getByText("Projets")).toBeTruthy();
    expect(screen.queryByText("Boîte de réception")).toBeNull();
  });
});
