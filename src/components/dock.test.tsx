import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Dock, type TabId } from "@/components/dock";
import { haptic } from "@/lib/haptics";
import { isNativeShell } from "@/lib/native";
import { PrefsProvider } from "@/lib/prefs";

vi.mock("@/lib/native", () => ({ isNativeShell: vi.fn(() => false) }));
vi.mock("@/lib/haptics", () => ({ haptic: vi.fn() }));

function renderDock(active: TabId = "inbox", readOnly = false) {
  const actions = {
    onChange: vi.fn(),
    onCompose: vi.fn(),
    onNewTask: vi.fn(),
    onNewEvent: vi.fn(),
  };
  render(
    <PrefsProvider>
      <Dock active={active} readOnly={readOnly} {...actions} />
    </PrefsProvider>,
  );
  return actions;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.resetAllMocks();
});

describe("Dock", () => {
  it("affiche tous les libellés, distingue la page active et sépare le FAB de la navigation", () => {
    const { onChange } = renderDock();
    const nav = screen.getByRole("navigation", { name: "Navigation principale" });
    const tabs = within(nav).getAllByRole("button");
    expect(tabs.map((button) => button.textContent)).toEqual([
      "Courrier", "Agenda", "Planification", "Réglages",
    ]);
    expect(within(nav).getByRole("button", { current: "page" })).toBe(tabs[0]);
    expect(nav.contains(screen.getByLabelText("Nouveau message"))).toBe(false);
    fireEvent.click(tabs[2]);
    expect(onChange).toHaveBeenCalledWith("planning");
  });

  it("ne propose pas les modules désactivés", () => {
    window.localStorage.setItem("lavande.prefs", JSON.stringify({ calendarEnabled: false, planningEnabled: false }));
    renderDock();
    expect(screen.queryByText("Agenda")).toBeNull();
    expect(screen.queryByText("Planification")).toBeNull();
    expect(within(screen.getByRole("navigation")).getAllByRole("button")).toHaveLength(2);
  });

  it("garde le shadow et le scale du FAB hors coquille native", () => {
    renderDock();
    const button = screen.getByLabelText("Nouveau message");
    expect(button.className).toContain("shadow-");
    expect(button.className).toContain("motion-safe:active:scale-90");
  });

  it("garde les coins arrondis sans ombre ni animation dans la WebView Android", () => {
    vi.mocked(isNativeShell).mockReturnValue(true);
    renderDock();
    const button = screen.getByLabelText("Nouveau message");
    expect(button.className).not.toContain("shadow-");
    expect(button.className).not.toContain("active:scale");
    expect(button.className).not.toContain("transition-transform");
    expect(button.className).toContain("rounded-[18px]");
    expect(button.className).toContain("overflow-hidden");
    expect(button.className).toContain("bg-accent");
    expect(button.parentElement?.getAttribute("style")).toBeNull();
  });

  it.each([
    ["inbox", "Nouveau message", "onCompose"],
    ["calendar", "Nouveau rendez-vous", "onNewEvent"],
    ["planning", "Nouvelle tâche", "onNewTask"],
  ] as const)("vibre puis lance l'action de %s", (tab, label, action) => {
    vi.mocked(isNativeShell).mockReturnValue(true);
    const actions = renderDock(tab);
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(haptic).toHaveBeenCalledWith("medium");
    expect(haptic).toHaveBeenCalledBefore(actions[action]);
    expect(actions[action]).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["settings", false],
    ["inbox", true],
    ["calendar", true],
    ["planning", true],
  ] as const)("masque le FAB sur %s (lecture seule : %s)", (tab, readOnly) => {
    renderDock(tab, readOnly);
    expect(screen.queryByRole("button", { name: /^Nouve/ })).toBeNull();
  });
});
