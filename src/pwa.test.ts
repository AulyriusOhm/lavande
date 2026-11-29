import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const PUBLIC = path.resolve(process.cwd(), "public");
const INDEX = path.join(process.cwd(), "index.html");

type Icon = { src: string; sizes: string; type: string; purpose?: string };

type Manifest = {
  name: string;
  short_name: string;
  description: string;
  lang: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: Icon[];
};

const text = (file: string) => readFileSync(file, "utf8");

const manifest = JSON.parse(text(path.join(PUBLIC, "manifest.webmanifest"))) as Manifest;

/** Dimensions lues dans l'en-tête IHDR : le manifeste les déclare, le fichier doit suivre. */
function pngSize(src: string): { width: number; height: number } {
  const bytes = readFileSync(path.join(PUBLIC, src));
  expect(bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
  expect(bytes.subarray(12, 16).toString("latin1")).toBe("IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function icon(sizes: string, purpose: string): Icon {
  const found = manifest.icons.find((entry) => entry.sizes === sizes && entry.purpose === purpose);
  if (found === undefined) throw new Error(`icône ${sizes} ${purpose} absente du manifeste`);
  return found;
}

describe("manifeste PWA", () => {
  it("décrit l'application installable", () => {
    expect(manifest.name).toBe("Lavande");
    expect(manifest.short_name).toBe("Lavande");
    expect(manifest.description).toContain("mail");
    expect(manifest.lang).toBe("fr");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("fournit les icônes 192, 512 et une variante maskable", () => {
    const expected = [
      icon("192x192", "any"),
      icon("512x512", "any"),
      icon("512x512", "maskable"),
    ];

    expect(manifest.icons).toHaveLength(expected.length);
    for (const entry of manifest.icons) {
      expect(entry.type).toBe("image/png");
      const [width, height] = entry.sizes.split("x").map(Number);
      expect(pngSize(entry.src)).toEqual({ width, height });
    }
  });
});

describe("index.html · installation", () => {
  const html = text(INDEX);

  it("déclare le manifeste et les métadonnées d'application", () => {
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<meta name="theme-color"');
    expect(html).toContain('<meta name="mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(html).toContain('name="apple-mobile-web-app-status-bar-style"');
  });

  it("pose une icône iOS existante et de la bonne taille", () => {
    const touch = /<link rel="apple-touch-icon" sizes="(\d+)x\1" href="([^"]+)" \/>/.exec(html);
    expect(touch).not.toBeNull();
    const [, size, href] = touch as RegExpExecArray;
    expect(pngSize(href)).toEqual({ width: Number(size), height: Number(size) });
  });
});
