import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, request } from "@/lib/api";
import { ExtensionsSettings } from "./test-settings";
import { storePath, type Installed, type Manifest, type Offer, type Snapshot, type Source } from "./store";

const connection = vi.hoisted(() => ({ change: () => {} }));
vi.mock("@/lib/connection", () => ({ subscribeConnection: (callback: () => void) => {
  connection.change = callback;
  return () => {};
} }));
vi.mock("@/lib/api", async (original) => ({ ...await original<typeof import("@/lib/api")>(), request: vi.fn() }));

const api = vi.mocked(request);
const publicKey = `${"A".repeat(43)}=`;
const otherKey = `${"B".repeat(42)}A=`;
const sha256 = "a".repeat(64);
const source: Source = { id: "official", name: "Lavande", official: true, url: null, publicKey };
const url = "https://extensions.exemple.fr/lavande-store.json";
const remote: Source = { id: "perso", name: "Atelier", official: false, url, publicKey: otherKey };
const template: Manifest = {
  sdk: 2, id: "entete", name: "En-tête", author: "Zoé", version: "1.9.0", description: "Préparer une réponse",
  category: "Rédaction", permissions: [], panel: { kind: "template", label: "Texte", button: "Préparer", template: "Objet : {input}" },
};
const wasm: Manifest = { ...template, id: "taille", name: "Compteur", category: "Outils", description: "Mesurer un texte",
  panel: { kind: "wasm", label: "Texte", button: "Calculer" } };
const aliases: Manifest = { ...template, id: "masque", name: "Masque", category: "Confidentialité",
  permissions: ["credentials", "network", "remote_write"],
  panel: { kind: "aliases", infoPath: "/api/info", aliasesPath: "/api/aliases", activePath: "/api/active-aliases" } };
const rspamd: Manifest = { ...template, id: "rspamd", name: "Anti-spam & phishing", author: "Lavande",
  category: "Sécurité", description: "Analyse locale des nouveaux mails.", panel: { kind: "rspamd" },
  permissions: ["mail_scan", "spam_move", "spam_learn"] };
const offer: Offer = { sourceId: source.id, sha256, manifest: template };
const installed: Installed = { ...offer, publicKey, enabled: false };
const initial: Snapshot = { sources: [source], available: [offer], installed: [], audit: [] };
const active: Snapshot = { ...initial, installed: [{ ...installed, enabled: true }] };

beforeEach(() => { api.mockReset(); });

async function open(data: Snapshot = initial) {
  api.mockResolvedValueOnce(data);
  render(<ExtensionsSettings />);
  await screen.findByText("Découvrir");
}

function click(label: string) {
  fireEvent.click(screen.getByText(label));
}

function sent(body: object, path = storePath) {
  expect(api).toHaveBeenLastCalledWith(path, expect.objectContaining({ method: "POST", body }));
}

function upload(file: File) {
  fireEvent.change(screen.getByLabelText("Importer un fichier"), { target: { files: [file] } });
}

it("ouvre Découvrir, croise recherche sans accents et catégorie sans aucun autre appel", async () => {
  await open({ ...initial, available: [offer, { ...offer, manifest: wasm, sha256: "b".repeat(64) }] });
  expect(screen.getByText("Découvrir").getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByText("Umbra")).toBeNull();
  expect(screen.getByText("Compteur")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "REPONSE" } });
  expect(screen.queryByText("Compteur")).toBeNull();
  expect(screen.getByText(template.name)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Catégorie"), { target: { value: "Outils" } });
  expect(screen.getByText(/Aucune extension ne correspond/)).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  expect(screen.getByText("Compteur")).toBeTruthy();
  expect(screen.queryByText(template.name)).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
});

