import { describe, expect, it } from "vitest";
import type { Mail } from "@/lib/mail";
import type { AccountTeamContext } from "@/lib/team";
import {
  replyBadgeLabel,
  replyPreviewLine,
  threadLeadReply,
  threadReplyStatus,
} from "@/lib/reply-status";

function mail(id: string, overrides: Partial<Mail> = {}): Mail {
  return {
    id,
    account: "pro",
    folder: "inbox",
    name: "Client Externe",
    email: "client@externe.fr",
    subject: "Demande support",
    preview: "Bonjour, le VPN ne répond plus",
    body: ["Bonjour, le VPN ne répond plus"],
    time: "09:00",
    timestamp: 1000,
    unread: false,
    starred: false,
    pgp: "none",
    tone: 0,
    ...overrides,
  };
}

const TEAM: AccountTeamContext = {
  identity: "Roman",
  role: "DSI",
  context: "Équipe informatique",
  members: [
    { name: "Stéphane Martin", email: "stephane@ensag.fr", scope: "Réseau & support" },
    { name: "Camille", scope: "Ateliers" },
  ],
};

describe("reply-status", () => {
  it("détecte notre propre réponse (Sent) et la place devant le mail d'origine", () => {
    const incoming = mail("m1", { timestamp: 1000 });
    const myReply = mail("m2", {
      folder: "sent",
      name: "Roman",
      email: "roman@ensag.fr",
      preview: "C'est relancé, tu peux réessayer.",
      body: ["C'est relancé, tu peux réessayer."],
      timestamp: 2000,
    });
    const thread = { messages: [incoming, myReply], primary: incoming };

    const status = threadReplyStatus(thread, { selfEmail: "roman@ensag.fr", team: TEAM });
    expect(status).toEqual({ kind: "self", reply: myReply });
    expect(replyBadgeLabel(status!)).toBe("Répondu");
    expect(replyPreviewLine(status!)).toBe("Moi : C'est relancé, tu peux réessayer.");
    expect(threadLeadReply(thread, incoming, status)).toBe(myReply);
    expect(threadLeadReply(thread, myReply, status)).toBeNull();
  });

  it("reconnaît « Répondu par Stéphane » par adresse e-mail du collègue", () => {
    const incoming = mail("m1", { timestamp: 1000 });
    const colleagueReply = mail("m2", {
      name: "S. Martin",
      email: "STEPHANE@ensag.fr",
      preview: "Je m'en occupe tout de suite.",
      body: ["Je m'en occupe tout de suite."],
      timestamp: 2000,
    });
    const thread = { messages: [incoming, colleagueReply], primary: incoming };

    const status = threadReplyStatus(thread, { selfEmail: "roman@ensag.fr", team: TEAM });
    expect(status).toEqual({
      kind: "colleague",
      colleagueName: "Stéphane",
      reply: colleagueReply,
    });
    expect(replyBadgeLabel(status!)).toBe("Répondu par Stéphane");
    expect(replyPreviewLine(status!)).toBe("Stéphane : Je m'en occupe tout de suite.");
    expect(threadLeadReply(thread, incoming, status)).toBe(colleagueReply);
  });

  it("ne marque pas un mail direct d'un collègue comme « Répondu par Stéphane »", () => {
    const directFromColleague = mail("m1", {
      name: "Stéphane Martin",
      email: "stephane@ensag.fr",
      subject: "Café à 10h ?",
      timestamp: 1000,
    });
    const thread = { messages: [directFromColleague], primary: directFromColleague };

    expect(threadReplyStatus(thread, { selfEmail: "roman@ensag.fr", team: TEAM })).toBeNull();
  });

  it("repasse en attente si le client relance après la réponse du collègue", () => {
    const m1 = mail("m1", { timestamp: 1000 });
    const m2 = mail("m2", {
      name: "Stéphane Martin",
      email: "stephane@ensag.fr",
      timestamp: 2000,
    });
    const m3 = mail("m3", {
      name: "Client Externe",
      email: "client@externe.fr",
      preview: "Toujours bloqué malheureusement",
      timestamp: 3000,
    });
    const thread = { messages: [m1, m2, m3], primary: m3 };

    expect(threadReplyStatus(thread, { selfEmail: "roman@ensag.fr", team: TEAM })).toBeNull();
  });

  it("reconnaît aussi un collègue sans e-mail renseigné par repli sur le prénom", () => {
    const incoming = mail("m1", { timestamp: 1000 });
    const camilleReply = mail("m2", {
      name: "Camille Dupont",
      email: "c.dupont@ensag.fr",
      timestamp: 2000,
    });
    const status = threadReplyStatus(
      { messages: [incoming, camilleReply], primary: incoming },
      { selfEmail: "roman@ensag.fr", team: TEAM },
    );
    expect(status?.kind).toBe("colleague");
    expect(status?.kind === "colleague" && status.colleagueName).toBe("Camille");
  });
});
