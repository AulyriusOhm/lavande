import { describe, expect, it } from "vitest";
import {
  hasDraggedFiles,
  isInlineImageFile,
  partitionDroppedFiles,
} from "@/lib/compose-drop";

function fakeFile(name: string, type: string): File {
  return new File(["contenu"], name, { type });
}

describe("compose-drop", () => {
  it("reconnaît uniquement les formats d'image inline transportés en CID", () => {
    expect(isInlineImageFile(fakeFile("photo.png", "image/png"))).toBe(true);
    expect(isInlineImageFile(fakeFile("photo.jpg", "image/jpeg"))).toBe(true);
    expect(isInlineImageFile(fakeFile("anim.gif", "image/gif"))).toBe(true);
    expect(isInlineImageFile(fakeFile("shot.webp", "image/webp"))).toBe(true);
    expect(isInlineImageFile(fakeFile("vector.svg", "image/svg+xml"))).toBe(false);
    expect(isInlineImageFile(fakeFile("devis.pdf", "application/pdf"))).toBe(false);
  });

  it("répartit intelligemment les fichiers selon la zone et la touche Shift", () => {
    const png = fakeFile("capture.png", "image/png");
    const pdf = fakeFile("facture.pdf", "application/pdf");
    const svg = fakeFile("logo.svg", "image/svg+xml");

    // Zone corps : PNG inline, PDF et SVG en pièces jointes
    const onBody = partitionDroppedFiles([png, pdf, svg], "body");
    expect(onBody.inlineImages).toEqual([png]);
    expect(onBody.attachments).toEqual([pdf, svg]);

    // Zone pièces jointes : tout en pièces jointes, y compris le PNG
    const onAttach = partitionDroppedFiles([png, pdf], "attachment");
    expect(onAttach.inlineImages).toEqual([]);
    expect(onAttach.attachments).toEqual([png, pdf]);

    // Shift maintenu dans le corps : force tout en pièce jointe
    const withShift = partitionDroppedFiles([png, pdf], "body", true);
    expect(withShift.inlineImages).toEqual([]);
    expect(withShift.attachments).toEqual([png, pdf]);
  });

  it("distingue un glisser de fichiers d'un glisser de texte", () => {
    expect(hasDraggedFiles({ types: ["Files"], files: [], items: [] } as unknown as DataTransfer)).toBe(true);
    expect(hasDraggedFiles({ types: ["text/plain"], files: [], items: [] } as unknown as DataTransfer)).toBe(false);
    expect(hasDraggedFiles(null)).toBe(false);
  });
});
