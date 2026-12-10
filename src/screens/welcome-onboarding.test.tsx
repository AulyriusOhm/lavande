import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  WelcomeOnboarding,
  hasCompletedWelcome,
} from "@/screens/welcome-onboarding";

const shell = vi.hoisted(() => ({ tauri: false }));

vi.mock("@/lib/connection", () => ({
  inTauriShell: () => shell.tauri,
}));

const useDemo = vi.hoisted(() => vi.fn());

vi.mock("@/lib/store", () => ({
  useMailStore: () => ({ useDemo }),
}));

beforeEach(() => {
  window.localStorage.clear();
  shell.tauri = false;
  useDemo.mockReset();
});

describe("WelcomeOnboarding (#98)", () => {
  it("présente l'application et lance l'ajout de la première boîte mail", () => {
    const onAddAccount = vi.fn();
    render(<WelcomeOnboarding variant="desktop" onAddAccount={onAddAccount} />);

    expect(screen.getByText("Bienvenue dans Lavande")).toBeTruthy();
    expect(screen.getByText("Tes boîtes réunies")).toBeTruthy();
    expect(screen.getByText("Agenda & Kanban intégrés")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Connecter un serveur Lavande/ })).toBeNull();
    expect(hasCompletedWelcome()).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /Ajouter ma première boîte mail/ }));
    expect(onAddAccount).toHaveBeenCalledTimes(1);
    expect(hasCompletedWelcome()).toBe(true);
  });

  it("propose la connexion à un serveur Lavande dans l'application Tauri", () => {
    shell.tauri = true;
    const onConnectServer = vi.fn();
    render(
      <WelcomeOnboarding
        variant="desktop"
        onAddAccount={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Connecter un serveur Lavande/ }));
    expect(onConnectServer).toHaveBeenCalledTimes(1);
    expect(hasCompletedWelcome()).toBe(true);
  });
});
