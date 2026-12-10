import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "@/App";
import { ThemeProvider } from "@/lib/theme";
import { PrefsProvider } from "@/lib/prefs";
import { PlanningProvider } from "@/lib/planning-store";
import { MailStoreProvider } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";
import { DesktopSettings } from "@/desktop/settings";
import { DEFAULT_ENVIRONMENTS } from "@/lib/environments";
import { DEFAULT_DECISION } from "@/lib/decision";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

type ChangeListener = (event: { matches: boolean; media: string }) => void;
const ORIGINAL_MATCH_MEDIA = window.matchMedia;

function installMedia(options: { width: number; portrait?: boolean }) {
  let { width, portrait = false } = options;
  const listeners = new Map<string, Set<ChangeListener>>();

  const matches = (media: string) => {
    if (media.includes("orientation: portrait")) return portrait;
    const max = /max-width:\s*(\d+)px/.exec(media);
    if (max) return width <= Number(max[1]);
    const min = /min-width:\s*(\d+)px/.exec(media);
    if (min) return width >= Number(min[1]);
    return false;
  };

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) => ({
      media,
      get matches() {
        return matches(media);
      },
      onchange: null,
      addEventListener: (type: string, listener: ChangeListener) => {
        if (type !== "change") return;
        const set = listeners.get(media) ?? new Set<ChangeListener>();
        set.add(listener);
        listeners.set(media, set);
      },
      removeEventListener: (_type: string, listener: ChangeListener) => {
        listeners.get(media)?.delete(listener);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });

  return {
    update(next: { width?: number; portrait?: boolean }) {
      if (next.width !== undefined) width = next.width;
      if (next.portrait !== undefined) portrait = next.portrait;
      act(() => {
        for (const [media, set] of listeners) {
          for (const listener of set) listener({ matches: matches(media), media });
        }
      });
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.classList.remove("dark", "amoled");
});

afterEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: ORIGINAL_MATCH_MEDIA,
  });
  window.localStorage.clear();
  document.documentElement.classList.remove("dark", "amoled");
});

