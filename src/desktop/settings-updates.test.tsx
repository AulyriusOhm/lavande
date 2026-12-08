import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DesktopSettings } from "@/desktop/settings";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";

const stored = () => JSON.parse(window.localStorage.getItem("lavande.prefs") ?? "{}") as Record<string, unknown>;
const updates = () => (stored().updates ?? {}) as { autoCheck?: boolean; intervalHours?: number };

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 204, text: async () => "", json: async () => ({}) }) as unknown as Response),
  );
});

function renderSettings() {
  return render(
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>
            <DesktopSettings />
          </MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>,
  );
}

function openSection(label: string) {
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "Sections des réglages" })).getByRole("button", { name: label }),
  );
}

const toggle = () => screen.getByRole("switch", { name: /Vérification automatique/ });
const chip = (label: string) => screen.getByRole("button", { name: label });

describe("Réglages PC · vérification des mises à jour", () => {
  it("active la vérification automatique et propose 24 h par défaut", () => {
    renderSettings();
    openSection("Mise à jour");

    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(chip("24 h").getAttribute("aria-pressed")).toBe("true");
    expect(chip("7 j")).toBeTruthy();
  });

  it("coupe la vérification et masque la fréquence", async () => {
    renderSettings();
    openSection("Mise à jour");

    fireEvent.click(toggle());

    await waitFor(() => expect(updates().autoCheck).toBe(false));
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("button", { name: "24 h" })).toBeNull();
    expect(screen.queryByText("Fréquence de vérification")).toBeNull();
  });

  it("change la fréquence et la persiste", async () => {
    renderSettings();
    openSection("Mise à jour");

    fireEvent.click(chip("6 h"));

    await waitFor(() => expect(updates().intervalHours).toBe(6));
    expect(chip("6 h").getAttribute("aria-pressed")).toBe("true");
    expect(chip("24 h").getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(chip("7 j"));
    await waitFor(() => expect(updates().intervalHours).toBe(168));
  });

  it("affiche l'historique des patchnotes avec la version installée dépliée", () => {
    renderSettings();
    openSection("Mise à jour");

    const history = screen.getByTestId("release-history");
    expect(within(history).getByText("Historique des versions")).toBeTruthy();
    expect(within(history).getByText("Installée")).toBeTruthy();
  });
});
