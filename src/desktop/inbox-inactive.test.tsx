import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

const rows = () => Array.from(document.querySelectorAll<HTMLElement>("[data-mail-row]"));

beforeEach(() => {
  window.localStorage.clear();
});

describe("DesktopInbox hors vue Courrier", () => {
  it("ignore Échap quand la vue Réglages est active", async () => {
    window.history.replaceState(null, "", "?desktop");
    render(<App />);
    await waitFor(() => expect(rows().length).toBeGreaterThan(2), { timeout: 5000 });

    fireEvent.click(rows()[0] as HTMLElement);
    await waitFor(() => expect(screen.getByRole("button", { name: "Répondre" })).toBeTruthy());

    fireEvent.click(screen.getByTitle("Réglages"));
    await waitFor(() => expect(screen.getByRole("navigation", { name: "Sections des réglages" })).toBeTruthy());

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    window.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);

    fireEvent.click(screen.getByTitle("Courrier"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Répondre" })).toBeTruthy());
  });
});
