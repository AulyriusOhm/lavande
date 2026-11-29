import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ServerDevice, ServerPairing } from "@/lib/api";

const { serverDevices, serverRevokeDevice, serverPairingCreate, notify } = vi.hoisted(() => ({
  serverDevices: vi.fn(),
  serverRevokeDevice: vi.fn(),
  serverPairingCreate: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  mailApi: { serverDevices, serverRevokeDevice, serverPairingCreate },
  errorText: (error: unknown) => (error instanceof Error ? error.message : "erreur inconnue"),
}));

vi.mock("@/lib/store", () => ({ useMailStore: () => ({ notify }) }));

vi.mock("qrcode", () => ({ toDataURL: vi.fn(async () => "data:image/png;base64,QRCONTENT") }));

const { DevicesSettings } = await import("@/components/devices-settings");

const CREATED = 1_760_000_000;
const SEEN = CREATED + 60;

const ACTIVE: ServerDevice = {
  id: "dev-1",
  name: "Portable",
  kind: "pc",
  created_at: CREATED,
  last_seen_at: SEEN,
  revoked_at: null,
};

const PHONE: ServerDevice = {
  id: "dev-2",
  name: "Téléphone",
  kind: "android",
  created_at: CREATED,
  last_seen_at: SEEN,
  revoked_at: SEEN + 30,
};

const pairing = (expiresIn: number): ServerPairing => ({
  code: "ABC123",
  expires_at: Math.floor(Date.now() / 1000) + expiresIn,
  ttl_seconds: 180,
  qr_payload: '{"server":"https://lavande.lanro.eu","code":"ABC123"}',
});

beforeEach(() => {
  serverDevices.mockResolvedValue({ devices: [ACTIVE, PHONE] });
  serverRevokeDevice.mockResolvedValue(undefined);
  serverPairingCreate.mockResolvedValue(pairing(180));
});

describe("DevicesSettings · liste", () => {
  it("affiche les appareils actifs et les révoqués", async () => {
    render(<DevicesSettings />);

    await waitFor(() => {
      expect(screen.getByText("Portable")).toBeTruthy();
    });
    expect(screen.getByText("Téléphone")).toBeTruthy();
    expect(screen.getByText("Révoqué")).toBeTruthy();
    expect(screen.getByText("1 actif")).toBeTruthy();
    expect(screen.getAllByText(/appairé le/)).toHaveLength(2);
    // Seul l'appareil actif porte une action de révocation.
    expect(screen.getByRole("button", { name: "Révoquer Portable" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Révoquer Téléphone" })).toBeNull();
  });

  it("affiche l'état vide sans appareil", async () => {
    serverDevices.mockResolvedValue({ devices: [] });
    render(<DevicesSettings />);

    await waitFor(() => {
      expect(screen.getByText("Aucun appareil appairé")).toBeTruthy();
    });
    expect(screen.getByText(/génère-le ici/)).toBeTruthy();
    expect(screen.getByText("0 actif")).toBeTruthy();
  });

  it("affiche l'erreur du serveur et permet de réessayer", async () => {
    serverDevices.mockRejectedValueOnce(new Error("session expirée"));
    render(<DevicesSettings />);

    await waitFor(() => {
      expect(screen.getByText("session expirée")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Réessayer/ }));

    await waitFor(() => {
      expect(screen.getByText("Portable")).toBeTruthy();
    });
    expect(screen.queryByText("session expirée")).toBeNull();
  });
});

describe("DevicesSettings · révocation", () => {
  it("confirme avant de révoquer, puis rafraîchit la liste", async () => {
    render(<DevicesSettings />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Révoquer Portable" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Révoquer Portable" }));

    const dialog = await screen.findByRole("dialog", { name: "Révoquer Portable ?" });
    expect(serverRevokeDevice).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/session de cet appareil est fermée/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: /Révoquer/ }));

    await waitFor(() => {
      expect(serverRevokeDevice).toHaveBeenCalledWith("dev-1");
    });
    expect(notify).toHaveBeenCalledWith("Appareil révoqué · Portable");
    await waitFor(() => {
      expect(serverDevices).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("garde la fenêtre ouverte et affiche le refus du serveur", async () => {
    serverRevokeDevice.mockRejectedValue(new Error("appareil inconnu"));
    render(<DevicesSettings />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Révoquer Portable" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Révoquer Portable" }));

    const dialog = await screen.findByRole("dialog", { name: "Révoquer Portable ?" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Révoquer/ }));

    await waitFor(() => {
      expect(within(dialog).getByRole("alert").textContent).toContain("appareil inconnu");
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("DevicesSettings · appairage", () => {
  it("affiche le code, le QR et le compte à rebours", async () => {
    render(<DevicesSettings />);

    await waitFor(() => {
      expect(screen.getByText("Portable")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: /Appairer un appareil/ }));

    const dialog = await screen.findByRole("dialog", { name: "Appairer un appareil" });
    expect(serverPairingCreate).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByText("A B C 1 2 3")).toBeTruthy();
    expect(within(dialog).getByText(/^0[23]:\d{2}$/)).toBeTruthy();
    await waitFor(() => {
      expect(within(dialog).getByAltText("QR code d'appairage")).toBeTruthy();
    });
    expect(within(dialog).getByText(/Usage unique · valable 3 minutes/)).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /Nouveau code/ })).toBeNull();
  });

  it("propose un nouveau code une fois expiré", async () => {
    serverPairingCreate.mockResolvedValueOnce(pairing(-5));
    render(<DevicesSettings />);

    await waitFor(() => {
      expect(screen.getByText("Portable")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: /Appairer un appareil/ }));

    const dialog = await screen.findByRole("dialog", { name: "Appairer un appareil" });
    await waitFor(() => {
      expect(within(dialog).getByText("Code expiré")).toBeTruthy();
    });

    fireEvent.click(within(dialog).getByRole("button", { name: /Nouveau code/ }));

    await waitFor(() => {
      expect(serverPairingCreate).toHaveBeenCalledTimes(2);
    });
    // Le nouveau compte à rebours repart de trois minutes (à une seconde près).
    await waitFor(() => {
      expect(within(dialog).getByText(/^0[23]:\d{2}$/)).toBeTruthy();
    });
    expect(within(dialog).queryByText("Code expiré")).toBeNull();
  });

  it("relit la liste à la fermeture de la fenêtre", async () => {
    render(<DevicesSettings />);

    await waitFor(() => {
      expect(screen.getByText("Portable")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: /Appairer un appareil/ }));
    await screen.findByRole("dialog", { name: "Appairer un appareil" });

    fireEvent.click(screen.getByRole("button", { name: "Fermer" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(serverDevices).toHaveBeenCalledTimes(2);
    });
  });

  it("affiche le refus du serveur quand le code ne peut pas être créé", async () => {
    serverPairingCreate.mockRejectedValue(new Error("session absente"));
    render(<DevicesSettings />);

    await waitFor(() => {
      expect(screen.getByText("Portable")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: /Appairer un appareil/ }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("session absente");
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
