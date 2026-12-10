import type { Mail } from "@/lib/mail";
import type { AccountTeamContext, TeamMember } from "@/lib/team";
import type { Thread } from "@/lib/threads";

export type ThreadReplyStatus =
  | { kind: "self"; reply: Mail | null }
  | { kind: "colleague"; colleagueName: string; reply: Mail };

export type ReplyStatusContext = {
  selfEmail?: string | null;
  team?: AccountTeamContext | null;
};

function normEmail(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function foldName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function firstNameOf(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return trimmed.split(/\s+/)[0] ?? trimmed;
}

function chronologicalMessages(messages: readonly Mail[]): Mail[] {
  return messages
    .map((mail, index) => ({ mail, index }))
    .sort((a, b) => {
      const ta = a.mail.timestamp;
      const tb = b.mail.timestamp;
      if (typeof ta === "number" && typeof tb === "number" && ta !== tb) return ta - tb;
      return a.index - b.index;
    })
    .map((entry) => entry.mail);
}

/**
 * Associe l'expéditeur d'un message à un membre de l'équipe configurée :
 * 1. Correspondance exacte sur l'adresse e-mail (prioritaire, zéro faux positif).
 * 2. Repli sur le nom/prénom pour les membres dont l'e-mail n'est pas encore renseigné.
 */
export function matchColleague(
  mail: Pick<Mail, "email" | "name">,
  team: AccountTeamContext | null | undefined,
  selfEmail?: string | null,
): TeamMember | null {
  if (!team || team.members.length === 0) return null;
  const senderEmail = normEmail(mail.email);
  const self = normEmail(selfEmail);
  if (self && senderEmail && senderEmail === self) return null;

  if (senderEmail) {
    const byEmail = team.members.find((member) => {
      const email = normEmail(member.email);
      return email !== "" && email === senderEmail;
    });
    if (byEmail) return byEmail;
  }

  const senderName = foldName(mail.name);
  if (!senderName) return null;
  const senderTokens = senderName.split(/\s+/).filter((token) => token.length >= 3);
  for (const member of team.members) {
    if (normEmail(member.email) !== "") continue;
    const memberFold = foldName(member.name);
    if (memberFold.length < 3) continue;
    if (senderName === memberFold) return member;
    const memberFirst = memberFold.split(/\s+/)[0] ?? "";
    if (memberFirst.length >= 3 && senderTokens[0] === memberFirst) return member;
  }
  return null;
}

function isSelfMessage(mail: Mail, selfEmail?: string | null): boolean {
  if (mail.folder === "sent") return true;
  const self = normEmail(selfEmail);
  const sender = normEmail(mail.email);
  return Boolean(self && sender && self === sender);
}

/**
 * Détermine si un fil a déjà reçu une réponse (de l'utilisateur ou d'un collègue)
 * sans nouveau message externe arrivé ensuite.
 */
export function threadReplyStatus(
  thread: Pick<Thread, "messages" | "primary"> | undefined | null,
  ctx: ReplyStatusContext,
): ThreadReplyStatus | null {
  if (!thread || thread.messages.length === 0) return null;
  const ordered = chronologicalMessages(thread.messages);
  const latest = ordered[ordered.length - 1];
  const hasNonSent = ordered.some((entry) => entry.folder !== "sent");

  // 1. Le message le plus récent du fil est un envoi de l'utilisateur
  if (isSelfMessage(latest, ctx.selfEmail)) {
    // Dans le dossier Envoyés seul (aucun message reçu dans le fil), pas de badge « Répondu »
    if (!hasNonSent && ordered.length < 2 && !thread.primary.answered) return null;
    // Sur une boîte partagée, si un collègue figure comme expéditeur du message envoyé
    const sentColleague = matchColleague(latest, ctx.team, ctx.selfEmail);
    if (sentColleague && ordered.length >= 2) {
      return {
        kind: "colleague",
        colleagueName: firstNameOf(sentColleague.name) || sentColleague.name.trim(),
        reply: latest,
      };
    }
    return { kind: "self", reply: latest };
  }

  // 2. Le message le plus récent vient d'un collègue en réponse à un message antérieur
  const colleague = matchColleague(latest, ctx.team, ctx.selfEmail);
  if (colleague && ordered.length >= 2) {
    const latestEmail = normEmail(latest.email);
    const hasEarlierOther = ordered.slice(0, -1).some((entry) => normEmail(entry.email) !== latestEmail);
    if (hasEarlierOther) {
      return {
        kind: "colleague",
        colleagueName: firstNameOf(colleague.name) || colleague.name.trim(),
        reply: latest,
      };
    }
  }

  // 3. Drapeau IMAP \Answered posé sur le dernier message reçu (réponse envoyée hors client / avant synchro Sent)
  if (latest.answered || (thread.primary.id === latest.id && thread.primary.answered)) {
    const sentReply = [...ordered].reverse().find((entry) => isSelfMessage(entry, ctx.selfEmail)) ?? null;
    return { kind: "self", reply: sentReply };
  }

  return null;
}

/** Libellé court du badge de réponse pour la liste et le lecteur. */
export function replyBadgeLabel(status: ThreadReplyStatus): string {
  return status.kind === "colleague" ? `Répondu par ${status.colleagueName}` : "Répondu";
}

/**
 * Retourne la réponse à mettre directement en tête du lecteur lorsque l'utilisateur
 * a ouvert le message d'origine alors qu'une réponse plus récente (la sienne ou
 * celle d'un collègue) existe déjà dans le fil.
 */
export function threadLeadReply(
  thread: Pick<Thread, "messages"> | undefined | null,
  activeMail: Mail | null | undefined,
  status: ThreadReplyStatus | null,
): Mail | null {
  if (!thread || !activeMail || !status?.reply) return null;
  if (status.reply.id === activeMail.id) return null;
  const ordered = chronologicalMessages(thread.messages);
  const activeIdx = ordered.findIndex((entry) => entry.id === activeMail.id);
  const replyIdx = ordered.findIndex((entry) => entry.id === status.reply!.id);
  if (replyIdx < 0) return null;
  if (activeIdx >= 0 && replyIdx <= activeIdx) return null;
  return status.reply;
}

/** Aperçu affiché sur la ligne de boîte quand une réponse est disponible devant. */
export function replyPreviewLine(status: ThreadReplyStatus): string | null {
  const reply = status.reply;
  if (!reply) return null;
  const snippet = reply.preview.trim() || reply.body[0]?.trim() || "";
  if (!snippet) return null;
  return status.kind === "colleague" ? `${status.colleagueName} : ${snippet}` : `Moi : ${snippet}`;
}
