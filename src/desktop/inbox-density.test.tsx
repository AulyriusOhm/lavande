import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import App from "@/App";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

if (!window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) => ({
      media,
      matches: false,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

const previews = (clamp: 1 | 2) =>
  document.querySelectorAll(`[data-testid="desktop-inbox"] p.line-clamp-${clamp}`).length;

const rowOf = (threadId: string) =>
  document.querySelector<HTMLElement>(`[data-mail-row="${threadId}"]`)?.parentElement ?? null;

async function openDesktop() {
  window.history.replaceState(null, "", "?desktop");
  render(<App />);
  await waitFor(() => expect(document.querySelectorAll("[data-mail-row]").length).toBeGreaterThan(3), {
    timeout: 5000,
  });
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("boîte de réception PC · densité", () => {
  it("n'affiche plus le bouton « Affichage compact » dans la BAL", async () => {
    await openDesktop();
    expect(screen.queryByRole("button", { name: "Affichage compact" })).toBeNull();
  });

  it("applique la densité compacte depuis les préférences et resserre la troisième ligne", async () => {
    await openDesktop();
    expect(previews(2)).toBeGreaterThan(0);
    expect(previews(1)).toBe(0);
  });

  it("resserre les cartes, le titre et les avatars quand mailDensity vaut compact", async () => {
    window.localStorage.setItem("lavande.prefs", JSON.stringify({ mailDensity: "compact" }));
    await openDesktop();

    expect(previews(2)).toBe(0);
    expect(previews(1)).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: /Boîte de réception/ }).className).toContain("text-[15px]");
    const compactStack = rowOf("perso:t-maquettes")!.querySelectorAll('span[class*="size-[28px]"]');
    expect(compactStack.length).toBe(2);
    expect(rowOf("perso:t-maquettes")!.className).not.toContain(
      "shadow-[0_10px_30px_-24px_var(--accent)]",
    );
    const bodyOf = (threadId: string) =>
      rowOf(threadId)!.querySelector<HTMLElement>('div[class*="pointer-events-none"]')!;
    expect(bodyOf("perso:t-maquettes").className).toContain("px-3");
    expect(bodyOf("perso:t-maquettes").className).toContain("py-2");
  });

  it("affiche un avatar de 40 px avec empilement et ombre teintée en confort", async () => {
    await openDesktop();

    const cozyStack = rowOf("perso:t-maquettes")!.querySelectorAll('span[class*="size-[34px]"]');
    expect(cozyStack.length).toBe(2);
    expect(rowOf("perso:t-maquettes")!.className).toContain(
      "shadow-[0_10px_30px_-24px_var(--accent)]",
    );
    const bodyOf = (threadId: string) =>
      rowOf(threadId)!.querySelector<HTMLElement>('div[class*="pointer-events-none"]')!;
    expect(bodyOf("perso:t-maquettes").className).toContain("px-3.5");
    expect(bodyOf("perso:t-maquettes").className).toContain("py-3");
  });

  it("n'affiche ni pastille de messages ni pastille de pièces jointes", async () => {
    await openDesktop();

    expect(screen.queryByText(/^\d+ messages$/)).toBeNull();
    expect(screen.queryByText(/pièce.*jointe/i)).toBeNull();
    expect(rowOf("perso:t-maquettes")!.textContent).not.toContain("messages");
  });

  it("n'agrège plus les participants : la ligne porte l'expéditeur seul", async () => {
    await openDesktop();

    const row = rowOf("perso:t-maquettes")!;
    expect(row.textContent).toContain("Marc Delaunay");
    expect(row.textContent).not.toContain("Camille Rousseau, Marc Delaunay");
    expect(row.querySelector("[aria-label]")?.getAttribute("aria-label")).not.toContain("messages");
  });

  it("masque la troisième ligne quand l'aperçu est coupé", async () => {
    window.localStorage.setItem("lavande.prefs", JSON.stringify({ mailPreview: "none" }));
    await openDesktop();

    expect(previews(2)).toBe(0);
    expect(previews(1)).toBe(0);
    expect(
      document.querySelectorAll('[data-testid="desktop-inbox"] p.line-clamp-2, [data-testid="desktop-inbox"] p.line-clamp-1')
        .length,
    ).toBe(0);
  });
});
