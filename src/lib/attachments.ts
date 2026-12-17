import { errorText, mailApi } from "@/lib/api";
import { openBlob, saveBlob } from "@/lib/download";
import type { Mail, MailAttachment } from "@/lib/mail";
import { isNativeShell } from "@/lib/native";

/** Télécharge une pièce jointe et renvoie le message d'état + chemin local si disponible. */
export async function downloadAttachment(
  mail: Mail,
  file: MailAttachment,
): Promise<{ message: string; path: string | null }> {
  const source = mail.source;
  if (!source || file.index === undefined) {
    return {
      message: `« ${file.name} » vient de la maquette : aucun fichier n'est stocké côté serveur.`,
      path: null,
    };
  }
  try {
    const blob = await mailApi.attachment(source.accountId, source.folderPath, source.uid, file.index);
    const path = await saveBlob(blob, file.name);
    if (!path) return { message: `« ${file.name} » téléchargé`, path: null };
    if (isNativeShell()) return { message: `Ouverture de « ${file.name} »`, path };
    return { message: `« ${file.name} » enregistré dans ${path}`, path };
  } catch (error) {
    return { message: `Téléchargement impossible · ${errorText(error)}`, path: null };
  }
}

/** Télécharge une pièce jointe puis l'ouvre directement (temporaire bureau, plugin Android, ancre web). */
export async function openAttachment(
  mail: Mail,
  file: MailAttachment,
): Promise<{ message: string; path: string | null }> {
  const source = mail.source;
  if (!source || file.index === undefined) {
    return {
      message: `« ${file.name} » vient de la maquette : aucun fichier n'est stocké côté serveur.`,
      path: null,
    };
  }
  try {
    const blob = await mailApi.attachment(source.accountId, source.folderPath, source.uid, file.index);
    const path = await openBlob(blob, file.name);
    return { message: `Ouverture de « ${file.name} »`, path };
  } catch (error) {
    return { message: `Ouverture impossible · ${errorText(error)}`, path: null };
  }
}
