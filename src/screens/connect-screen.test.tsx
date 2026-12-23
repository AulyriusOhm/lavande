import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CONTACTS_HINT } from "@/lib/prefs";

const MICROSOFT_ID = "291c5ae6-2601-4cb5-8ae9-c6edbe9c3c1d";
const GOOGLE_ID = "1234567890-lavande.apps.googleusercontent.com";
const GOOGLE_SECRET = "GOCSPX-lavande";
const OTHER_MICROSOFT_ID = "aaaaaaaa-1111-2222-3333-444444444444";

const {
  oauthStart,
  oauthStatus,
  oauthComplete,
  oauthDeviceStart,
  oauthDevicePoll,
  health,
  openExternal,
  previewFolders,
  foldersApi,
  setSyncFolders,
  setAiFolders,
  syncCarddav,
  createAccount,
  setAccountPerimeter,
  setAiTasks,
  refreshMailbox,
} = vi.hoisted(() => ({
  oauthStart: vi.fn(),
  oauthStatus: vi.fn(),
  oauthComplete: vi.fn(),
  oauthDeviceStart: vi.fn(),
  oauthDevicePoll: vi.fn(),
  health: vi.fn(),
  openExternal: vi.fn(),
  previewFolders: vi.fn(),
  foldersApi: vi.fn(),
  setSyncFolders: vi.fn(),
  setAiFolders: vi.fn(),
  syncCarddav: vi.fn(),
  createAccount: vi.fn(),
  setAccountPerimeter: vi.fn(),
  setAiTasks: vi.fn(),
  refreshMailbox: vi.fn(),
}));

vi.mock("@/lib/prefs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/prefs")>()),
  usePrefs: () => ({
    setAccountPerimeter,
    aiTasks: { enabled: true, windowHours: 48, excludedAccounts: [], events: true },
    setAiTasks,
  }),
}));

/**
 * Le module réel reste en place : c'est lui qui porte `waitForOAuthSession`, qui
 * interroge alors le `mailApi` ci-dessous, remplacé méthode par méthode.
 */
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  Object.assign(actual.mailApi, {
    health,
    oauthStart,
    oauthStatus,
    oauthComplete,
    oauthDeviceStart,
    oauthDevicePoll,
    folders: foldersApi,
    setSyncFolders,
    setAiFolders,
    syncCarddav,
    previewFolders,
  });
  return {
    ...actual,
    ApiError: class ApiError extends Error {},
    errorText: (error: unknown) => (error instanceof Error ? error.message : "erreur inconnue"),
  };
});

vi.mock("@/lib/open-external", () => ({ openExternal, isTauriShell: () => false }));

const shell = vi.hoisted(() => ({ on: false, remote: false, url: null as string | null }));

vi.mock("@/lib/connection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connection")>()),
  inTauriShell: () => shell.on,
  isRemote: () => shell.remote,
  remoteServerUrl: () => (shell.remote ? shell.url : null),
}));

vi.mock("@/lib/store", () => ({
  useMailStore: () => ({
    createAccount,
    useDemo: vi.fn(),
    phase: "empty",
    refreshMailbox,
    notify: vi.fn(),
  }),
}));

const {
  ConnectScreen,
  builtInClientId,
  resolveClientId,
  builtInClientSecret,
  resolveClientSecret,
  isLoopbackRedirect,
} = await import("@/screens/connect-screen");

const GOOGLE_FIELD = "Identifiant d'application Google (client_id)";
const GOOGLE_SECRET_FIELD = "Secret d'application Google (client_secret)";
const MICROSOFT_FIELD = "Identifiant d'application Microsoft (client_id)";

function renderConnect() {
  return render(<ConnectScreen />);
}

function fillRequired() {
  fireEvent.change(screen.getByLabelText("Adresse e-mail"), {
    target: { value: "prenom@domaine.fr" },
  });
  fireEvent.change(screen.getByLabelText("Hôte IMAP"), { target: { value: "imap.domaine.fr" } });
  fireEvent.change(screen.getByLabelText("Hôte SMTP"), { target: { value: "smtp.domaine.fr" } });
}

async function startWith(provider: "Google") {
  fireEvent.click(screen.getByRole("button", { name: provider }));
  await waitFor(() => expect(oauthStart).toHaveBeenCalledTimes(1));
  return oauthStart.mock.calls[0][0];
}

