import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiMessage, ApiThread } from "@/lib/api";
import type { Mail } from "@/lib/mail";
import {
  consumePendingNotificationOpen,
  findNotificationMail,
  findWidgetEvent,
  notificationTargetFromLiveMail,
  parseNotificationOpen,
  pickNotificationMessage,
  pickThreadMessage,
} from "@/lib/notification-open";

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const mail = (overrides: Partial<Mail> = {}): Mail => ({
  id: "alpha:INBOX:1",
  account: "alpha",
  folder: "inbox",
  source: { accountId: "alpha", folderPath: "INBOX", uid: 1 },
  messageId: "<m1@x>",
  threadId: "t1",
  name: "Camille",
  email: "camille@test.fr",
  subject: "Sujet",
  preview: "Aperçu",
  body: [],
  time: "10:00",
  timestamp: 1_731_000_000_000,
  unread: true,
  starred: false,
  pgp: "none",
  tone: 0,
  ...overrides,
});

const apiMessage = (overrides: Partial<ApiMessage> = {}): ApiMessage => ({
  account_id: "alpha",
  folder_path: "INBOX",
  uid: 9,
  uidvalidity: 1,
  thread_id: "t9",
  message_id: "<m9@x>",
  in_reply_to: null,
  references: [],
  from: { name: "Marc", email: "marc@test.fr" },
  to: [],
  cc: [],
  subject: "Cible",
  date: "2026-03-04T09:00:00Z",
  flags: { unread: true, starred: false, answered: false },
  size: 100,
  pgp: "none",
  preview: "Aperçu",
  body_text: "Corps",
  body_html: null,
  attachments: [],
  ...overrides,
});

const thread = (messages: ApiMessage[]): ApiThread => ({
  id: "t9",
  account_id: "alpha",
  messages,
  primary: messages[messages.length - 1],
  count: messages.length,
  unread: 1,
  starred: false,
  encrypted: 0,
  attachments: 0,
  participants: ["marc@test.fr"],
  subject: "Cible",
  preview: "Aperçu",
});

