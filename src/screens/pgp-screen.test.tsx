import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PgpKey } from "@/lib/pgp";

const { listKeys, generateKey, importKey, exportKey, deleteKey, notify, setAccountPgp, setAttachPublicKey } =
  vi.hoisted(() => ({
    listKeys: vi.fn(),
    generateKey: vi.fn(),
    importKey: vi.fn(),
    exportKey: vi.fn(),
    deleteKey: vi.fn(),
    notify: vi.fn(),
    setAccountPgp: vi.fn(),
    setAttachPublicKey: vi.fn(),
  }));

const ACCOUNTS = [
  {
    id: "perso",
    label: "Perso",
    email: "roman@lavande.mail",
    provider: "IMAP · lavande.mail",
    color: "#8b7cf6",
    tone: 0,
    synced: "à l'instant",
  },
  {
    id: "pro",
    label: "Studio",
    email: "roman@studio-lilas.fr",
    provider: "IMAP · OVH",
    color: "#38bdf8",
    tone: 2,
    synced: "il y a 2 min",
  },
];

vi.mock("@/lib/pgp-api", () => ({ listKeys, generateKey, importKey, exportKey, deleteKey }));
vi.mock("@/lib/store", () => ({
  useMailStore: () => ({ notify, accounts: ACCOUNTS }),
}));
vi.mock("@/lib/prefs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/prefs")>()),
  usePrefs: () => ({
    pgpEncrypt: true,
    pgpSign: true,
    pgpAccounts: {},
    attachPublicKey: false,
    setAccountPgp,
    setAttachPublicKey,
  }),
}));

const { PgpScreen } = await import("@/screens/pgp-screen");

const KEY: PgpKey = {
  fingerprint: "9F3A71C4D0B85E624A1788CD2B907F31AE456C08",
  key_id: "2B907F31AE456C08",
  user_id: "Roman <roman@lavande.mail>",
  name: "Roman",
  email: "roman@lavande.mail",
  algorithm: "Curve25519 · Ed25519",
  created_at: "2026-03-12T10:00:00Z",
  expires_at: "2028-03-12T10:00:00Z",
  has_secret: true,
  revoked: false,
  expired: false,
};

const CONTACT: PgpKey = {
  ...KEY,
  fingerprint: "4B710E9C55A2B3D86F142C9077DE1A3B09F522C7",
  key_id: "77DE1A3B09F522C7",
  user_id: "Camille <camille@studio-lilas.fr>",
  name: "Camille",
  email: "camille@studio-lilas.fr",
  has_secret: false,
  expires_at: "2024-01-04T09:30:00Z",
};

beforeEach(() => {
  listKeys.mockReset().mockResolvedValue([KEY, CONTACT]);
  generateKey.mockReset();
  importKey.mockReset();
  exportKey.mockReset();
  deleteKey.mockReset().mockResolvedValue(undefined);
  notify.mockReset();
  setAccountPgp.mockReset();
});