it("installe sans activer, demande le consentement, révoque immédiatement, journalise et supprime", async () => {
  await open();
  const inactive = { ...initial, installed: [installed] };
  api.mockResolvedValueOnce(inactive).mockResolvedValueOnce(active).mockResolvedValueOnce({ ...inactive,
    audit: [{ at: "2026-03-01T10:15:00Z", id: template.id, event: "disable", success: true }] });
  click("Installer");
  sent({ action: "install", sourceId: "official", id: template.id, sha256 });
  const toggle = await screen.findByRole("switch");
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByLabelText("Texte")).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByText(/Aucune permission requise/)).toBeTruthy();
  click("Annuler");
  expect(api).toHaveBeenCalledTimes(2);
  fireEvent.click(toggle);
  click("Autoriser et activer");
  sent({ action: "enable", id: template.id, sha256, permissions: [], enabled: true });
  await screen.findByText(`Rubrique : ${template.name}`);
  expect(screen.queryByLabelText("Texte")).toBeNull();
  fireEvent.click(screen.getByRole("switch"));
  expect(screen.queryByText(`Rubrique : ${template.name}`)).toBeNull();
  sent({ action: "enable", id: template.id, sha256, permissions: [], enabled: false });
  click("Journal d’activité");
  await screen.findByText("Désactivation");
  click("Supprimer");
  click("Annuler");
  expect(api).toHaveBeenCalledTimes(4);
  api.mockResolvedValueOnce(initial);
  click("Supprimer");
  click("Confirmer la suppression");
  sent({ action: "uninstall", id: template.id, sha256 });
  await screen.findByText(/Aucune extension installée/);
});

