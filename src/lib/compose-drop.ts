/** Types image que le démon transporte en image intégrée (`cid:`). */
export const INLINE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

export type ComposeDropZone = "body" | "attachment";

export function isInlineImageFile(file: Pick<File, "type">): boolean {
  return INLINE_IMAGE_TYPES.has(file.type.toLowerCase());
}

/** Vrai uniquement quand un glisser-déposer transporte de vrais fichiers OS (jamais du texte). */
export function hasDraggedFiles(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  if (data.files && data.files.length > 0) return true;
  if (Array.from(data.items ?? []).some((item) => item.kind === "file")) return true;
  return Array.from(data.types ?? []).includes("Files");
}

/** Extrait tous les fichiers d'un `DataTransfer` (dépôt ou presse-papier). */
export function extractDroppedFiles(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const direct = Array.from(data.files ?? []);
  if (direct.length > 0) return direct;
  return Array.from(data.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

/**
 * Répartit les fichiers déposés selon la zone ciblée :
 * - `body` : images compatibles inline (`cid:`) dans le corps, tout autre fichier en pièce jointe.
 * - `attachment` (ou touche Shift) : tout en pièce jointe, y compris les images.
 */
export function partitionDroppedFiles(
  files: readonly File[],
  zone: ComposeDropZone,
  forceAttachment = false,
): { inlineImages: File[]; attachments: File[] } {
  if (zone === "attachment" || forceAttachment) {
    return { inlineImages: [], attachments: [...files] };
  }
  const inlineImages: File[] = [];
  const attachments: File[] = [];
  for (const file of files) {
    if (isInlineImageFile(file)) inlineImages.push(file);
    else attachments.push(file);
  }
  return { inlineImages, attachments };
}
