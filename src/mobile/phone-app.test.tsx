import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PhoneApp } from "@/mobile/phone-app";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: () => Promise.resolve({ unregister: async () => {} }),
  getVersion: async () => "0.0.0-test",
}));
vi.mock("@tauri-apps/plugin-process", () => ({
  exit: vi.fn(async () => {}),
  relaunch: vi.fn(async () => {}),
}));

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

function mount() {
  return render(
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>
            <PhoneApp />
          </MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>,
  );
}

const activeTab = () =>
  document.querySelector<HTMLElement>('[aria-current="page"]')?.getAttribute("aria-label");

beforeEach(() => {
  window.localStorage.clear();
  Element.prototype.scrollTo = function (this: Element) {};
  Element.prototype.scrollIntoView = function (this: Element) {};
});

describe("navigation mobile · swipe d'onglets supprimé (#104)", () => {
  it("un geste horizontal ne change pas d'onglet, le dock reste seul maître", async () => {
    mount();
    await waitFor(() => expect(activeTab()).toBe("Boîte"));

    const pane = screen.getByTestId("tab-pane");
    // Un grand swipe vers la gauche : l'ancien code passait à l'agenda.
    fireEvent.pointerDown(pane, { clientX: 300, clientY: 400, pointerType: "touch", button: 0 });
    fireEvent.pointerMove(pane, { clientX: 120, clientY: 402, pointerType: "touch" });
    fireEvent.pointerMove(pane, { clientX: 40, clientY: 403, pointerType: "touch" });
    fireEvent.pointerUp(pane, { clientX: 40, clientY: 403, pointerType: "touch" });

    expect(activeTab()).toBe("Boîte");

    // Le dock, lui, navigue toujours.
    fireEvent.click(screen.getByRole("button", { name: "Agenda" }));
    await waitFor(() => expect(activeTab()).toBe("Agenda"));
  });
});

describe("onglets mobiles différés", () => {
  it("ne monte les réglages qu'à la première visite et conserve la section au retour", async () => {
    mount();
    const pane = screen.getByTestId("tab-pane");
    const settings = pane.firstElementChild!.lastElementChild!;
    expect(settings.hasAttribute("inert")).toBe(true);
    expect(settings.childElementCount).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Réglages" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Apparence/ }));
    const back = screen.getByRole("button", { name: "Retour aux réglages" });
    fireEvent.click(screen.getByRole("button", { name: "Boîte" }));
    expect(back.closest("[inert]")).toBe(settings);
    fireEvent.click(screen.getByRole("button", { name: "Réglages" }));
    expect(screen.getByRole("button", { name: "Retour aux réglages" })).toBe(back);
    expect(back.closest("[inert]")).toBeNull();
  });
});

describe("couches et historique · retour attendu", () => {
  it("un popstate attendu ne referme pas une couche rouverte entre-temps", async () => {
    mount();
    await waitFor(() => expect(activeTab()).toBe("Boîte"));

    // Le back() du navigateur est différé : on le neutralise pour piloter le popstate.
    const pushState = vi.spyOn(window.history, "pushState");
    vi.spyOn(window.history, "back").mockImplementation(() => {});

    fireEvent.click(screen.getByRole("button", { name: "Rechercher" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Fermer la recherche" })).toBeTruthy());
    expect(pushState).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Fermer la recherche" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Fermer la recherche" })).toBeNull());

    // Rouverte avant que le popstate du back() n'arrive : pas de pushState en vol.
    fireEvent.click(screen.getByRole("button", { name: "Rechercher" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Fermer la recherche" })).toBeTruthy());
    expect(pushState).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));

    expect(screen.getByRole("button", { name: "Fermer la recherche" })).toBeTruthy();
    expect(pushState).toHaveBeenCalledTimes(2);
  });
});