describe("client_id OAuth résolu par fournisseur", () => {
  it("google ne reprend jamais l'identifiant Microsoft embarqué", () => {
    const env = { VITE_OAUTH_CLIENT_ID: MICROSOFT_ID };

    expect(resolveClientId("google", "", env)).toBe("");
    expect(builtInClientId("google", env)).toBe("");
  });

  it("google préfère la saisie manuelle", () => {
    expect(resolveClientId("google", GOOGLE_ID, { VITE_OAUTH_CLIENT_ID: MICROSOFT_ID })).toBe(
      GOOGLE_ID,
    );
    expect(resolveClientId("google", `  ${GOOGLE_ID}  `, {})).toBe(GOOGLE_ID);
  });

  it("google utilise son propre identifiant embarqué", () => {
    expect(
      resolveClientId("google", "", {
        VITE_OAUTH_CLIENT_ID: MICROSOFT_ID,
        VITE_GOOGLE_CLIENT_ID: GOOGLE_ID,
      }),
    ).toBe(GOOGLE_ID);
  });

  it("microsoft utilise l'identifiant embarqué, y compris l'ancien nom de variable", () => {
    expect(resolveClientId("microsoft", "", { VITE_OAUTH_CLIENT_ID: MICROSOFT_ID })).toBe(
      MICROSOFT_ID,
    );
    expect(resolveClientId("microsoft", "", { VITE_MICROSOFT_CLIENT_ID: OTHER_MICROSOFT_ID })).toBe(
      OTHER_MICROSOFT_ID,
    );
    expect(
      resolveClientId("microsoft", "", {
        VITE_OAUTH_CLIENT_ID: MICROSOFT_ID,
        VITE_MICROSOFT_CLIENT_ID: OTHER_MICROSOFT_ID,
      }),
    ).toBe(MICROSOFT_ID);
  });

  it("custom n'a aucun identifiant embarqué", () => {
    expect(
      builtInClientId("custom", {
        VITE_OAUTH_CLIENT_ID: MICROSOFT_ID,
        VITE_MICROSOFT_CLIENT_ID: MICROSOFT_ID,
        VITE_GOOGLE_CLIENT_ID: GOOGLE_ID,
      }),
    ).toBe("");
  });
});

describe("client_secret OAuth résolu par fournisseur", () => {
  it("google reprend le secret embarqué", () => {
    expect(builtInClientSecret("google", {})).toBe("");
    expect(builtInClientSecret("google", { VITE_GOOGLE_CLIENT_SECRET: GOOGLE_SECRET })).toBe(
      GOOGLE_SECRET,
    );
    expect(
      resolveClientSecret("google", "", { VITE_GOOGLE_CLIENT_SECRET: GOOGLE_SECRET }),
    ).toBe(GOOGLE_SECRET);
  });

  it("google préfère la saisie manuelle, espaces retirés", () => {
    expect(
      resolveClientSecret("google", `  ${GOOGLE_SECRET}-main  `, {
        VITE_GOOGLE_CLIENT_SECRET: GOOGLE_SECRET,
      }),
    ).toBe(`${GOOGLE_SECRET}-main`);
    expect(resolveClientSecret("google", `  ${GOOGLE_SECRET}  `, {})).toBe(GOOGLE_SECRET);
  });

  it("microsoft et custom n'ont aucun secret, même embarqué", () => {
    const env = { VITE_GOOGLE_CLIENT_SECRET: GOOGLE_SECRET };

    expect(builtInClientSecret("microsoft", env)).toBe("");
    expect(builtInClientSecret("custom", env)).toBe("");
    expect(resolveClientSecret("microsoft", "", env)).toBe("");
    expect(resolveClientSecret("custom", "", env)).toBe("");
  });
});

