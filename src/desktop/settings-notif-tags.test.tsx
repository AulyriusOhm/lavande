import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DesktopSettings } from "@/desktop/settings";
import { SettingsScreen } from "@/screens/settings-screen";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";

/** #90 : un interrupteur par tag de décision, baseline selon le mode. */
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

const newsletter = () => screen.getByRole("switch", { name: /Newsletter/ });
const security = () => screen.getByRole("switch", { name: /Alerte de sécurité/ });

beforeEach(() => {
  vi.unstubAllEnvs();
  window.localStorage.clear();
  Element.prototype.scrollIntoView = function (this: Element) {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 204, text: async () => "", json: async () => ({}) }) as unknown as Response),
  );
});

describe("Réglages · notifications par catégorie (#90)", () => {
  it("PC : la baseline suit le mode et un clic pose un réglage explicite", async () => {
    vi.stubEnv("VITE_MAIL_BACKEND", "local");
    render(providers(<DesktopSettings />));

    const nav = screen.getByRole("navigation", { name: "Sections des réglages" });
    fireEvent.click(within(nav).getByRole("button", { name: "Intelligence artificielle" }));

    // Mode « Toutes » par défaut : tout notifie, Newsletter incluse.
    await waitFor(() => expect(newsletter().getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(newsletter());
    expect(newsletter().getAttribute("aria-checked")).toBe("false");

    // Mode intelligent : la baseline change (sécurité oui, newsletter non),
    // le réglage explicite posé sur Newsletter reste.
    fireEvent.click(screen.getByRole("button", { name: "Intelligentes" }));
    expect(security().getAttribute("aria-checked")).toBe("true");
    expect(newsletter().getAttribute("aria-checked")).toBe("false");
  });

  it("mobile : les interrupteurs vivent dans le groupe IA", async () => {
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

    fireEvent.click(screen.getByRole("button", { name: /^IA/ }));

    await waitFor(() => expect(newsletter().getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(newsletter());
    expect(newsletter().getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/Codes TOTP toujours notifiés, spam jamais/)).toBeTruthy();
  });
});