beforeEach(() => {
  invokeMock.mockReset();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("validation de la cible d'ouverture", () => {
  it("accepte une cible mail avec compte et identité stable, en retirant les champs inconnus", () => {
    expect(
      parseNotificationOpen({
        kind: "mail",
        account: " alpha ",
        messageId: " <m9@x> ",
        threadId: " t9 ",
        subject: "secret",
        body: "secret",
      }),
    ).toEqual({ kind: "mail", account: "alpha", messageId: "<m9@x>", threadId: "t9" });
  });

  it("accepte le groupe sans identité de mail", () => {
    expect(parseNotificationOpen({ kind: "inbox" })).toEqual({ kind: "inbox" });
  });
  it("accepte le localisateur INBOX uid validé et refuse les autres dossiers", () => {
    expect(parseNotificationOpen({ kind: "mail", account: "alpha", folderPath: "INBOX", uid: 9 })).toEqual({
      kind: "mail",
      account: "alpha",
      folderPath: "INBOX",
      uid: 9,
    });
    expect(parseNotificationOpen({ kind: "mail", account: "alpha", uid: 9 })).toEqual({
      kind: "mail",
      account: "alpha",
      folderPath: "INBOX",
      uid: 9,
    });
    expect(
      parseNotificationOpen({ kind: "mail", account: "alpha", folderPath: "Archive", uid: 9 }),
    ).toBeNull();
    expect(
      parseNotificationOpen({ kind: "mail", account: "alpha", folderPath: "INBOX", uid: 0 }),
    ).toBeNull();
    expect(
      parseNotificationOpen({
        kind: "mail",
        account: "alpha",
        messageId: "null",
        folderPath: "INBOX",
        uid: 9,
      }),
    ).toEqual({ kind: "mail", account: "alpha", folderPath: "INBOX", uid: 9 });
  });

  it("construit la cible SSE depuis compte:dossier:uid sans inventer de thread", () => {
    expect(
      notificationTargetFromLiveMail(
        {
          id: "alpha:INBOX:9",
          account: "alpha",
          message_id: "<m9@x>",
          subject: "jamais lu",
        },
        "alpha",
        "INBOX",
      ),
    ).toEqual({
      kind: "mail",
      account: "alpha",
      messageId: "<m9@x>",
      folderPath: "INBOX",
      uid: 9,
    });
    expect(
      notificationTargetFromLiveMail(
        { id: "alpha:INBOX:9", account: "alpha", message_id: null },
        "alpha",
        "INBOX",
      ),
    ).toEqual({ kind: "mail", account: "alpha", folderPath: "INBOX", uid: 9 });
    expect(
      notificationTargetFromLiveMail(
        { id: "alpha:Archive:9", account: "alpha", message_id: null },
        "alpha",
        "INBOX",
      ),
    ).toBeNull();
    expect(
      notificationTargetFromLiveMail(
        { id: "beta:INBOX:9", account: "alpha", message_id: null },
        "alpha",
        "INBOX",
      ),
    ).toBeNull();
  });


  it("rapproche une occurrence serveur seulement si le nom, l’UID et le créneau sont uniques", () => {
    const event = {
      id: "caldav:work:urn:uid@20310317", external: true, calendar: "Pro: Paris",
      date: "2031-03-17", start: "14:35", end: "15:35", title: "Atelier",
    };
    const time = new Date(2031, 2, 17, 14, 35).getTime() / 1000;
    const target = { kind: "event", id: "Pro: Paris:urn:uid@20310317", time } as const;
    expect(findWidgetEvent([event], target)).toBe(event);
    expect(findWidgetEvent([event], { ...target, time: time + 60 })).toBeUndefined();
    expect(findWidgetEvent([event], { ...target, id: "Pro: Paris:urn:uid" })).toBeUndefined();
    expect(findWidgetEvent([{ ...event, calendar: "Autre" }], target)).toBeUndefined();
    expect(findWidgetEvent([event, { ...event, id: "ics:other:urn:uid@20310317" }], target)).toBeUndefined();
    const indexed = { ...event, id: "ics:work:#3" };
    expect(findWidgetEvent([indexed], { ...target, id: "Pro: Paris:2031-03-17:14:35" })).toBe(indexed);
    const day = { ...indexed, start: "", end: "" };
    expect(findWidgetEvent([day], {
      kind: "event", id: "Pro: Paris:2031-03-17:all-day", time: new Date(2031, 2, 17).getTime() / 1000,
    })).toBe(day);
  });

  it("valide les identifiants et les secondes Unix du widget", () => {
    expect(parseNotificationOpen({ kind: "agenda" })).toEqual({ kind: "agenda", time: 0 });
    expect(parseNotificationOpen({ kind: "event", id: " " })).toBeNull();
    expect(parseNotificationOpen({ kind: "event", id: "x".repeat(513) })).toBeNull();
    for (const time of [-1, 0.1, "123", null, 1_800_000_000_000]) {
      expect(parseNotificationOpen({ kind: "create", time })).toBeNull();
    }
  });

  it("refuse les charges incomplètes, forgées ou hors bornes", () => {
    expect(parseNotificationOpen(null)).toBeNull();
    expect(parseNotificationOpen({ kind: "none" })).toBeNull();
    expect(parseNotificationOpen({ kind: "mail", account: "", messageId: "<m@x>" })).toBeNull();
    expect(parseNotificationOpen({ kind: "mail", account: "alpha" })).toBeNull();
    expect(parseNotificationOpen({ kind: "mail", account: "alpha", messageId: "\n" })).toBeNull();
    expect(
      parseNotificationOpen({ kind: "mail", account: "alpha", messageId: "x".repeat(513) }),
    ).toBeNull();
    expect(
      parseNotificationOpen({ kind: "mail", account: "a".repeat(129), threadId: "t1" }),
    ).toBeNull();
  });

  it("ne lit le plugin natif que dans la coquille Tauri et consomme une seule cible", async () => {
    expect(await consumePendingNotificationOpen()).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();

    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValueOnce({
      kind: "mail",
      account: "alpha",
      messageId: "<m9@x>",
      subject: "jamais lu",
    });

    expect(await consumePendingNotificationOpen()).toEqual({
      kind: "mail",
      account: "alpha",
      messageId: "<m9@x>",
    });
    expect(invokeMock).toHaveBeenCalledWith("plugin:lavandebgsync|consume_pending_open");

    invokeMock.mockResolvedValueOnce({ kind: "none" });
    expect(await consumePendingNotificationOpen()).toBeNull();

    invokeMock.mockRejectedValueOnce("plugin absent");
    expect(await consumePendingNotificationOpen()).toBeNull();
  });
});

describe("sélection du message visé, sans lecture croisée de compte", () => {
  const target = {
    kind: "mail" as const,
    account: "alpha",
    messageId: "<m9@x>",
    threadId: "t9",
  };

  it("retrouve le message par identité stable et refuse le même message_id dans un autre compte", () => {
    const wanted = mail({ id: "alpha:INBOX:9", messageId: "<m9@x>", threadId: "t9" });
    const other = mail({ id: "beta:INBOX:9", account: "beta", messageId: "<m9@x>" });

    expect(findNotificationMail([other, wanted], target)).toBe(wanted);
    expect(findNotificationMail([other], target)).toBeNull();
  });

  it("sans message_id, choisit le message le plus récent du fil du bon compte", () => {
    const older = mail({ id: "alpha:INBOX:1", messageId: "<m1@x>", threadId: "t9", timestamp: 10 });
    const newer = mail({ id: "alpha:INBOX:2", messageId: "<m2@x>", threadId: "t9", timestamp: 20 });

    expect(
      findNotificationMail([older, newer], { kind: "mail", account: "alpha", threadId: "t9" }),
    ).toBe(newer);
  });

  it("sélectionne le message exact dans le fil rendu par le démon", () => {
    const older = apiMessage({ uid: 1, message_id: "<m1@x>", body_text: "Ancien" });
    const wanted = apiMessage({ uid: 9, message_id: "<m9@x>", body_text: "Cible" });

    expect(pickThreadMessage(thread([older, wanted]), target)).toBe(wanted);
    expect(pickThreadMessage(thread([older]), target)).toBeNull();
    expect(
      pickThreadMessage(
        { ...thread([wanted]), account_id: "beta" },
        target,
      ),
    ).toBeNull();
  });

  it("sélectionne par localisateur INBOX uid dans la liste ou le fil", () => {
    const older = mail({ id: "alpha:INBOX:1", messageId: undefined, source: { accountId: "alpha", folderPath: "INBOX", uid: 1 } });
    const wanted = mail({ id: "alpha:INBOX:9", messageId: undefined, source: { accountId: "alpha", folderPath: "INBOX", uid: 9 } });
    const locator = { kind: "mail" as const, account: "alpha", folderPath: "INBOX", uid: 9 };
    expect(findNotificationMail([older, wanted], locator)).toBe(wanted);
    expect(findNotificationMail([{ ...wanted, account: "beta" }], locator)).toBeNull();
    expect(pickThreadMessage(thread([apiMessage({ uid: 9, message_id: null })]), locator)?.uid).toBe(9);
  });

  it("sans message_id, retient le primaire du fil demandé", () => {
    const older = apiMessage({ uid: 1, message_id: null, body_text: "Ancien" });
    const primary = apiMessage({ uid: 9, message_id: null, body_text: "Cible" });
    const picked = pickThreadMessage(thread([older, primary]), {
      kind: "mail",
      account: "alpha",
      threadId: "t9",
    });

    expect(picked).toBe(primary);
  });

  it("retrouve un message dans une liste de fils sans jamais franchir de compte", () => {
    const other = { ...thread([apiMessage({ account_id: "beta", folder_path: "INBOX" })]), account_id: "beta" };
    const good = thread([apiMessage({ uid: 9, message_id: "<m9@x>" })]);

    expect(pickNotificationMessage([other], target)).toBeNull();
    expect(pickNotificationMessage([other, good], target)?.uid).toBe(9);
  });
});