describe("Écran de connexion · identifiant par fournisseur", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    health.mockResolvedValue({});
    oauthStatus.mockResolvedValue({ status: "failed", error: "consentement refusé" });
    oauthStart.mockResolvedValue({ session: "s1", auth_url: "https://exemple.test/consent" });
    oauthDeviceStart.mockResolvedValue(DEVICE_START);
    oauthDevicePoll.mockResolvedValue({ status: "pending" });
    vi.spyOn(window, "open").mockReturnValue(null);
    vi.stubEnv("VITE_OAUTH_CLIENT_ID", MICROSOFT_ID);
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "");
    vi.stubEnv("VITE_GOOGLE_CLIENT_SECRET", "");
    vi.stubEnv("VITE_MICROSOFT_CLIENT_ID", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("affiche un champ Google tant qu'aucun identifiant Google n'est embarqué", () => {
    renderConnect();

    expect((screen.getByLabelText(GOOGLE_FIELD) as HTMLInputElement).value).toBe("");
    expect(screen.queryByLabelText(MICROSOFT_FIELD)).toBeNull();
  });

  it("n'envoie pas l'identifiant Microsoft quand on choisit Google", async () => {
    renderConnect();
    fillRequired();

    const sent = await startWith("Google");

    expect(sent.provider).toBe("google");
    expect(sent.client_id).toBeUndefined();
    expect(sent.client_secret).toBeUndefined();
  });

  it("envoie l'identifiant Google saisi à la main", async () => {
    renderConnect();
    fillRequired();
    fireEvent.change(screen.getByLabelText(GOOGLE_FIELD), {
      target: { value: `  ${GOOGLE_ID}  ` },
    });

    const sent = await startWith("Google");

    expect(sent.provider).toBe("google");
    expect(sent.client_id).toBe(GOOGLE_ID);
  });

  it("envoie l'identifiant Microsoft embarqué pour Microsoft, par device flow", async () => {
    renderConnect();
    fillRequired();

    fireEvent.click(screen.getByRole("button", { name: "Microsoft" }));

    await waitFor(() => expect(oauthDeviceStart).toHaveBeenCalledTimes(1));
    const sent = oauthDeviceStart.mock.calls[0][0];
    expect(sent.provider).toBe("microsoft");
    expect(sent.client_id).toBe(MICROSOFT_ID);
    expect(sent.imap).toEqual({ host: "imap.domaine.fr", port: 993, encryption: "tls" });
    expect(sent.smtp).toEqual({ host: "smtp.domaine.fr", port: 465, encryption: "tls" });
    expect(oauthStart).not.toHaveBeenCalled();
  });

  it("envoie l'identifiant Google embarqué quand la variable est renseignée", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", GOOGLE_ID);
    renderConnect();
    fillRequired();

    expect(screen.queryByLabelText(GOOGLE_FIELD)).toBeNull();

    const sent = await startWith("Google");

    expect(sent.client_id).toBe(GOOGLE_ID);
  });

  it("envoie le secret Google embarqué quand la variable est renseignée", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", GOOGLE_ID);
    vi.stubEnv("VITE_GOOGLE_CLIENT_SECRET", GOOGLE_SECRET);
    renderConnect();
    fillRequired();

    const sent = await startWith("Google");

    expect(sent.client_id).toBe(GOOGLE_ID);
    expect(sent.client_secret).toBe(GOOGLE_SECRET);
  });

  it("n'envoie aucun secret quand la variable est vide", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", GOOGLE_ID);
    renderConnect();
    fillRequired();

    const sent = await startWith("Google");

    expect(sent.client_secret).toBeUndefined();
  });

  it("envoie le secret Google saisi à la main", async () => {
    renderConnect();
    fillRequired();
    fireEvent.change(screen.getByLabelText(GOOGLE_FIELD), { target: { value: GOOGLE_ID } });
    fireEvent.change(screen.getByLabelText(GOOGLE_SECRET_FIELD), {
      target: { value: `  ${GOOGLE_SECRET}  ` },
    });

    const sent = await startWith("Google");

    expect(sent.client_id).toBe(GOOGLE_ID);
    expect(sent.client_secret).toBe(GOOGLE_SECRET);
  });

  it("déclenche l'échange une fois le code reçu", async () => {
    oauthStatus
      .mockResolvedValueOnce({ status: "code_received" })
      .mockResolvedValue({ status: "failed", error: "échange refusé" });
    oauthComplete.mockResolvedValue({ status: "failed", error: "échange refusé" });
    renderConnect();
    fillRequired();

    await startWith("Google");

    await waitFor(() => expect(oauthComplete).toHaveBeenCalledWith("s1"));
  });
});

const DEVICE_START = {
  session: "d1",
  user_code: "ABCD-EFGH",
  verification_uri: "https://microsoft.com/devicelogin",
  expires_in: 900,
  interval: 0.02,
};

const deviceCode = () =>
  screen.queryByLabelText("Code de connexion Microsoft") as HTMLElement | null;

