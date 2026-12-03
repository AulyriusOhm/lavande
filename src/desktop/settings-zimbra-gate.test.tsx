import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DesktopSettings } from "@/desktop/settings";
import { SettingsScreen } from "@/screens/settings-screen";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";

/**
 * #92 : sans compte à mot de passe, rien de Zimbra dans l'UI. Un seul compte
 * OAuth (Google) est connecté : la section « Filtres & absence » disparaît.
 */
const OAUTH_ACCOUNTS = [
  {
    id: "gmail",
    label: "Google",
    email: "roman@gmail.com",
    username: "roman@gmail.com",
    imap: { host: "imap.gmail.com", port: 993, encryption: "tls" },
    smtp: { host: "smtp.gmail.com", port: 465, encryption: "tls" },
    folders: 1,
    auth_kind: "oauth2",
  },
];

function stubDaemon() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), "http://localhost");
      const known = pathname.endsWith("/api/accounts")
        ? OAUTH_ACCOUNTS
        : pathname.endsWith("/folders") || pathname.endsWith("/folder-counts")
          ? []
          : null;
      return {
        ok: true,
        status: known === null ? 204 : 200,
        text: async () => (known === null ? "" : JSON.stringify(known)),
        json: async () => known ?? {},
      } as unknown as Response;
    }),
  );
}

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

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("VITE_MAIL_BACKEND", "local");
  window.localStorage.clear();
  Element.prototype.scrollIntoView = function (this: Element) {};
  stubDaemon();
});

describe("UI Zimbra conditionnelle (#92)", () => {
  it("PC : ni section ni entrée de sommaire sans compte à mot de passe", async () => {
    render(providers(<DesktopSettings />));

    const nav = screen.getByRole("navigation", { name: "Sections des réglages" });
    await waitFor(() => expect(within(nav).getByRole("button", { name: "Comptes" })).toBeTruthy());
    await waitFor(() => expect(screen.getByText("roman@gmail.com")).toBeTruthy());

    expect(within(nav).queryByRole("button", { name: "Filtres & absence" })).toBeNull();
    expect(document.getElementById("reglages-messagerie")).toBeNull();
  });

  it("mobile : le groupe Comptes n'affiche pas Filtres & absence", async () => {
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

    fireEvent.click(screen.getByRole("button", { name: /^Comptes/ }));
    await waitFor(() => expect(screen.getAllByText("roman@gmail.com").length).toBeGreaterThan(0));

    expect(screen.queryByText("Filtres & absence")).toBeNull();
    expect(screen.queryByTestId("zimbra-filters")).toBeNull();
  });
});