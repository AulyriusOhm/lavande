import { errorText, mailApi } from "@/lib/api";
import type { Mail } from "@/lib/mail";
import { accountDecrypts, messageToMail, threadMails } from "@/lib/mail-backend";
import { htmlToText } from "@/lib/rich-text";

async function messageText(mail: Mail): Promise<string> {
  if (mail.pgp === "encrypted" && !accountDecrypts(mail.account)) {
    throw new Error("PGP désactivé pour ce compte");
  }
  if (mail.source && !mail.bodyFetched) {
    const { accountId, folderPath, uid } = mail.source;
    mail = messageToMail(await mailApi.message(accountId, folderPath, uid), []);
  }
  const body = mail.body.join("\n\n") || htmlToText(mail.html ?? "");
  if (!body && !mail.attachments?.length) throw new Error("Corps du message indisponible");
  const sender = mail.name && mail.name !== mail.email ? `${mail.name} <${mail.email}>` : mail.email;
  const headers = [
    `De : ${sender}`,
    mail.to && `À : ${mail.to}`,
    mail.cc && `Cc : ${mail.cc}`,
    `Date : ${mail.timestamp != null ? new Date(mail.timestamp).toISOString() : mail.date || mail.time}`,
    `Objet : ${mail.subject}`,
    mail.attachments?.length && `Pièces jointes : ${mail.attachments.map((file) => file.name).join(", ")}`,
  ];
  return `${headers.filter(Boolean).join("\n")}\n\n${body}`;
}

export async function copyConversation(mail: Mail, messages: Mail[], notify: (text: string) => void): Promise<void> {
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Presse-papiers indisponible");
    const thread = new Map(messages.map((message) => [message.id, message]));
    thread.set(mail.id, mail);
    if (mail.source && mail.threadId) {
      const complete = await threadMails(mail.source.accountId, mail.threadId, []);
      for (const message of complete) {
        if (!thread.get(message.id)?.bodyFetched) thread.set(message.id, message);
      }
    }
    const ordered = [...thread.values()].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
    const blocks = [];
    for (const message of ordered) blocks.push(await messageText(message));
    await navigator.clipboard.writeText(blocks.join("\n\n-----\n\n"));
    notify("Conversation copiée en texte brut");
  } catch (error) {
    notify(`Copie impossible · ${errorText(error)}`);
  }
}
