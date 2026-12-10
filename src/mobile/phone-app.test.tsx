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