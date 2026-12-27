import { beforeEach, describe, expect, it } from "vitest";
import type { Mail } from "@/lib/mail";
import { hydrateBodies, listCacheKey, readListCache, rememberBodies, scheduleWriteListCache, setOfflineBodiesEnabled } from "@/lib/offline-cache";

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

  it("ne restitue le corps qu’après accord, pour le même compte, dossier et UIDVALIDITY", () => {
    const source = { accountId: "alpha", folderPath: "INBOX", uid: 1, uidValidity: 7 };
    const original = { ...mail(1), source };
    const light = { ...original, body: [], html: undefined, bodyFetched: false };
    rememberBodies([original]);
    expect(localStorage.getItem("lavande.bodies.v1")).toBeNull();
    setOfflineBodiesEnabled(true);
    rememberBodies([original]);
    expect(hydrateBodies([light])[0]).toEqual(original);
    const others: Mail[] = [
      { ...light, account: "beta", source: { ...source, accountId: "beta" } },
      { ...light, source: { ...source, folderPath: "Sent" } },
      { ...light, source: { ...source, uidValidity: 8 } },
      { ...light, pgp: "encrypted" },
    ];
    expect(hydrateBodies(others)).toEqual(others);
    setOfflineBodiesEnabled(false);
    expect(localStorage.getItem("lavande.bodies.v1")).toBeNull();
    setOfflineBodiesEnabled(true);
    rememberBodies([{ ...original, pgp: "encrypted" }, { ...original, folder: "drafts" }, mail(2)]);
    expect(localStorage.getItem("lavande.bodies.v1")).toBeNull();
  });

  it("borne les corps et ignore les messages trop volumineux sans évincer les petits", () => {
    setOfflineBodiesEnabled(true);
    const mails = Array.from({ length: 62 }, (_, uid) => ({
      ...mail(uid), source: { ...mail(uid).source!, uidValidity: 3 },
    }));
    mails[0].body = ["a".repeat(260_000)];
    rememberBodies(mails);
    const saved = hydrateBodies(mails.map((m) => ({ ...m, body: [], bodyFetched: false })));
    expect(saved.filter((m) => m.bodyFetched)).toHaveLength(60);
    expect(saved[0].bodyFetched).toBe(false);
    expect(saved[61].bodyFetched).toBe(false);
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
