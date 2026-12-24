import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "@/App";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

type ChangeListener = (event: { matches: boolean; media: string }) => void;

const ORIGINAL_MATCH_MEDIA = window.matchMedia;

function installViewport(width: number) {
  let current = width;
  vi.stubGlobal("innerWidth", width);
  Element.prototype.scrollTo ??= () => {};
  const listeners = new Map<string, Set<ChangeListener>>();

  const matches = (media: string) => {
    const max = /max-width:\s*(\d+)px/.exec(media);
    if (max) return current <= Number(max[1]);
    const min = /min-width:\s*(\d+)px/.exec(media);
    if (min) return current >= Number(min[1]);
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
        const registered = listeners.get(media) ?? new Set<ChangeListener>();
        registered.add(listener);
        listeners.set(media, registered);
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
    resize(next: number) {
      current = next;
      vi.stubGlobal("innerWidth", next);
      act(() => {
        for (const [media, registered] of listeners) {
          for (const listener of registered) listener({ matches: matches(media), media });
        }
      });
    },
  };
}

const rows = () => Array.from(document.querySelectorAll<HTMLElement>("[data-mail-row]"));
const inbox = () => screen.getByTestId("desktop-inbox");
const scope = () => screen.queryByTestId("inbox-scope");
const foldersRail = () => screen.queryByRole("complementary");
const reader = () => screen.queryByRole("region", { name: "Panneau de lecture" });

async function openDesktop(width: number) {
  const viewport = installViewport(width);
  window.history.replaceState(null, "", "?desktop");
  render(<App />);
  await waitFor(() => expect(document.querySelector("[data-desktop]")).toBeTruthy(), { timeout: 5000 });
  await waitFor(() => expect(rows().length).toBeGreaterThan(2));
  return viewport;
}

afterEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: ORIGINAL_MATCH_MEDIA,
  });
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("Boîte PC · reflow aux points de rupture", () => {
  it("garde les trois colonnes au-dessus de 1100 px", async () => {
    await openDesktop(1440);

    expect(inbox().dataset.tier).toBe("wide");
    expect(inbox().style.gridTemplateColumns).toBe("248px 8px 420px 8px minmax(0px, 1fr)");
    expect(scope()).toBeNull();
    expect(foldersRail()).toBeTruthy();
  });

  it("passe à deux colonnes et range les dossiers dans un sélecteur entre 800 et 1099 px", async () => {
    await openDesktop(900);

    expect(inbox().dataset.tier).toBe("medium");
    expect(inbox().className).toContain("grid-cols-[minmax(0,360px)_minmax(0,1fr)]");
    expect(scope()).toBeTruthy();
    expect(screen.getByLabelText("Dossier")).toBeTruthy();
    expect(screen.getByLabelText("Compte")).toBeTruthy();
  });

  it("préserve la place du lecteur à la taille d'ouverture", async () => {
    await openDesktop(1100);
    expect(inbox().style.gridTemplateColumns).toBe("218px 6px 364px 6px minmax(0px, 1fr)");
  });

  it("conserve le mail ouvert à 799 px et au retour à 800 px, sans modifier l’historique", async () => {
    const viewport = await openDesktop(800);
    const first = rows()[0];
    const historyLength = window.history.length;
    fireEvent.click(first);
    await waitFor(() => expect(first.getAttribute("aria-current")).toBe("true"));
    viewport.resize(799);
    await screen.findByTestId("tab-pane", {}, { timeout: 5000 });
    expect(screen.queryByTestId("desktop-inbox")).toBeNull();
    expect(screen.getByLabelText("Retour")).toBeTruthy();
    expect(window.history.length).toBe(historyLength);
    viewport.resize(800);
    await waitFor(() => expect(inbox().dataset.tier).toBe("medium"));
    expect(reader()).toBeTruthy();
    expect(rows()[0].getAttribute("aria-current")).toBe("true");
  });

  it("utilise la navigation mobile dès le démarrage et conserve l’onglet en agrandissant", async () => {
    const viewport = await openDesktop(380);
    expect(screen.getByTestId("tab-pane")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Agenda" }));
    viewport.resize(1280);
    await waitFor(() => expect(screen.queryByTestId("tab-pane")).toBeNull());
    expect(window.location.hash).toBe("#calendar");
    expect(screen.getByRole("button", { name: "Agenda" }).getAttribute("aria-current")).toBe("page");
  });

  it("attend la fermeture d’un formulaire avant de changer de disposition", async () => {
    const viewport = await openDesktop(380);
    fireEvent.click(screen.getByRole("button", { name: "Agenda" }));
    const trigger = screen.getByRole("button", { name: "Nouveau rendez-vous" });
    trigger.focus();
    fireEvent.click(trigger);
    const title = screen.getByPlaceholderText("Titre du rendez-vous");
    expect(document.activeElement).toBe(title);
    fireEvent.change(title, { target: { value: "Point maquettes" } });
    viewport.resize(1100);
    expect(screen.getByDisplayValue("Point maquettes")).toBe(title);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("tab-pane")).toBeNull());
    expect(window.location.hash).toBe("#calendar");
  });

  it("suit le redimensionnement sans perdre la navigation au clavier", async () => {
    const viewport = await openDesktop(1440);
    const first = rows()[0]?.dataset.mailRow;

    for (const width of [1024, 900, 859, 800, 1100, 1280]) {
      viewport.resize(width);
      expect(inbox().dataset.tier, `largeur ${width}px`).toBe(
        width >= 1100 ? "wide" : "medium",
      );
      expect(rows().length, `largeur ${width}px`).toBeGreaterThan(2);
    }

    fireEvent.keyDown(window, { key: "ArrowDown" });
    await waitFor(() =>
      expect(document.querySelector<HTMLElement>('[data-mail-row][aria-current="true"]')?.dataset.mailRow).toBe(first),
    );
  });
});