it("ne charge Rspamd qu’après consentement, teste à la demande et enregistre explicitement", async () => {
  const catalogue = { ...initial, available: [{ ...offer, manifest: rspamd }] };
  const item = { ...installed, manifest: rspamd };
  const defaults = { threshold: 6, moveToSpam: false, phishingAlerts: true, learnOnMove: false };
  const path = "/extensions/store/rspamd/actions";
  await open(catalogue);
  api.mockResolvedValueOnce({ ...catalogue, installed: [item] })
    .mockResolvedValueOnce({ ...catalogue, installed: [{ ...item, enabled: true }] })
    .mockResolvedValueOnce(defaults);
  click("Installer");
  fireEvent.click(await screen.findByRole("switch", { name: rspamd.name }));
  expect(screen.getByText(/contenu brut des nouveaux mails.*notifications/)).toBeTruthy();
  expect(screen.getAllByText(/si vous activez cette option/)).toHaveLength(2);
  expect(screen.queryByRole("spinbutton")).toBeNull();
  expect(api).toHaveBeenCalledTimes(2);
  click("Autoriser et activer");
  sent({ action: "enable", id: "rspamd", sha256, enabled: true, permissions: rspamd.permissions });
  const shortcut = await screen.findByText("Ouvrir les réglages");
  expect(screen.queryByRole("spinbutton")).toBeNull();
  expect(api).toHaveBeenCalledTimes(3);
  fireEvent.click(shortcut);
  const threshold = await screen.findByRole("spinbutton", { name: "Seuil de spam" });
  sent({ sha256, request: { action: "settings" } }, path);
  expect((threshold as HTMLInputElement).value).toBe("6");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getAllByRole("switch").map((el) => el.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
  const save = screen.getByRole("button", { name: "Enregistrer" });
  for (const value of ["", "-1", "51"]) {
    fireEvent.change(threshold, { target: { value } });
    expect(save.hasAttribute("disabled")).toBe(true);
  }
  fireEvent.change(threshold, { target: { value: "4.5" } });
  fireEvent.click(screen.getByRole("switch", { name: "Déplacer vers Spam" }));
  expect(api).toHaveBeenCalledTimes(4);
  const settings = { ...defaults, threshold: 4.5, moveToSpam: true };
  api.mockResolvedValueOnce(settings);
  fireEvent.click(save);
  sent({ sha256, request: { action: "save", settings } }, path);
  await screen.findByText("Réglages enregistrés.");
  api.mockResolvedValueOnce({ ok: true, controller_ok: false, latency_ms: 3, scored_count: 7, spam_count: 2, phishing_count: 1, error: null });
  click("Tester Rspamd");
  sent({ sha256, request: { action: "probe" } }, path);
  await screen.findByText("Contrôleur : injoignable");
  expect(screen.getByText(/Rspamd opérationnel · 3 ms/)).toBeTruthy();
  const signal = api.mock.calls.at(-1)?.[1]?.signal;
  click("Gérer l’extension");
  expect(signal?.aborted).toBe(true);
  expect(screen.getByText("Installées").getAttribute("aria-pressed")).toBe("true");
});

it.each([template, wasm])("fait exécuter $id par l’hôte, borne l’UTF-8 et n’interprète aucun HTML", async (manifest) => {
  const html = '<img src="https://invalide.test/image" onerror="alert(1)">';
  await open({ ...initial, installed: [{ ...installed, manifest, enabled: true }] });
  click(`Rubrique : ${manifest.name}`);
  const input = await screen.findByLabelText("Texte");
  const run = manifest.panel.kind === "template" ? "Préparer" : "Calculer";
  fireEvent.change(input, { target: { value: "é".repeat(2049) } });
  click(run);
  expect(screen.getByRole("alert").textContent).toContain("4 096 octets");
  expect(api).toHaveBeenCalledTimes(1);
  api.mockResolvedValueOnce({ output: html });
  const value = "é".repeat(2048);
  fireEvent.change(input, { target: { value } });
  click(run);
  sent({ sha256, request: { action: "run", input: value } }, `${storePath}/${manifest.id}/actions`);
  await screen.findByText(html);
  expect(document.querySelector("img")).toBeNull();
});

it("associe l’alias générique aux trois droits ordonnés et au seul domaine saisi par l’utilisateur", async () => {
  const item = { ...installed, manifest: aliases };
  await open({ ...initial, installed: [item] });
  click("Installées");
  fireEvent.click(screen.getByRole("switch"));
  expect(screen.getByText(/Utiliser son jeton/)).toBeTruthy();
  expect(screen.getByText(/Consulter le service HTTPS/)).toBeTruthy();
  expect(screen.getByText(/Modifier les données/)).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(1);
  api.mockResolvedValueOnce({ ...initial, installed: [{ ...item, enabled: true }] }).mockResolvedValueOnce(null);
  click("Autoriser et activer");
  sent({ action: "enable", id: "masque", sha256, enabled: true, permissions: aliases.permissions });
  fireEvent.click(await screen.findByText(`Rubrique : ${aliases.name}`));
  const address = await screen.findByLabelText<HTMLInputElement>(/Adresse du service/);
  const path = `${storePath}/masque/actions`;
  sent({ sha256, request: { action: "status" } }, path);
  expect(address.value).toBe("");
  const destination = "https://alias.exemple.fr";
  const token = screen.getByLabelText<HTMLInputElement>("Jeton API dédié");
  fireEvent.change(address, { target: { value: destination } });
  fireEvent.change(token, { target: { value: "secret" } });
  api.mockResolvedValueOnce({ destination, binding: "unique", provider: "Masque", aliases: [], page: 1, more: false });
  click("Connecter et afficher les alias");
  expect(token.value).toBe("");
  sent({ sha256, request: { action: "connect", url: destination, token: "secret" } }, path);
  await screen.findByText(/Aucun alias/);
  const signal = api.mock.calls.at(-1)?.[1]?.signal;
  click("Gérer l’extension");
  expect(signal?.aborted).toBe(true);
});

it("isole les rubriques par identifiant et referme le panneau à la déconnexion", async () => {
  const local = { ...installed, enabled: true, sourceId: null };
  const other = { ...installed, enabled: true, manifest: aliases };
  const missing = { ...installed, enabled: true, sourceId: remote.id, manifest: wasm };
  const mismatch = { ...installed, enabled: true, publicKey: otherKey, manifest: rspamd };
  await open({ ...initial, installed: [local, other, missing, mismatch] });
  expect(screen.getAllByText(/^Rubrique :/).map((el) => el.textContent)).toEqual([
    `Rubrique : ${template.name}`, `Rubrique : ${aliases.name}`,
  ]);
  click(`Rubrique : ${template.name}`);
  const input = await screen.findByLabelText("Texte");
  fireEvent.change(input, { target: { value: "brouillon" } });
  expect(api).toHaveBeenCalledTimes(1);
  api.mockResolvedValueOnce(null).mockResolvedValueOnce(initial);
  click(`Rubrique : ${aliases.name}`);
  await screen.findByLabelText("Jeton API dédié");
  expect(screen.queryByDisplayValue("brouillon")).toBeNull();
  const signal = api.mock.calls.at(-1)?.[1]?.signal;
  act(() => connection.change());
  expect(signal?.aborted).toBe(true);
  expect(screen.queryByLabelText("Jeton API dédié")).toBeNull();
  await screen.findByText("Découvrir");
  expect(screen.queryByText(/^Rubrique :/)).toBeNull();
});

it("retire uniquement les rubriques de la source révoquée pendant la requête", async () => {
  const personal = { ...installed, enabled: true, sourceId: remote.id, publicKey: otherKey, manifest: aliases };
  await open({ ...active, sources: [source, remote], installed: [...active.installed, personal] });
  let finish!: (value: Snapshot) => void;
  api.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  click("Sources");
  click("Retirer");
  click("Confirmer le retrait");
  expect(screen.queryByText(`Rubrique : ${aliases.name}`)).toBeNull();
  expect(screen.getByText(`Rubrique : ${template.name}`)).toBeTruthy();
  await act(async () => finish(active));
  expect(screen.queryByText(`Rubrique : ${aliases.name}`)).toBeNull();
});

it("épingle la clé inspectée, actualise puis retire une source sans retirer le catalogue intégré", async () => {
  await open();
  const withRemote = { ...initial, sources: [source, remote] };
  api.mockResolvedValueOnce(remote).mockResolvedValueOnce(withRemote).mockResolvedValueOnce(withRemote)
    .mockResolvedValueOnce({ ...initial, installed: [{ ...installed, publicKey: otherKey, sourceId: remote.id }] });
  click("Sources");
  expect(screen.queryByText("Retirer")).toBeNull();
  fireEvent.change(screen.getByLabelText("Ajouter une source"), { target: { value: url } });
  click("Vérifier la source");
  sent({ action: "inspect_source", url });
  await screen.findByText(otherKey);
  const add = screen.getByRole<HTMLButtonElement>("button", { name: "Ajouter la source" });
  expect(add.disabled).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(add);
  sent({ action: "add_source", url, publicKey: otherKey });
  fireEvent.click(await screen.findByText("Actualiser"));
  sent({ action: "refresh", sourceId: remote.id });
  await screen.findByText("Source actualisée.");
  click("Retirer");
  expect(screen.getByText(/désactive toutes ses extensions/)).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(4);
  click("Confirmer le retrait");
  sent({ action: "remove_source", sourceId: remote.id });
  await screen.findByText(/Source retirée/);
  click("Installées");
  expect(screen.getByRole<HTMLButtonElement>("switch").disabled).toBe(true);
  expect(screen.getByText("Supprimer")).toBeTruthy();
});

it("refuse les gros fichiers, confirme la clé à chaque essai et conserve exactement l’enveloppe UTF-8", async () => {
  await open();
  upload(new File([new Uint8Array(1024 * 1024 + 1)], "gros.lavande-ext"));
  await screen.findByText(/1 Mio/);
  expect(api).toHaveBeenCalledTimes(1);
  const raw = ' {"payload":"ZXhhbXBsZQ=="}\n';
  const file = new File([raw], "manuel.lavande-ext");
  const local = { ...installed, sourceId: null };
  api.mockResolvedValueOnce(local).mockResolvedValueOnce(local).mockResolvedValueOnce({ ...initial, installed: [local] });
  upload(file);
  await screen.findByText(publicKey);
  sent({ action: "inspect_file", file: raw });
  fireEvent.click(screen.getByRole("checkbox"));
  click("Annuler");
  upload(file);
  const install = await screen.findByRole<HTMLButtonElement>("button", { name: "Installer le fichier" });
  expect(install.disabled).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(install);
  sent({ action: "install_file", file: raw, sha256, publicKey });
  await screen.findByText("Importée depuis un fichier");
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
});

it("refuse de remplacer une installation du catalogue par un fichier même signé de la même clé", async () => {
  await open(active);
  api.mockResolvedValueOnce({ ...installed, sourceId: null, manifest: { ...template, version: "2.0.0" } });
  upload(new File(["{}"], "maj.lavande-ext"));
  await screen.findByText(/même source, la même clé/);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(api).toHaveBeenCalledTimes(2);
});

it("propose 1.10 après 1.9, impose la réactivation et lie le nouveau consentement à la nouvelle empreinte", async () => {
  const next = { ...offer, sha256: "b".repeat(64), manifest: { ...template, version: "1.10.0" } };
  await open({ ...active, available: [next] });
  const item = { ...next, enabled: false, publicKey };
  api.mockResolvedValueOnce({ ...initial, available: [next], installed: [item] })
    .mockResolvedValueOnce({ ...initial, available: [next], installed: [{ ...item, enabled: true }] });
  click("Mises à jour");
  click("Mettre à jour");
  expect(screen.getByText(/devrez réactiver/)).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(1);
  click("Confirmer la mise à jour");
  sent({ action: "install", sourceId: source.id, id: template.id, sha256: next.sha256 });
  fireEvent.click(await screen.findByRole("switch"));
  expect(screen.queryByText(`Rubrique : ${template.name}`)).toBeNull();
  click("Autoriser et activer");
  sent({ action: "enable", id: template.id, sha256: next.sha256, permissions: [], enabled: true });
  await screen.findByText(`Rubrique : ${template.name}`);
});

it.each([
  { version: "1.9.0", key: publicKey, sourceId: source.id },
  { version: "1.8.9", key: publicKey, sourceId: source.id },
  { version: "2.0.0", key: otherKey, sourceId: source.id },
  { version: "2.0.0", key: publicKey, sourceId: remote.id },
])("écarte une offre non croissante ou d’une autre origine : %o", async ({ version, key, sourceId }) => {
  const next = { ...offer, manifest: { ...template, version } };
  await open({ ...initial, available: [next], installed: [{ ...installed, publicKey: key, sourceId }] });
  expect(screen.queryByText("Installer")).toBeNull();
  expect(screen.queryByText("Mettre à jour")).toBeNull();
  click("Mises à jour");
  expect(screen.getByText(/Aucune mise à jour/)).toBeTruthy();
});

it.each([
  { ...template, panel: { kind: "template", button: "OK", label: "Test" } },
  { ...template, panel: { ...template.panel, template: "{input}{input}" } },
  { ...aliases, panel: { ...aliases.panel, activePath: undefined } },
  { ...aliases, panel: { ...aliases.panel, infoPath: "https://exemple.fr/api/info" } },
  { ...aliases, panel: { ...aliases.panel, aliasesPath: "/api//aliases" } },
  { ...aliases, permissions: ["network", "credentials", "remote_write"] },
  { ...template, permissions: ["network"] },
  { ...rspamd, id: "autre" },
  { ...rspamd, name: "Autre" },
  { ...template, id: "rspamd" },
  { ...rspamd, panel: { kind: "rspamd", url: "https://exemple.fr" } },
  { ...rspamd, permissions: ["mail_scan", "spam_learn", "spam_move"] },
  { ...rspamd, permissions: ["mail_scan", "spam_move"] },
  { ...wasm, panel: { kind: "script" } },
  { ...template, id: "../compte" },
])("rejette les panneaux et consentements mal formés sans exécution ni repli V1 (%#)", async (manifest) => {
  api.mockResolvedValueOnce({ ...initial, installed: [{ ...installed, manifest, enabled: true }] });
  render(<ExtensionsSettings />);
  await screen.findByText(/Catalogue d’extensions invalide/);
  expect(screen.queryByRole("switch")).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
});

it("ne rétrograde pas en V1 après un refus du serveur V2", async () => {
  api.mockRejectedValueOnce(new ApiError("Accès refusé", "config", 403));
  render(<ExtensionsSettings />);
  await screen.findByText(/Accès refusé/);
  expect(api).toHaveBeenCalledTimes(1);
});

it("annule les inspections en cours et ignore leur réponse après un changement de serveur", async () => {
  await open();
  let finish!: (value: Source) => void;
  api.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce(initial);
  click("Sources");
  fireEvent.change(screen.getByLabelText("Ajouter une source"), { target: { value: url } });
  click("Vérifier la source");
  const signal = api.mock.calls.at(-1)?.[1]?.signal;
  act(() => connection.change());
  expect(signal?.aborted).toBe(true);
  await screen.findByText("Découvrir");
  await act(async () => finish(remote));
  expect(screen.queryByText(otherKey)).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("resynchronise les permissions après un échec de révocation", async () => {
  await open(active);
  click("Installées");
  await screen.findByText(`Rubrique : ${template.name}`);
  api.mockRejectedValueOnce(new Error("Coffre inaccessible")).mockResolvedValueOnce({ ...initial, installed: [installed] });
  fireEvent.click(screen.getByRole("switch"));
  expect(screen.queryByText(`Rubrique : ${template.name}`)).toBeNull();
  await screen.findByText(/Coffre inaccessible/);
  await waitFor(() => expect(api).toHaveBeenCalledTimes(3));
  click("Installées");
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
});