describe("Écran de connexion · device flow Microsoft", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    health.mockResolvedValue({});
    oauthStart.mockResolvedValue({ session: "s1", auth_url: "https://exemple.test/consent" });
    oauthDeviceStart.mockResolvedValue(DEVICE_START);
    oauthDevicePoll.mockResolvedValue({ status: "pending" });
    vi.spyOn(window, "open").mockReturnValue(null);
    vi.stubEnv("VITE_OAUTH_CLIENT_ID", MICROSOFT_ID);
    vi.stubEnv("VITE_MICROSOFT_CLIENT_ID", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("affiche le code et la page à ouvrir, sans redirection", async () => {
    renderConnect();
    fillRequired();

    fireEvent.click(screen.getByRole("button", { name: "Microsoft" }));

    await waitFor(() => expect(deviceCode()).toBeTruthy());
    expect(deviceCode()!.textContent?.trim()).toBe("ABCD-EFGH");
    expect(screen.getByText(/Code valable/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /https:\/\/microsoft\.com\/devicelogin/ }),
    ).toBeTruthy();
    expect(oauthStart).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it("ouvre la page de vérification dans le navigateur", async () => {
    renderConnect();
    fillRequired();

    fireEvent.click(screen.getByRole("button", { name: "Microsoft" }));
    await waitFor(() => expect(deviceCode()).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /https:\/\/microsoft\.com\/devicelogin/ }));

    expect(openExternal).toHaveBeenCalledWith("https://microsoft.com/devicelogin");
  });

  it("poursuit le polling tant que le code n'est pas validé, puis ouvre l'assistant de configuration", async () => {
    foldersApi.mockResolvedValue(PREVIEWED);
    setSyncFolders.mockResolvedValue(undefined);
    setAiFolders.mockResolvedValue(undefined);
    oauthDevicePoll
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValue({ status: "done", account_id: "prenom-domaine-fr" });
    renderConnect();
    fillRequired();

    fireEvent.click(screen.getByRole("button", { name: "Microsoft" }));

    await waitFor(() => expect(oauthDevicePoll).toHaveBeenCalledTimes(3), { timeout: 3000 });
    expect(await screen.findByRole("heading", { name: "Configurer le compte" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Terminer la configuration/ }));
    expect(await screen.findByText("Authentification réussie")).toBeTruthy();
    await waitFor(() => expect(refreshMailbox).toHaveBeenCalledTimes(1), { timeout: 3000 });
  });

  it("affiche l'échec rendu par le serveur et efface le code", async () => {
    oauthDevicePoll.mockResolvedValue({ status: "failed", error: "consentement refusé" });
    renderConnect();
    fillRequired();

    fireEvent.click(screen.getByRole("button", { name: "Microsoft" }));

    await waitFor(() => expect(screen.getByText("consentement refusé")).toBeTruthy());
    expect(deviceCode()).toBeNull();
    expect(screen.queryByText("Authentification réussie")).toBeNull();
    expect(refreshMailbox).not.toHaveBeenCalled();
  });

  it("abandonne quand le code expire", async () => {
    oauthDeviceStart.mockResolvedValue({ ...DEVICE_START, expires_in: 0 });
    renderConnect();
    fillRequired();

    fireEvent.click(screen.getByRole("button", { name: "Microsoft" }));

    await waitFor(() => expect(screen.getByText(/Code expiré/)).toBeTruthy());
    expect(oauthDevicePoll).not.toHaveBeenCalled();
    expect(deviceCode()).toBeNull();
  });

  it("annuler interrompt le polling et rend la main", async () => {
    renderConnect();
    fillRequired();

    fireEvent.click(screen.getByRole("button", { name: "Microsoft" }));
    await waitFor(() => expect(oauthDevicePoll).toHaveBeenCalled(), { timeout: 2000 });

    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));

    await waitFor(() => expect(deviceCode()).toBeNull());
    const polls = oauthDevicePoll.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(oauthDevicePoll.mock.calls.length).toBe(polls);
    expect(deviceCode()).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Microsoft" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("envoie l'identifiant Microsoft saisi à la main (BYO)", async () => {
    vi.stubEnv("VITE_OAUTH_CLIENT_ID", "");
    renderConnect();
    fillRequired();
    fireEvent.change(screen.getByLabelText(MICROSOFT_FIELD), {
      target: { value: `  ${OTHER_MICROSOFT_ID}  ` },
    });

    fireEvent.click(screen.getByRole("button", { name: "Microsoft" }));

    await waitFor(() => expect(oauthDeviceStart).toHaveBeenCalledTimes(1));
    expect(oauthDeviceStart.mock.calls[0][0].client_id).toBe(OTHER_MICROSOFT_ID);
  });
});

const PREVIEWED = [
  {
    account_id: "prenom-domaine-fr",
    path: "INBOX",
    name: "INBOX",
    role: "inbox",
    uidvalidity: 1,
    uidnext: 2,
    last_sync_at: null,
    delimiter: "/",
  },
  {
    account_id: "prenom-domaine-fr",
    path: "INBOX/Travail",
    name: "Travail",
    role: "other",
    uidvalidity: 1,
    uidnext: 2,
    last_sync_at: null,
    delimiter: "/",
  },
  {
    account_id: "prenom-domaine-fr",
    path: "INBOX/Travail/2026",
    name: "2026",
    role: "other",
    uidvalidity: 1,
    uidnext: 2,
    last_sync_at: null,
    delimiter: "/",
  },
  {
    account_id: "prenom-domaine-fr",
    path: "Envoyés",
    name: "Envoyés",
    role: "sent",
    uidvalidity: 1,
    uidnext: 2,
    last_sync_at: null,
    delimiter: "/",
  },
];

