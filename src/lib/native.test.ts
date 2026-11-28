import { describe, expect, it } from "vitest";
import { resolveShell } from "@/lib/native";

const DESKTOP_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/156.0 Safari/537.36";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/156.0 Mobile Safari/537.36";

describe("coquille affichée", () => {
  it("navigateur sans paramètre : maquette mobile encadrée", () => {
    expect(resolveShell({ search: "", tauri: false, userAgent: DESKTOP_UA })).toBe("stage");
  });

  it("navigateur avec ?desktop : vue PC", () => {
    expect(resolveShell({ search: "?desktop", tauri: false, userAgent: DESKTOP_UA })).toBe("desktop");
  });

  it("navigateur avec ?app : plein écran mobile", () => {
    expect(resolveShell({ search: "?app", tauri: false, userAgent: DESKTOP_UA })).toBe("native");
  });

  it("app packagée de bureau : vue PC par défaut", () => {
    expect(resolveShell({ search: "", tauri: true, userAgent: DESKTOP_UA })).toBe("desktop");
  });

  it("app packagée Android : plein écran mobile", () => {
    expect(resolveShell({ search: "", tauri: true, userAgent: ANDROID_UA })).toBe("native");
  });

  it("?desktop force la vue PC même dans la coquille Android", () => {
    expect(resolveShell({ search: "?desktop", tauri: true, userAgent: ANDROID_UA })).toBe("desktop");
  });

  it("webmail sur navigateur de bureau : vue PC, pas la maquette", () => {
    expect(resolveShell({ search: "", tauri: false, userAgent: DESKTOP_UA, webmail: true })).toBe("desktop");
  });

  it("webmail sur mobile : plein écran sans cadre", () => {
    expect(resolveShell({ search: "", tauri: false, userAgent: ANDROID_UA, webmail: true })).toBe("native");
    expect(
      resolveShell({
        search: "",
        tauri: false,
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
        webmail: true,
      }),
    ).toBe("native");
  });

  it("webmail : ?app et ?desktop restent prioritaires", () => {
    expect(resolveShell({ search: "?app", tauri: false, userAgent: DESKTOP_UA, webmail: true })).toBe("native");
    expect(resolveShell({ search: "?desktop", tauri: false, userAgent: ANDROID_UA, webmail: true })).toBe("desktop");
  });
});