describe("Refonte UI Desktop Lavande", () => {
  it("place le sélecteur d'environnement compact dans le rail au-dessus de Lavande sans badge PC", async () => {
    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({
        environments: { ...DEFAULT_ENVIRONMENTS, enabled: true },
        activeEnvironment: { id: "work" },
      }),
    );
    installMedia({ width: 1440, portrait: false });
    window.history.replaceState(null, "", "?desktop");
    render(<App />);

    await waitFor(() => expect(screen.getByTestId("desktop-inbox")).toBeTruthy());
    const rail = screen.getByRole("complementary");
    const envBar = within(rail).getByTestId("desktop-environment-bar");
    expect(envBar.dataset.variant).toBe("rail");
    expect(within(rail).getByText("Lavande")).toBeTruthy();
    expect(within(rail).queryByText("PC")).toBeNull();
  });

  it("segmente le lecteur en carte avec titre dynamique non tronqué et sans phrase statique sous les pièces jointes", async () => {
    installMedia({ width: 1440, portrait: false });
    window.history.replaceState(null, "", "?desktop");
    render(<App />);

    await waitFor(() => expect(document.querySelectorAll("[data-mail-row]").length).toBeGreaterThan(1));
    fireEvent.click(document.querySelectorAll<HTMLElement>("[data-mail-row]")[0]!);

    const card = await screen.findByTestId("mail-reader-card");
    expect(card).toBeTruthy();
    const reader = screen.getByRole("region", { name: "Panneau de lecture" });
    const heading = within(reader).getByRole("heading", { level: 1 });
    expect(heading.className).not.toContain("line-clamp-");
    expect(reader.textContent).not.toContain("Les fichiers sont relus sur le serveur");
    expect(reader.textContent).not.toContain("Fichier vérifié");
  });

  it("regroupe les catégories personnalisées dans un dossier repliable", async () => {
    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({
        decision: {
          ...DEFAULT_DECISION,
          enabled: true,
          provider: "neuralwatt",
          endpoint: "https://api.neuralwatt.com",
          model: "systemone",
          apiKey: "test-key",
          customCategories: [
            {
              id: "support-si",
              name: "Support SI",
              description: "Tickets support",
              color: "amber",
              excludeFromPriority: false,
              allowNotifications: true,
              cleanupEligible: false,
              folder: "SI & Infra",
            },
            {
              id: "certificats",
              name: "Certificats",
              description: "Alertes TLS",
              color: "emerald",
              excludeFromPriority: false,
              allowNotifications: true,
              cleanupEligible: false,
              folder: "SI & Infra",
            },
          ],
        },
      }),
    );
    installMedia({ width: 1440, portrait: false });
    window.history.replaceState(null, "", "?desktop");
    render(<App />);

    const folderBtn = await screen.findByTestId("cat-folder-SI & Infra");
    expect(folderBtn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /^Support SI/ })).toBeNull();

    fireEvent.click(folderBtn);
    expect(folderBtn.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: /^Support SI/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Certificats/ })).toBeTruthy();
  });

  it("en mode écran vertical : affiche toutes les conversations par défaut, puis split redimensionnable à l'ouverture d'un mail", async () => {
    installMedia({ width: 1080, portrait: true });
    window.history.replaceState(null, "", "?desktop");
    render(<App />);

    const inbox = await screen.findByTestId("desktop-inbox");
    expect(inbox.dataset.tier).toBe("portrait");
    expect(screen.getByTestId("portrait-topbar")).toBeTruthy();
    expect(screen.getByTestId("portrait-accounts-strip")).toBeTruthy();

    // Aucun mail ouvert → lecteur masqué, pas de séparateur horizontal
    const reader = screen.getByRole("region", { name: "Panneau de lecture" });
    expect(reader.className).toContain("hidden");
    expect(screen.queryByRole("separator", { name: "Hauteur de la liste des mails" })).toBeNull();

    // Clic sur une conversation → ouvre le split vertical redimensionnable
    await waitFor(() => expect(document.querySelectorAll("[data-mail-row]").length).toBeGreaterThan(1));
    fireEvent.click(document.querySelectorAll<HTMLElement>("[data-mail-row]")[0]!);

    await waitFor(() => expect(reader.className).not.toContain("hidden"));
    const splitter = screen.getByRole("separator", { name: "Hauteur de la liste des mails" });
    expect(splitter.getAttribute("aria-orientation")).toBe("horizontal");

    // Redimensionnement au clavier (flèche bas)
    const before = Number(splitter.getAttribute("aria-valuenow"));
    fireEvent.keyDown(splitter, { key: "ArrowDown" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBeGreaterThan(before);

    // Fermer le mail → retour à toutes les conversations plein écran
    fireEvent.click(screen.getByRole("button", { name: "Fermer le message" }));
    await waitFor(() => expect(reader.className).toContain("hidden"));
    expect(screen.queryByRole("separator", { name: "Hauteur de la liste des mails" })).toBeNull();
  });

  it("active le mode nuit AMOLED (Orchidée) depuis les Réglages et pose la classe .amoled en mode sombre", async () => {
    installMedia({ width: 1440, portrait: false });
    render(
      <ThemeProvider>
        <PrefsProvider>
          <PlanningProvider storage={createMemoryStorage()}>
            <MailStoreProvider>
              <DesktopSettings />
            </MailStoreProvider>
          </PlanningProvider>
        </PrefsProvider>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getAllByRole("button", { name: "Apparence" })[0]!);
    const amoledCheckbox = screen.getByLabelText(/Mode nuit AMOLED/) as HTMLInputElement;
    expect(amoledCheckbox.checked).toBe(false);
    expect(document.documentElement.classList.contains("amoled")).toBe(false);

    // En thème clair, cocher AMOLED sauvegarde le réglage sans forcer .amoled avant Orchidée
    fireEvent.click(amoledCheckbox);
    expect(amoledCheckbox.checked).toBe(true);
    expect(document.documentElement.classList.contains("amoled")).toBe(false);

    // Passer en Sombre (Orchidée) → active .dark.amoled
    fireEvent.click(screen.getByRole("button", { name: "Sombre" }));
    await waitFor(() => {
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.classList.contains("amoled")).toBe(true);
    });
  });
});
