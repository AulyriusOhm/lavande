import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mailApi } from "@/lib/api";
import { MAX_ATTACHMENT_BYTES, readBase64 } from "@/lib/draft";
import {
  attachmentDisplaySize,
  clearForwardAttachmentCache,
  extractForwardAttachments,
  loadForwardAttachment,
  mergeForwardAttachments,
} from "@/lib/forward-attachments";
import type { Mail } from "@/lib/mail";

vi.mock("@/lib/draft", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/draft")>();
  return { ...actual, readBase64: vi.fn(actual.readBase64) };
});

function makeMail(overrides: Partial<Mail>): Mail {
  return {
    id: "m1",
    account: "perso",
    folder: "inbox",
    threadId: "t1",
    name: "Alice",
    email: "alice@example.com",
    subject: "Sujet",
    preview: "Aperçu",
    body: ["Bonjour"],
    time: "10:00",
    timestamp: 2000,
    unread: false,
    starred: false,
    pgp: "none",
    tone: 0,
    ...overrides,
  };
}

beforeEach(() => {
  clearForwardAttachmentCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("extractForwardAttachments", () => {
  it("place les pièces jointes du message transféré en tête puis celles des mails antérieurs du fil", () => {
    const oldest = makeMail({
      id: "m-old",
      name: "Camille",
      time: "08:00",
      timestamp: 1000,
      attachments: [
        { name: "logo.png", size: "12 Ko", bytes: 12_000, mime: "image/png", index: 0, inline: true },
        { name: "brief.pdf", size: "400 Ko", bytes: 400_000, mime: "application/pdf", index: 1 },
      ],
      source: { accountId: "perso", folderPath: "INBOX", uid: 1 },
    });
    const middle = makeMail({
      id: "m-mid",
      folder: "sent",
      name: "Roman",
      time: "09:00",
      timestamp: 1500,
      attachments: [
        { name: "proposition.docx", size: "90 Ko", bytes: 90_000, index: 0 },
      ],
      source: { accountId: "perso", folderPath: "Sent", uid: 2 },
    });
    const target = makeMail({
      id: "m-target",
      name: "Marc",
      time: "10:00",
      timestamp: 2000,
      attachments: [
        { name: "signature.png", size: "4 Ko", bytes: 4_000, index: 0, inline: true },
        { name: "avenant.pdf", size: "310 Ko", bytes: 310_000, mime: "application/pdf", index: 1 },
      ],
      source: { accountId: "perso", folderPath: "INBOX", uid: 3 },
    });
    const newer = makeMail({
      id: "m-newer",
      name: "Marc",
      time: "11:00",
      timestamp: 3000,
      attachments: [{ name: "futur.pdf", size: "50 Ko", bytes: 50_000, index: 0 }],
    });
    const draft = makeMail({
      id: "m-draft",
      folder: "drafts",
      timestamp: 1800,
      attachments: [{ name: "brouillon.txt", size: "10 o", bytes: 10, index: 0 }],
    });

    const list = extractForwardAttachments(target, [oldest, middle, target, newer, draft]);

    expect(list.map((item) => ({ filename: item.filename, fromTarget: item.fromTarget, index: item.index, fromLabel: item.fromLabel }))).toEqual([
      { filename: "avenant.pdf", fromTarget: true, index: 1, fromLabel: "Marc · 10:00" },
      { filename: "proposition.docx", fromTarget: false, index: 0, fromLabel: "Moi · 09:00" },
      { filename: "brief.pdf", fromTarget: false, index: 1, fromLabel: "Camille · 08:00" },
    ]);
  });

  it("dédoublonne les messages présents à la fois dans fullThread et dans mails", () => {
    const prev = makeMail({
      id: "perso:INBOX:1",
      timestamp: 1000,
      source: { accountId: "perso", folderPath: "INBOX", uid: 1 },
      attachments: [{ name: "doc.pdf", size: "10 Ko", bytes: 10_000, index: 0 }],
    });
    const target = makeMail({
      id: "perso:INBOX:2",
      timestamp: 2000,
      source: { accountId: "perso", folderPath: "INBOX", uid: 2 },
    });

    const list = extractForwardAttachments(target, [prev, { ...prev }]);
    expect(list).toHaveLength(1);
    expect(list[0].filename).toBe("doc.pdf");
  });
});

describe("mergeForwardAttachments", () => {
  it("conserve l'ordre existant et ajoute les nouvelles découvertes sans doublon", () => {
    const a = {
      id: "1",
      filename: "a.pdf",
      mime: "application/pdf",
      size: 10,
      sizeLabel: "10 o",
      fromLabel: "A",
      fromTarget: true,
    };
    const b = {
      id: "2",
      filename: "b.pdf",
      mime: "application/pdf",
      size: 20,
      sizeLabel: "20 o",
      fromLabel: "B",
      fromTarget: false,
    };

    expect(mergeForwardAttachments([a], [a, b]).map((item) => item.id)).toEqual(["1", "2"]);
  });
});

describe("loadForwardAttachment", () => {
  it("télécharge via mailApi.attachment puis réutilise le cache mémoire", async () => {
    const spy = vi
      .spyOn(mailApi, "attachment")
      .mockResolvedValue(new Blob(["hello"], { type: "application/pdf" }));

    const item = {
      id: "perso:INBOX:7:1:devis.pdf",
      filename: "devis.pdf",
      mime: "application/pdf",
      size: 5,
      sizeLabel: "5 o",
      fromLabel: "Alice · 10:00",
      fromTarget: true,
      source: { accountId: "perso", folderPath: "INBOX", uid: 7 },
      index: 1,
    };

    const first = await loadForwardAttachment(item);
    const second = await loadForwardAttachment(item);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("perso", "INBOX", 7, 1);
    expect(first).toEqual({
      filename: "devis.pdf",
      mime: "application/pdf",
      data_base64: "aGVsbG8=",
      size: 5,
      sourceId: item.id,
    });
    expect(second).toEqual(first);
  });

  it("plafonne le cache mémoire en taille cumulée", async () => {
    const size = 20 * 1024 * 1024;
    const spy = vi
      .spyOn(mailApi, "attachment")
      .mockResolvedValue({ size } as unknown as Blob);
    vi.mocked(readBase64).mockResolvedValue("aGVsbG8=");

    const item = (uid: number) => ({
      id: `perso:INBOX:${uid}:0:gros.pdf`,
      filename: "gros.pdf",
      mime: "application/pdf",
      size,
      sizeLabel: "20 Mo",
      fromLabel: "Alice",
      fromTarget: false,
      source: { accountId: "perso", folderPath: "INBOX", uid },
      index: 0,
    });

    await loadForwardAttachment(item(1));
    await loadForwardAttachment(item(2));
    await loadForwardAttachment(item(3));
    // 3 × 20 Mo dépasse le plafond de 50 Mo : l'entrée la plus ancienne est évincée.
    await loadForwardAttachment(item(1));

    expect(spy).toHaveBeenCalledTimes(4);
  });

  it("refuse une pièce jointe au-delà de la limite", async () => {
    await expect(
      loadForwardAttachment({
        id: "big",
        filename: "video.mp4",
        mime: "video/mp4",
        size: MAX_ATTACHMENT_BYTES + 1,
        sizeLabel: "26 Mo",
        fromLabel: "Alice",
        fromTarget: false,
      }),
    ).rejects.toThrow("est trop lourd");
  });

  it("affiche le libellé de taille des fixtures démo quand size vaut 0", () => {
    const forward = [
      {
        id: "1:0:inbox-v3.fig",
        filename: "inbox-v3.fig",
        mime: "application/octet-stream",
        size: 0,
        sizeLabel: "4,2 Mo",
        fromLabel: "Camille · 09:41",
        fromTarget: false,
      },
    ];
    expect(
      attachmentDisplaySize(
        {
          filename: "inbox-v3.fig",
          mime: "application/octet-stream",
          data_base64: "",
          size: 0,
          sourceId: "1:0:inbox-v3.fig",
        },
        forward,
      ),
    ).toBe("4,2 Mo");
  });
});
