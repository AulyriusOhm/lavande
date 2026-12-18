import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ApiAccount, ApiFolder, ApiMessage, ApiThread } from "@/lib/api";
import { mailApi } from "@/lib/api";
import { clearForwardAttachmentCache } from "@/lib/forward-attachments";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

vi.stubEnv("VITE_MAIL_BACKEND", "api");

const ACCOUNT: ApiAccount = {
  id: "perso",
  label: "Perso",
  email: "roman@lavande.mail",
  username: "roman@lavande.mail",
  imap: { host: "imap.lavande.mail", port: 993, encryption: "tls" },
  smtp: { host: "smtp.lavande.mail", port: 465, encryption: "tls" },
  folders: 2,
};

const FOLDERS: ApiFolder[] = [
  {
    account_id: "perso",
    path: "INBOX",
    name: "INBOX",
    role: "inbox",
    uidvalidity: 1,
    uidnext: 10,
    last_sync_at: null,
  },
  {
    account_id: "perso",
    path: "Sent",
    name: "Sent",
    role: "sent",
    uidvalidity: 1,
    uidnext: 10,
    last_sync_at: null,
  },
];

const MSG_OLD_UNFETCHED: ApiMessage = {
  account_id: "perso",
  folder_path: "INBOX",
  uid: 1,
  uidvalidity: 1,
  thread_id: "t-projet",
  message_id: "<m1@test>",
  in_reply_to: null,
  references: [],
  from: { name: "Camille", email: "camille@test.fr" },
  to: [{ name: null, email: "roman@lavande.mail" }],
  cc: [],
  subject: "Projet phase 2",
  date: "2026-11-10T09:00:00Z",
  flags: { unread: false, starred: false, answered: true },
  size: 1000,
  pgp: "none",
  preview: "Voici le devis initial",
  body_text: null,
  body_html: null,
  attachments: [],
};

const MSG_OLD_FETCHED: ApiMessage = {
  ...MSG_OLD_UNFETCHED,
  body_text: "Voici le devis initial",
  attachments: [{ filename: "devis-initial.pdf", mime: "application/pdf", size: 6, inline: false }],
};

const MSG_TARGET: ApiMessage = {
  account_id: "perso",
  folder_path: "INBOX",
  uid: 2,
  uidvalidity: 1,
  thread_id: "t-projet",
  message_id: "<m2@test>",
  in_reply_to: "<m1@test>",
  references: ["<m1@test>"],
  from: { name: "Marc", email: "marc@test.fr" },
  to: [{ name: null, email: "roman@lavande.mail" }],
  cc: [],
  subject: "Re: Projet phase 2",
  date: "2026-11-10T10:30:00Z",
  flags: { unread: false, starred: false, answered: false },
  size: 1200,
  pgp: "none",
  preview: "Avenant signé en pièce jointe",
  body_text: "Avenant signé en pièce jointe",
  body_html: null,
  attachments: [
    { filename: "sig.png", mime: "image/png", size: 100, inline: true },
    { filename: "avenant.pdf", mime: "application/pdf", size: 5, inline: false },
  ],
};