describe("PgpScreen", () => {
  it("liste les clés réelles du démon et leur état", async () => {
    render(<PgpScreen onClose={() => {}} />);

    expect(await screen.findByText("Roman")).toBeTruthy();
    expect(screen.getByText("Camille")).toBeTruthy();
    expect(screen.getAllByText("clé valide").length).toBe(1);
    expect(screen.getByText("clé expirée")).toBeTruthy();
    expect(screen.getByText("2 clés")).toBeTruthy();
  });

  it("affiche un état vide quand le trousseau est vide", async () => {
    listKeys.mockResolvedValue([]);
    render(<PgpScreen onClose={() => {}} />);

    expect(await screen.findByText("Aucune clé dans le trousseau")).toBeTruthy();
  });

  it("remonte l'erreur du démon", async () => {
    listKeys.mockRejectedValue(new Error("démon injoignable"));
    render(<PgpScreen onClose={() => {}} />);

    expect(await screen.findByText("démon injoignable")).toBeTruthy();
    expect(screen.queryByText("Aucune clé secrète")).toBeNull();
    expect(screen.queryByText("Aucune clé dans le trousseau")).toBeNull();
    listKeys.mockResolvedValue([KEY]);
    fireEvent.click(screen.getByText("Réessayer"));
    expect(await screen.findByText("Clé secrète utilisable")).toBeTruthy();
  });

  it("génère une clé depuis le formulaire", async () => {
    generateKey.mockResolvedValue({ key: KEY, public_key: "-----BEGIN PGP PUBLIC KEY BLOCK-----" });
    render(<PgpScreen onClose={() => {}} />);
    await screen.findByText("Roman");

    fireEvent.click(screen.getByText("Générer une clé"));
    fireEvent.change(screen.getByLabelText("Nom"), { target: { value: "Roman" } });
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "roman@lavande.mail" } });
    fireEvent.click(screen.getByText("Générer"));

    await waitFor(() =>
      expect(generateKey).toHaveBeenCalledWith({ name: "Roman", email: "roman@lavande.mail" }),
    );
    expect(notify).toHaveBeenCalledWith("Clé générée · Roman");
    expect(await screen.findByText("Copier la clé publique")).toBeTruthy();
  });

  it("classe le trousseau et génère pour le compte choisi sans activer ses protections", async () => {
    const onKeysChanged = vi.fn();
    const onAccountChange = vi.fn();
    const studio = { ...KEY, name: "Studio", email: ACCOUNTS[1].email, fingerprint: "AABB", expires_at: null };
    generateKey.mockResolvedValue({ key: studio, public_key: "armored" });
    render(
      <PgpScreen
        initialAccountId="pro"
        onAccountChange={onAccountChange}
        onKeysChanged={onKeysChanged}
        onClose={() => {}}
      />,
    );
    expect(await screen.findByText("Aucune clé secrète")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Autres clés secrètes" })).getByText("Roman")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Clés publiques des contacts" })).getByText("Camille")).toBeTruthy();
    fireEvent.click(screen.getByText("Générer une clé"));
    expect((screen.getByLabelText("Nom") as HTMLInputElement).value).toBe("Studio");
    const email = screen.getByLabelText("E-mail") as HTMLInputElement;
    expect(email.value).toBe(ACCOUNTS[1].email);
    expect(email.readOnly).toBe(true);
    fireEvent.click(screen.getByText("Générer"));
    expect(await screen.findByText("Clé secrète utilisable")).toBeTruthy();
    expect(generateKey).toHaveBeenCalledWith({ name: "Studio", email: ACCOUNTS[1].email });
    expect(onKeysChanged).toHaveBeenCalledOnce();
    expect(setAccountPgp).not.toHaveBeenCalled();
    expect(screen.getByRole("switch", { name: /PGP pour Studio/ }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByText("Supprimer la clé"));
    fireEvent.click(screen.getByRole("button", { name: /Perso/ }));
    expect(onAccountChange).toHaveBeenCalledWith("perso");
    expect(screen.queryByText("Supprimer")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Clés de cette adresse" })).getByText("Roman")).toBeTruthy();
    expect(deleteKey).not.toHaveBeenCalled();
  });

  it("ferme le formulaire de l’ancien compte quand l’adresse change", async () => {
    render(<PgpScreen onClose={() => {}} />);
    await screen.findByText("Roman");
    fireEvent.click(screen.getByText("Générer une clé"));
    fireEvent.change(screen.getByLabelText("Nom"), { target: { value: "Ancienne identité" } });
    fireEvent.click(screen.getByRole("button", { name: /Studio/ }));
    expect(screen.queryByLabelText("Nom")).toBeNull();
    fireEvent.click(screen.getByText("Générer une clé"));
    expect((screen.getByLabelText("Nom") as HTMLInputElement).value).toBe("Studio");
    expect((screen.getByLabelText("E-mail") as HTMLInputElement).value).toBe(ACCOUNTS[1].email);
  });

  it("refuse d'importer un bloc de clé privée", async () => {
    render(<PgpScreen onClose={() => {}} />);
    await screen.findByText("Roman");

    fireEvent.click(screen.getByText("Importer"));
    fireEvent.change(screen.getByLabelText("Clé publique à importer"), {
      target: { value: "-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc\n-----END PGP PRIVATE KEY BLOCK-----" },
    });
    fireEvent.click(screen.getByText("Importer la clé"));

    expect(await screen.findByText(/clé privée/i)).toBeTruthy();
    expect(importKey).not.toHaveBeenCalled();
  });

  it("importe une clé publique ASCII armor", async () => {
    importKey.mockResolvedValue(CONTACT);
    render(<PgpScreen onClose={() => {}} />);
    await screen.findByText("Roman");

    fireEvent.click(screen.getByText("Importer"));
    fireEvent.change(screen.getByLabelText("Clé publique à importer"), {
      target: { value: "-----BEGIN PGP PUBLIC KEY BLOCK-----\nabc\n-----END PGP PUBLIC KEY BLOCK-----" },
    });
    fireEvent.click(screen.getByText("Importer la clé"));

    await waitFor(() =>
      expect(importKey).toHaveBeenCalledWith(
        "-----BEGIN PGP PUBLIC KEY BLOCK-----\nabc\n-----END PGP PUBLIC KEY BLOCK-----",
      ),
    );
    expect(notify).toHaveBeenCalledWith("Clé importée · Camille");
  });

  it("supprime une clé après confirmation", async () => {
    render(<PgpScreen onClose={() => {}} />);
    fireEvent.click(await screen.findByText("Roman"));
    fireEvent.click(screen.getByText("Supprimer la clé"));
    fireEvent.click(screen.getByText("Supprimer"));

    await waitFor(() => expect(deleteKey).toHaveBeenCalledWith(KEY.fingerprint));
    expect(notify).toHaveBeenCalledWith("Clé supprimée · Roman");
  });

  it("règle le PGP compte par compte, sans toucher aux autres", async () => {
    render(<PgpScreen onClose={() => {}} />);

    expect(await screen.findByText("PGP pour Perso")).toBeTruthy();
    expect(screen.getByRole("switch", { name: /PGP pour Perso/ }).getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(screen.getByRole("switch", { name: /Signer ses messages/ }));
    fireEvent.click(screen.getByRole("switch", { name: /PGP pour Perso/ }));

    expect(setAccountPgp).toHaveBeenCalledWith("perso", { sign: false });
    expect(setAccountPgp).toHaveBeenCalledWith("perso", { enabled: true });

    fireEvent.click(screen.getByRole("button", { name: /Studio/ }));
    expect(await screen.findByText("PGP pour Studio")).toBeTruthy();
  });
});
