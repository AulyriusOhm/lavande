import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { DesktopSettings } from "@/desktop/settings";
import { SettingsScreen } from "@/screens/settings-screen";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";

const FIELD = "Nombre de mails récents dont le corps est préchargé";

function providers(children: React.ReactNode) {
  return (
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>{children}</MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>
  );
}

const field = () => screen.getByLabelText(FIELD) as HTMLInputElement;

beforeEach(() => {
  vi.unstubAllEnvs();
  window.localStorage.clear();
  Element.prototype.scrollIntoView = function (this: Element) {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 204, text: async () => "", json: async () => ({}) }) as unknown as Response),
  );
});

describe("Réglages · corps des mails récents (#99)", () => {
  it("PC : le champ vit dans Synchronisation et borne la saisie", () => {
    vi.stubEnv("VITE_MAIL_BACKEND", "local");
    render(providers(<DesktopSettings />));

    const nav = screen.getByRole("navigation", { name: "Sections des réglages" });
    fireEvent.click(within(nav).getByRole("button", { name: "Synchronisation" }));

    expect(field().value).toBe("50");
    fireEvent.change(field(), { target: { value: "80" } });
    expect(field().value).toBe("80");
    expect(screen.getByText(/ouverture instantanée/).textContent).toContain("80");
    fireEvent.change(field(), { target: { value: "900" } });
    expect(field().value).toBe("500");
    fireEvent.change(field(), { target: { value: "0" } });
    expect(field().value).toBe("0");
    expect(screen.getByText(/Préchargement coupé/)).toBeTruthy();
  });

  it("mobile : le champ vit dans le groupe Synchronisation", () => {
    vi.stubEnv("VITE_MAIL_BACKEND", "demo");
    render(
      providers(
        <SettingsScreen
          mails={[]}
          account="all"
          onOpenAccounts={() => {}}
          onOpenPgp={() => {}}
          onOpenMcp={() => {}}
        />,
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: /^Synchronisation/ }));

    expect(field().value).toBe("50");
    fireEvent.change(field(), { target: { value: "120" } });
    expect(field().value).toBe("120");
    fireEvent.change(field(), { target: { value: "900" } });
    expect(field().value).toBe("500");
  });
});