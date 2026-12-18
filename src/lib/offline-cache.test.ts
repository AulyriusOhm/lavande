import { beforeEach, describe, expect, it } from "vitest";
import type { Mail } from "@/lib/mail";
import { listCacheKey, readListCache, scheduleWriteListCache } from "@/lib/offline-cache";

const mail = (uid: number): Mail => ({
  id: `alpha:INBOX:${uid}`,
  account: "alpha",
  folder: "inbox",
  source: { accountId: "alpha", folderPath: "INBOX", uid },
  name: "Camille",
  email: "camille@test.fr",
  subject: `Sujet ${uid}`,
  preview: `Aperçu ${uid}`,
  body: ["Corps volumineux"],
  html: "<p>Corps volumineux</p>",
  bodyFetched: true,
  time: "10:00",
  unread: true,
  starred: false,
  pgp: "none",
  tone: 0,
});

const KEY = listCacheKey("alpha", "inbox", "INBOX");

/** L'écriture est différée hors du chemin de rendu : on laisse passer la minuterie. */
const settleWrites = () => new Promise<void>((resolve) => setTimeout(resolve, 150));

describe("cache de lecture", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("relit la liste écrite, sans les corps", async () => {
    scheduleWriteListCache(KEY, [mail(1), mail(2)]);
    await settleWrites();

    const cached = readListCache(KEY);

    expect(cached?.mails.map((entry) => entry.subject)).toEqual(["Sujet 1", "Sujet 2"]);
    expect(cached?.mails[0].body).toEqual([]);
    expect(cached?.mails[0].html).toBeUndefined();
    expect(cached?.mails[0].bodyFetched).toBe(false);
    expect(typeof cached?.at).toBe("number");
  });

  it("ignore une liste jamais vue", () => {
    expect(readListCache(listCacheKey("beta", "archive", null))).toBeNull();
  });

  it("ignore un contenu illisible", () => {
    window.localStorage.setItem(`lavande.lists.v1.${KEY}`, "{pas du json");
    expect(readListCache(KEY)).toBeNull();
  });

  it("ne garde que les six dernières listes", async () => {
    for (let index = 0; index < 7; index += 1) {
      scheduleWriteListCache(listCacheKey("alpha", "inbox", `Dossier${index}`), [mail(index)]);
    }
    await settleWrites();

    expect(readListCache(listCacheKey("alpha", "inbox", "Dossier0"))).toBeNull();
    expect(readListCache(listCacheKey("alpha", "inbox", "Dossier6"))).not.toBeNull();
    const index = JSON.parse(window.localStorage.getItem("lavande.lists.v1") ?? "[]") as string[];
    expect(index).toHaveLength(6);
  });

  it("borne la liste gardée", async () => {
    scheduleWriteListCache(
      KEY,
      Array.from({ length: 260 }, (_, position) => mail(position + 1)),
    );
    await settleWrites();

    expect(readListCache(KEY)?.mails).toHaveLength(200);
  });
});
