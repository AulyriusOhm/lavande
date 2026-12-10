import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ConnectionState } from "@/lib/connection";

const {
  readConnection,
  pairWithServer,
  redeemPairingCode,
  commitServerConnection,
  disconnectFromServer,
  relaunch,
  shell,
} = vi.hoisted(() => ({
  readConnection: vi.fn(),
  pairWithServer: vi.fn(),
  redeemPairingCode: vi.fn(),
  commitServerConnection: vi.fn(),
  disconnectFromServer: vi.fn(),
  relaunch: vi.fn(),
  shell: { on: true },
}));

vi.mock("@/lib/connection", () => ({
  CODE_LENGTH: 6,
  connectionReady: Promise.resolve(),
  connectionMode: () => "local",
  isRemote: () => false,
  remoteServerUrl: () => null,
  inTauriShell: () => shell.on,
  subscribeConnection: () => () => {},
  readConnection,
  pairWithServer,
  redeemPairingCode,
  commitServerConnection,
  disconnectFromServer,
}));

vi.mock("@tauri-apps/plugin-process", () => ({ relaunch }));

const { ServerConnection } = await import("@/components/server-connection");

const LOCAL: ConnectionState = { mode: "local", serverUrl: null, hasToken: false };
const REMOTE: ConnectionState = { mode: "remote", serverUrl: "https://lavande.exemple", hasToken: true };

const connectButton = () => screen.getByRole("button", { name: /connecter/i });

function fillForm(url = "https://lavande.exemple", code = "ABC123") {
  fireEvent.change(screen.getByLabelText("URL du serveur"), { target: { value: url } });
  fireEvent.change(screen.getByLabelText("Code d'appairage"), { target: { value: code } });
}

beforeEach(() => {
  readConnection.mockReset();
  pairWithServer.mockReset();
  disconnectFromServer.mockReset();
  relaunch.mockReset();
  shell.on = true;
  readConnection.mockResolvedValue(LOCAL);
  // Le plugin de processus est absent de ce banc : le message demande le redémarrage.
  relaunch.mockRejectedValue(new Error("plugin absent"));
});

describe("ServerConnection · état local", () => {
  it("appaire avec l'URL et le code saisis, puis invite à redémarrer", async () => {
    pairWithServer.mockResolvedValue(REMOTE);
    render(<ServerConnection variant="desktop" />);

    await screen.findByText("Mode local");
    fillForm();
    fireEvent.click(connectButton());

    await waitFor(() =>
      expect(pairWithServer).toHaveBeenCalledWith("https://lavande.exemple", "ABC123"),
    );
    await screen.findByText("Redémarre Lavande pour appliquer le nouveau mode.");
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Connecté au serveur")).toBeTruthy();
  });

  it("le code doit faire six caractères avant d'autoriser l'envoi", async () => {
    render(<ServerConnection />);
    await screen.findByText("Mode local");
    fillForm("https://lavande.exemple", "ABC");

    expect((connectButton() as HTMLButtonElement).disabled).toBe(true);
    fillForm("https://lavande.exemple", "ABC123");
    expect((connectButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("code refusé : le message du serveur reste affiché", async () => {
    pairWithServer.mockRejectedValue(new Error("code d'appairage inconnu, expiré ou déjà utilisé"));
    render(<ServerConnection variant="desktop" />);

    await screen.findByText("Mode local");
    fillForm();
    fireEvent.click(connectButton());

    await screen.findByText("code d'appairage inconnu, expiré ou déjà utilisé");
    expect(screen.getByText("Mode local")).toBeTruthy();
  });

  it("URL invalide : l'erreur remonte sans changement d'état", async () => {
    pairWithServer.mockRejectedValue(new Error("URL serveur invalide : http(s)://hôte attendu"));
    render(<ServerConnection variant="desktop" />);

    await screen.findByText("Mode local");
    fillForm("lavande.exemple");
    fireEvent.click(connectButton());

    await screen.findByText("URL serveur invalide : http(s)://hôte attendu");
  });
});

describe("ServerConnection · état remote", () => {
  it("affiche le serveur appairé et demande confirmation avant la déconnexion", async () => {
    readConnection.mockResolvedValue(REMOTE);
    disconnectFromServer.mockResolvedValue(undefined);
    render(<ServerConnection variant="desktop" />);

    await screen.findByText("Connecté au serveur");
    expect(screen.getByText("https://lavande.exemple")).toBeTruthy();
    expect(screen.queryByLabelText("Code d'appairage")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /déconnecter du serveur/i }));
    expect(disconnectFromServer).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /confirmer la déconnexion/i }));

    await waitFor(() => expect(disconnectFromServer).toHaveBeenCalledTimes(1));
    await screen.findByText("Mode local");
    await screen.findByText("Redémarre Lavande pour appliquer le nouveau mode.");
  });
});

describe("ServerConnection · hors coquille", () => {
  it("ne rend rien dans un navigateur", async () => {
    shell.on = false;
    const { container } = render(<ServerConnection />);
    await waitFor(() => expect(readConnection).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });
});