function fillForm() {
  fireEvent.change(screen.getByLabelText("Libellé"), { target: { value: "Perso" } });
  fireEvent.change(screen.getByLabelText("Adresse e-mail"), {
    target: { value: "prenom@domaine.fr" },
  });
  fireEvent.change(screen.getByLabelText("Mot de passe"), { target: { value: "secret" } });
  fireEvent.change(screen.getByLabelText("Hôte IMAP"), { target: { value: "imap.domaine.fr" } });
  fireEvent.change(screen.getByLabelText("Hôte SMTP"), { target: { value: "smtp.domaine.fr" } });
}

const preview = async () => {
  fireEvent.click(screen.getByRole("button", { name: /Tester et continuer/ }));
  await waitFor(() => expect(previewFolders).toHaveBeenCalledTimes(1));
};

const checkbox = (name: string) => screen.getByLabelText(`Synchroniser ${name}`) as HTMLInputElement;

describe("Écran de connexion · sélection des dossiers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    health.mockResolvedValue({});
    previewFolders.mockResolvedValue(PREVIEWED);
    createAccount.mockResolvedValue("prenom-domaine-fr");
    vi.stubEnv("VITE_OAUTH_CLIENT_ID", "");
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("prévisualise les dossiers du serveur avant toute création", async () => {
    renderConnect();
    fillForm();

    await preview();

    expect(previewFolders.mock.calls[0][0]).toMatchObject({
      label: "Perso",
      email: "prenom@domaine.fr",
      username: "prenom@domaine.fr",
      imap: { host: "imap.domaine.fr", port: 993, encryption: "tls" },
      smtp: { host: "smtp.domaine.fr", port: 465, encryption: "tls" },
      auth: { kind: "password", password: "secret" },
    });
    expect(createAccount).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Configurer le compte" })).toBeTruthy();
  });

  it("coche tous les dossiers par défaut", async () => {
    renderConnect();
    fillForm();

    await preview();

    expect(checkbox("INBOX").checked).toBe(true);
    expect(checkbox("Travail").checked).toBe(true);
    expect(checkbox("2026").checked).toBe(true);
    expect(checkbox("Envoyés").checked).toBe(true);
  });

  it("crée le compte avec les seuls dossiers cochés", async () => {
    renderConnect();
    fillForm();
    await preview();

    fireEvent.click(checkbox("2026"));
    fireEvent.click(screen.getByRole("button", { name: /Connecter le compte/ }));

    await waitFor(() => expect(createAccount).toHaveBeenCalledTimes(1));
    expect(createAccount.mock.calls[0][0].synced_folders).toEqual([
      "INBOX",
      "INBOX/Travail",
      "Envoyés",
    ]);
  });

  it("propose le périmètre du compte avant de le connecter", async () => {
    renderConnect();
    fillForm();
    await preview();

    const mails = screen.getByRole("switch", { name: /^Mails/ });
    const calendar = screen.getByRole("switch", { name: /^Agenda/ });
    const contacts = screen.getByRole("switch", { name: /^Contacts/ });
    expect(mails.getAttribute("aria-checked")).toBe("true");
    expect(calendar.getAttribute("aria-checked")).toBe("true");
    expect(contacts.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(CONTACTS_HINT)).toBeTruthy();

    fireEvent.click(calendar);
    fireEvent.click(screen.getByRole("button", { name: /Connecter le compte/ }));

    await waitFor(() => expect(setAccountPerimeter).toHaveBeenCalledTimes(1));
    expect(setAccountPerimeter.mock.calls[0]).toEqual([
      "prenom-domaine-fr",
      { mails: true, calendar: false, contacts: false },
    ]);
  });

  it("décoche tout un sous-arbre quand on décoche le parent", async () => {
    renderConnect();
    fillForm();
    await preview();

    fireEvent.click(checkbox("Travail"));
    expect(checkbox("2026").checked).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /Connecter le compte/ }));

    await waitFor(() => expect(createAccount).toHaveBeenCalledTimes(1));
    expect(createAccount.mock.calls[0][0].synced_folders).toEqual(["INBOX", "Envoyés"]);
  });

  it("replie un palier de l'arbre", async () => {
    renderConnect();
    fillForm();
    await preview();

    fireEvent.click(screen.getByLabelText("Replier Travail"));
    expect(screen.queryByLabelText("Synchroniser 2026")).toBeNull();

    fireEvent.click(screen.getByLabelText("Déplier Travail"));
    expect(screen.getByLabelText("Synchroniser 2026")).toBeTruthy();
  });

  it("revient au formulaire sans rien créer", async () => {
    renderConnect();
    fillForm();
    await preview();

    fireEvent.click(screen.getByRole("button", { name: /Revenir au formulaire/ }));

    expect(screen.getByRole("heading", { name: "Ajouter un compte" })).toBeTruthy();
    expect(screen.queryByLabelText("Synchroniser INBOX")).toBeNull();
    expect(createAccount).not.toHaveBeenCalled();
  });

  it("affiche le refus du serveur et reste sur le formulaire", async () => {
    previewFolders.mockRejectedValue(new Error("identifiants refusés"));
    renderConnect();
    fillForm();

    await preview();

    expect(screen.getByRole("alert").textContent).toBe("identifiants refusés");
    expect(screen.queryByRole("heading", { name: "Configurer le compte" })).toBeNull();
    expect(createAccount).not.toHaveBeenCalled();
  });
});