const THREAD: ApiThread = {
  id: "t-projet",
  account_id: "perso",
  messages: [MSG_OLD_UNFETCHED, MSG_TARGET],
  primary: MSG_TARGET,
  count: 2,
  unread: 0,
  starred: false,
  encrypted: 0,
  attachments: 2,
  participants: ["camille@test.fr", "marc@test.fr"],
  subject: "Re: Projet phase 2",
  preview: MSG_TARGET.preview,
};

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
  clearForwardAttachmentCache();
  vi.spyOn(mailApi, "health").mockResolvedValue({ status: "ok", version: "0.9.0" });
  vi.spyOn(mailApi, "accounts").mockResolvedValue([ACCOUNT]);
  vi.spyOn(mailApi, "folders").mockResolvedValue(FOLDERS);
  vi.spyOn(mailApi, "zimbraInfo").mockRejectedValue(new Error("not zimbra"));
  vi.spyOn(mailApi, "threads").mockResolvedValue([THREAD]);
  vi.spyOn(mailApi, "folderCounts").mockResolvedValue([
    { path: "INBOX", total: 2, unread: 0 },
    { path: "Sent", total: 0, unread: 0 },
  ]);
  vi.spyOn(mailApi, "decisionConfig").mockRejectedValue(new Error("off"));
  vi.spyOn(mailApi, "thread").mockResolvedValue(THREAD);
  vi.spyOn(mailApi, "message").mockImplementation(async (_account, _folder, uid) =>
    uid === 1 ? MSG_OLD_FETCHED : MSG_TARGET,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("forwardMail en mode API", () => {
  it("joint automatiquement les PJ du mail transféré et découvre celles des mails précédents du fil", async () => {
    const attachSpy = vi
      .spyOn(mailApi, "attachment")
      .mockResolvedValue(new Blob(["hello"], { type: "application/pdf" }));

    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    await waitFor(() => expect(result.current.mails.some((m) => m.source?.uid === 2)).toBe(true));

    const target = result.current.mails.find((m) => m.source?.uid === 2)!;
    act(() => {
      result.current.forwardMail(target);
    });

    await waitFor(() =>
      expect(result.current.composeDraft?.attachments?.map((f) => f.filename)).toEqual(["avenant.pdf"]),
    );
    await waitFor(() =>
      expect(
        result.current.composeDraft?.forwardAttachments?.map((item) => ({
          filename: item.filename,
          fromTarget: item.fromTarget,
          index: item.index,
        })),
      ).toEqual([
        { filename: "avenant.pdf", fromTarget: true, index: 1 },
        { filename: "devis-initial.pdf", fromTarget: false, index: 0 },
      ]),
    );
    // Seule la PJ du mail transféré a été téléchargée automatiquement (pas celle du mail précédent).
    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(attachSpy).toHaveBeenCalledWith("perso", "INBOX", 2, 1);
  });

  it("vide le cache mémoire des PJ quand le composeur est fermé", async () => {
    const attachSpy = vi
      .spyOn(mailApi, "attachment")
      .mockResolvedValue(new Blob(["hello"], { type: "application/pdf" }));

    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    await waitFor(() => expect(result.current.mails.some((m) => m.source?.uid === 2)).toBe(true));

    const target = result.current.mails.find((m) => m.source?.uid === 2)!;
    act(() => {
      result.current.forwardMail(target);
    });
    await waitFor(() =>
      expect(result.current.composeDraft?.attachments?.map((f) => f.filename)).toEqual([
        "avenant.pdf",
      ]),
    );
    expect(attachSpy).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.closeCompose();
    });
    act(() => {
      result.current.forwardMail(target);
    });

    await waitFor(() => expect(attachSpy).toHaveBeenCalledTimes(2));
  });

  it("ne réajoute pas une PJ annulée pendant son chargement automatique", async () => {
    let resolveBlob!: (blob: Blob) => void;
    vi.spyOn(mailApi, "attachment").mockImplementation(
      () => new Promise<Blob>((resolve) => { resolveBlob = resolve; }),
    );

    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    await waitFor(() => expect(result.current.mails.some((m) => m.source?.uid === 2)).toBe(true));

    const target = result.current.mails.find((m) => m.source?.uid === 2)!;
    act(() => {
      result.current.forwardMail(target);
    });

    await waitFor(() => expect(result.current.composeForwardLoadingIds).toHaveLength(1));
    const loadingId = result.current.composeForwardLoadingIds[0];

    act(() => {
      result.current.cancelForwardAttachment(loadingId);
    });

    await act(async () => {
      resolveBlob(new Blob(["hello"], { type: "application/pdf" }));
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.composeForwardScanning).toBe(false));
    expect(result.current.composeDraft?.attachments).toBeUndefined();
  });
});
