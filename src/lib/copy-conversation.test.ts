import { afterEach, expect, it, vi } from "vitest";
import { copyConversation } from "./copy-conversation";
import { MAILS } from "./mail";
import { setAccountDecryptPolicy, threadMails } from "./mail-backend";

vi.mock("./mail-backend", async (original) => ({
  ...await original<typeof import("./mail-backend")>(),
  threadMails: vi.fn(),
}));

const writeText = vi.fn();
const notify = vi.fn();
const mail = { ...MAILS[0], pgp: "none" as const, timestamp: 2, body: ["Dernière réponse"] };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  setAccountDecryptPolicy({});
});

it("inclut les messages hors page, le HTML et les citations sans tronquer le texte", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const source = { accountId: mail.account, folderPath: "INBOX", uid: 3 };
  const first = { ...mail, id: "old", timestamp: 1, body: [], html: `<p>${"x".repeat(40000)}</p><blockquote>Historique</blockquote>` };
  vi.mocked(threadMails).mockResolvedValue([mail, first]);
  await copyConversation({ ...mail, source, bodyFetched: true }, [mail], notify);
  expect(writeText).toHaveBeenCalledTimes(1);
  const text = writeText.mock.calls[0][0];
  expect(text).toContain("x".repeat(40000));
  expect(text.indexOf("Historique")).toBeLessThan(text.indexOf("Dernière réponse"));
  expect(text.match(/Dernière réponse/g)).toHaveLength(1);
  expect(text).toContain(mail.email);
});

it("ne copie pas un fil partiel si un message est verrouillé", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  setAccountDecryptPolicy({ [mail.account]: false });
  await copyConversation(mail, [mail, { ...mail, id: "locked", pgp: "encrypted" }], notify);
  expect(writeText).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("PGP désactivé"));
});