describe("premier lancement : serveur Lavande sans boîte mail", () => {
  beforeEach(() => {
    shell.on = false;
    shell.remote = false;
    shell.url = null;
  });

  it("la coquille offre le choix serveur et l'écran d'appairage", async () => {
    shell.on = true;
    renderConnect();

    fireEvent.click(screen.getByRole("button", { name: /Serveur Lavande/ }));

    expect(screen.getByRole("heading", { name: "Serveur Lavande" })).toBeTruthy();
    expect(await screen.findByLabelText("URL du serveur")).toBeTruthy();
    expect(screen.getByLabelText("Code d'appairage")).toBeTruthy();
    expect(screen.queryByLabelText("Adresse e-mail")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Boîte mail/ }));
    expect(screen.getByLabelText("Adresse e-mail")).toBeTruthy();
  });

  it("le navigateur garde le formulaire de compte seul", () => {
    renderConnect();

    expect(screen.queryByRole("button", { name: /Serveur Lavande/ })).toBeNull();
    expect(screen.getByLabelText("Adresse e-mail")).toBeTruthy();
  });

  it("un poste remote sans compte dit où il est connecté", () => {
    shell.on = true;
    shell.remote = true;
    shell.url = "https://lavande.test";
    renderConnect();

    const notice = screen.getByText(/ne porte encore aucun compte/);
    expect(notice.textContent).toContain("https://lavande.test");
    expect(screen.getByLabelText("Adresse e-mail")).toBeTruthy();
  });
});

describe("Google OAuth en mode client/serveur (#95)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    shell.on = false;
    shell.remote = false;
    shell.url = null;
    oauthStatus.mockResolvedValue({ status: "failed", error: "consentement refusé" });
    oauthStart.mockResolvedValue({ session: "s1", auth_url: "https://exemple.test/consent" });
    vi.spyOn(window, "open").mockReturnValue(null);
    vi.stubEnv("VITE_OAUTH_CLIENT_ID", MICROSOFT_ID);
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", GOOGLE_ID);
    vi.stubEnv("VITE_GOOGLE_CLIENT_SECRET", GOOGLE_SECRET);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("distingue les redirections loopback des serveurs HTTPS", () => {
    expect(isLoopbackRedirect("http://127.0.0.1:8790/api/oauth/callback")).toBe(true);
    expect(isLoopbackRedirect("http://localhost:1420/api/oauth/callback")).toBe(true);
    expect(isLoopbackRedirect("https://lavande.int.lanro.eu/api/oauth/callback")).toBe(false);
    expect(isLoopbackRedirect("https://127.0.0.1:8790/api/oauth/callback")).toBe(false);
  });

  it("n'utilise jamais le client Google Desktop embarqué sur une redirection HTTPS", () => {
    const env = {
      VITE_OAUTH_CLIENT_ID: MICROSOFT_ID,
      VITE_GOOGLE_CLIENT_ID: GOOGLE_ID,
      VITE_GOOGLE_CLIENT_SECRET: GOOGLE_SECRET,
    };
    expect(builtInClientId("google", env, false)).toBe("");
    expect(builtInClientSecret("google", env, false)).toBe("");
    expect(resolveClientId("google", "", env, false)).toBe("");
    expect(resolveClientSecret("google", "", env, false)).toBe("");
    // Microsoft passe par le device flow : son client reste utilisable partout.
    expect(builtInClientId("microsoft", env, false)).toBe(MICROSOFT_ID);
  });

  it("affiche les champs manuels Google et n'envoie pas le client Desktop sur serveur HTTPS non configuré", async () => {
    health.mockResolvedValue({
      status: "ok",
      version: "0.8.2",
      public_url: "https://lavande.int.lanro.eu",
      oauth_providers: [],
    });
    renderConnect();
    fillRequired();

    expect(await screen.findByLabelText(GOOGLE_FIELD)).toBeTruthy();
    expect(screen.getByLabelText(GOOGLE_SECRET_FIELD)).toBeTruthy();
    expect(screen.getByText("https://lavande.int.lanro.eu/api/oauth/callback")).toBeTruthy();

    const sent = await startWith("Google");

    expect(sent.provider).toBe("google");
    expect(sent.client_id).toBeUndefined();
    expect(sent.client_secret).toBeUndefined();
  });

  it("masque les champs manuels et délègue au serveur quand le serveur annonce oauth_providers: ['google']", async () => {
    health.mockResolvedValue({
      status: "ok",
      version: "0.8.2",
      public_url: "https://lavande.int.lanro.eu",
      oauth_providers: ["google"],
    });
    renderConnect();
    fillRequired();

    await waitFor(() => expect(health).toHaveBeenCalled());
    expect(screen.queryByLabelText(GOOGLE_FIELD)).toBeNull();

    const sent = await startWith("Google");

    expect(sent.provider).toBe("google");
    expect(sent.client_id).toBeUndefined();
    expect(sent.client_secret).toBeUndefined();
  });
});

