import { describe, expect, it } from "vitest";
import type { Mail } from "@/lib/mail";
import {
  MAX_MAIL_TABS,
  closeMailTab,
  openMailInCurrentTab,
  openMailInNewTab,
  syncMailTabs,
} from "@/lib/mail-tabs";

function makeMail(id: string, overrides: Partial<Mail> = {}): Mail {
  return {
    id,
    account: "perso",
    folder: "inbox",
    name: `Expéditeur ${id}`,
    email: `${id}@exemple.fr`,
    subject: `Objet ${id}`,
    preview: `Aperçu ${id}`,
    body: [`Corps ${id}`],
    time: "10:00",
    unread: false,
    starred: false,
    pgp: "none",
    tone: 0,
    ...overrides,
  };
}

describe("mail-tabs", () => {
  it("ouvre dans l'onglet actif ou bascule vers l'onglet déjà ouvert", () => {
    const m1 = makeMail("m1");
    const m2 = makeMail("m2");
    const m3 = makeMail("m3");

    const step1 = openMailInCurrentTab([], null, m1);
    expect(step1.tabs.map((m) => m.id)).toEqual(["m1"]);
    expect(step1.activeId).toBe("m1");

    const step2 = openMailInNewTab(step1.tabs, m2, step1.activeId);
    expect(step2.tabs.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(step2.activeId).toBe("m2");

    // Remplace l'onglet actif (m2) par m3
    const step3 = openMailInCurrentTab(step2.tabs, step2.activeId, m3);
    expect(step3.tabs.map((m) => m.id)).toEqual(["m1", "m3"]);
    expect(step3.activeId).toBe("m3");

    // Cliquer sur m1 déjà ouvert bascule dessus sans dupliquer
    const step4 = openMailInCurrentTab(step3.tabs, step3.activeId, m1);
    expect(step4.tabs.map((m) => m.id)).toEqual(["m1", "m3"]);
    expect(step4.activeId).toBe("m1");
  });

  it("plafonne le nombre d'onglets à MAX_MAIL_TABS sans évincer l'onglet actif", () => {
    let tabs: Mail[] = [];
    let activeId: string | null = null;
    for (let index = 0; index < MAX_MAIL_TABS; index += 1) {
      const next = openMailInNewTab(tabs, makeMail(`m${index}`), activeId);
      tabs = next.tabs;
      activeId = next.activeId;
    }
    expect(tabs).toHaveLength(MAX_MAIL_TABS);

    // Actif = m0 : ouvrir un onglet de plus doit évincer m1 (le plus ancien inactif)
    const after = openMailInNewTab(tabs, makeMail("extra"), "m0");
    expect(after.tabs).toHaveLength(MAX_MAIL_TABS);
    expect(after.tabs.some((m) => m.id === "m0")).toBe(true);
    expect(after.tabs.some((m) => m.id === "m1")).toBe(false);
    expect(after.activeId).toBe("extra");
  });

  it("ferme un onglet actif en basculant vers le voisin, et garde l'actif si on ferme un inactif", () => {
    const m1 = makeMail("m1");
    const m2 = makeMail("m2");
    const m3 = makeMail("m3");

    const closedInactive = closeMailTab([m1, m2, m3], "m2", "m1");
    expect(closedInactive.tabs.map((m) => m.id)).toEqual(["m2", "m3"]);
    expect(closedInactive.activeId).toBe("m2");
    expect(closedInactive.nextMail).toBeNull();

    const closedActive = closeMailTab([m1, m2, m3], "m2", "m2");
    expect(closedActive.tabs.map((m) => m.id)).toEqual(["m1", "m3"]);
    expect(closedActive.activeId).toBe("m3");
    expect(closedActive.nextMail?.id).toBe("m3");

    const closedLast = closeMailTab([m3], "m3", "m3");
    expect(closedLast.tabs).toEqual([]);
    expect(closedLast.activeId).toBeNull();
    expect(closedLast.nextMail).toBeNull();
  });

  it("rafraîchit les onglets avec les versions à jour sans perdre ceux d'autres dossiers", () => {
    const m1 = makeMail("m1", { starred: false });
    const mOtherFolder = makeMail("m2", { folder: "sent" });
    const updatedM1 = makeMail("m1", { starred: true, body: ["Corps complet chargé"] });

    const synced = syncMailTabs([m1, mOtherFolder], [updatedM1], null);
    expect(synced[0].starred).toBe(true);
    expect(synced[0].body).toEqual(["Corps complet chargé"]);
    expect(synced[1]).toBe(mOtherFolder);
  });
});