describe("Assistant d'ajout de compte · périmètre, IA et dossiers (#96)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    health.mockResolvedValue({});
    previewFolders.mockResolvedValue(PREVIEWED);
    foldersApi.mockResolvedValue(PREVIEWED);
    setSyncFolders.mockResolvedValue(undefined);
    setAiFolders.mockResolvedValue(undefined);
    syncCarddav.mockResolvedValue({ contacts: 0 });
    createAccount.mockResolvedValue("prenom-domaine-fr");
    oauthStart.mockResolvedValue({ session: "s1", auth_url: "https://exemple.test/consent" });
    oauthStatus.mockResolvedValue({ status: "done", account_id: "prenom-domaine-fr" });
    vi.spyOn(window, "open").mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("masque les dossiers quand Mails est coupé et passe synced_folders: []", async () => {
    renderConnect();
    fillForm();
    await preview();

    expect(screen.getByLabelText("Synchroniser INBOX")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: /Mails/ }));

    expect(screen.queryByLabelText("Synchroniser INBOX")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Connecter le compte/ }));
    await waitFor(() => expect(createAccount).toHaveBeenCalledTimes(1));
    expect(createAccount.mock.calls[0][0].synced_folders).toEqual([]);
    expect(setAccountPerimeter).toHaveBeenCalledWith("prenom-domaine-fr", {
      mails: false,
      calendar: true,
      contacts: false,
    });
  });

  it("désactive l'IA sur le compte et active Contacts CardDAV si demandé", async () => {
    renderConnect();
    fillForm();
    await preview();

    fireEvent.click(screen.getByRole("switch", { name: /Utiliser l'IA sur ce compte/ }));
    fireEvent.click(screen.getByRole("switch", { name: /Contacts/ }));

    fireEvent.click(screen.getByRole("button", { name: /Connecter le compte/ }));
    await waitFor(() => expect(setAiTasks).toHaveBeenCalledWith({ excludedAccounts: ["prenom-domaine-fr"] }));
    expect(setAiFolders).toHaveBeenCalledWith("prenom-domaine-fr", []);
    expect(setAccountPerimeter).toHaveBeenCalledWith("prenom-domaine-fr", {
      mails: true,
      calendar: true,
      contacts: true,
    });
    expect(syncCarddav).toHaveBeenCalledWith("prenom-domaine-fr");
  });

  it("passe aussi par l'assistant de configuration après une connexion OAuth Google", async () => {
    renderConnect();
    fillRequired();

    await startWith("Google");

    expect(await screen.findByRole("heading", { name: "Configurer le compte" })).toBeTruthy();
    expect(foldersApi).toHaveBeenCalledWith("prenom-domaine-fr");

    // Décoche un dossier + coupe l'IA
    fireEvent.click(screen.getByLabelText("Synchroniser Envoyés"));
    fireEvent.click(screen.getByRole("switch", { name: /Utiliser l'IA sur ce compte/ }));

    fireEvent.click(screen.getByRole("button", { name: /Terminer la configuration/ }));

    await waitFor(() =>
      expect(setSyncFolders).toHaveBeenCalledWith("prenom-domaine-fr", [
        "INBOX",
        "INBOX/Travail",
        "INBOX/Travail/2026",
      ]),
    );
    expect(setAiFolders).toHaveBeenCalledWith("prenom-domaine-fr", []);
    expect(setAiTasks).toHaveBeenCalledWith({ excludedAccounts: ["prenom-domaine-fr"] });
    expect(setAccountPerimeter).toHaveBeenCalledWith("prenom-domaine-fr", {
      mails: true,
      calendar: true,
      contacts: false,
    });
  });

  it("propose le mot de passe d'application pour Gmail sans client OAuth prêt, et OAuth pour Microsoft", () => {
    renderConnect();
    fireEvent.click(screen.getByTestId("preset-gmail"));
    expect(screen.queryByRole("button", { name: "Microsoft" })).toBeNull();
    expect(screen.getByLabelText("Mot de passe d'application")).toBeTruthy();
    expect(screen.getByText(/couleurs des libellés, choisis la connexion OAuth2/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tester et continuer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Créer un mot de passe d'app/ })).toBeTruthy();

    fireEvent.click(screen.getByTestId("preset-microsoft"));
    expect(screen.getByRole("button", { name: "Microsoft" })).toBeTruthy();
    expect(screen.queryByLabelText("Mot de passe")).toBeNull();
    expect(screen.queryByRole("button", { name: "Tester et continuer" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Utiliser un mot de passe/ }));
    expect(screen.getByLabelText("Mot de passe")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tester et continuer" })).toBeTruthy();
  });

  it("ne conserve pas les serveurs iCloud après le choix d’OVH et respecte le libellé saisi", () => {
    renderConnect();
    fireEvent.click(screen.getByTestId("preset-icloud"));
    expect(screen.queryByRole("button", { name: "Google" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Libellé"), { target: { value: "Travail" } });
    fireEvent.click(screen.getByTestId("preset-ovh"));
    expect((screen.getByLabelText("Libellé") as HTMLInputElement).value).toBe("Travail");
    expect((screen.getByLabelText("Hôte IMAP") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Hôte SMTP") as HTMLInputElement).value).toBe("");
  });

  it("ne hardcode pas ssl0.ovh.net sur le preset OVH et guide vers la détection", () => {
    renderConnect();

    fireEvent.click(screen.getByTestId("preset-ovh"));

    expect((screen.getByLabelText("Hôte IMAP") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Hôte SMTP") as HTMLInputElement).value).toBe("");
    expect(screen.getByText(/proX\.mail\.ovh\.net/)).toBeTruthy();
  });

  it("préremplit les serveurs iCloud via le preset et replie les réglages techniques (#98)", () => {
    renderConnect();

    fireEvent.click(screen.getByTestId("preset-icloud"));

    expect((screen.getByLabelText("Hôte IMAP") as HTMLInputElement).value).toBe("imap.mail.me.com");
    expect((screen.getByLabelText("Hôte SMTP") as HTMLInputElement).value).toBe("smtp.mail.me.com");
    expect(screen.getByText(/Serveurs configurés · IMAP imap\.mail\.me\.com:993/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Modifier" }));
    expect(screen.queryByText(/Serveurs configurés/)).toBeNull();
  });

  it("permet d'annuler un test de connexion bloqué sans attendre le timeout", async () => {
    let capturedSignal: AbortSignal | undefined;
    previewFolders.mockImplementation(
      (_input: unknown, signal?: AbortSignal) =>
        new Promise((_resolve, reject) => {
          capturedSignal = signal;
          signal?.addEventListener("abort", () =>
            reject(new DOMException("requête annulée", "AbortError")),
          );
        }),
    );

    renderConnect();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: /Tester et continuer/ }));

    const cancel = await screen.findByRole("button", { name: "Annuler" });
    fireEvent.click(cancel);

    expect(capturedSignal?.aborted).toBe(true);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Tester et continuer/ })).toBeTruthy(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("lance OAuth Google avec uniquement l'adresse e-mail en utilisant imap/smtp.gmail.com (#98)", async () => {
    renderConnect();
    fireEvent.change(screen.getByLabelText("Adresse e-mail"), {
      target: { value: "alice@gmail.com" },
    });

    const sent = await startWith("Google");

    expect(sent.imap).toEqual({ host: "imap.gmail.com", port: 993, encryption: "tls" });
    expect(sent.smtp).toEqual({ host: "smtp.gmail.com", port: 465, encryption: "tls" });
  });
});
