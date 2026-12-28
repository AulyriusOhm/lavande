import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ExtensionsSettings } from "./test-settings";
import { AliasesPanel } from "./umbra";
import type { AliasFilter, LogEntry, Page } from "./umbra-api";

const destination = "https://alias.example.org";
const catalog = [{ id: "umbra", name: "Umbra", enabled: true, apiVersion: 1, capabilities: ["credentials", "network", "remote_write"] }];
const alias = { id: "al_1", email: "shop@example.org", active: true };
const binding = "connection-id";
const page = { destination, binding, provider: "Umbra", page: 1, more: false, aliases: [alias] };

it("connecte Umbra, suspend un alias sur demande et efface le jeton", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 405 }))
    .mockResolvedValueOnce(Response.json(catalog))
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json(page))
    .mockResolvedValueOnce(Response.json({ id: alias.id, active: false }))
    .mockResolvedValueOnce(Response.json(null));
  vi.stubGlobal("fetch", fetch);
  render(<ExtensionsSettings />);
  fireEvent.change(await screen.findByLabelText(/Adresse du service/), { target: { value: destination } });
  const token = screen.getByLabelText<HTMLInputElement>("Jeton API dédié");
  fireEvent.change(token, { target: { value: "private-token" } });
  fireEvent.click(screen.getByText("Connecter et afficher les alias"));
  expect(token.value).toBe("");
  const toggle = await screen.findByRole("switch", { name: alias.email });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByText("Nouvel alias")).toBeNull();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  fireEvent.click(screen.getByText("Déconnecter et effacer le jeton"));
  await screen.findByLabelText(/Adresse du service/);
  expect(fetch.mock.calls.slice(2).map(([url, init]) => {
    expect(url).toBe("/api/extensions/umbra/actions");
    return JSON.parse(init.body).request;
  })).toEqual([
    { action: "status" },
    { action: "connect", url: destination, token: "private-token" },
    { action: "set_active", binding, id: alias.id, active: false },
    { action: "disconnect", binding },
  ]);
});

it("attend une demande explicite et ne bascule pas un alias en cas d’erreur", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(catalog))
    .mockResolvedValueOnce(Response.json({ destination, binding }))
    .mockResolvedValueOnce(Response.json({ ...page, provider: "Addy.io" }))
    .mockResolvedValueOnce(Response.json({ error: "Jeton refusé.", kind: "extension" }, { status: 502 }));
  vi.stubGlobal("fetch", fetch);
  render(<ExtensionsSettings />);
  const list = await screen.findByText("Afficher les alias");
  expect(fetch).toHaveBeenCalledTimes(3);
  fireEvent.click(list);
  await screen.findByText(/Addy.io/);
  const toggle = screen.getByRole("switch", { name: alias.email });
  fireEvent.click(toggle);
  await screen.findByText(/Jeton refusé/);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});

const capabilities = { filter_logs: true, quarantine: true, llm_filter: true, compose: true };
const fullPage: Page = { ...page, capabilities, aliases: [{ ...alias, description: "Achats", emails_forwarded: 32, emails_blocked: 0 }] };

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function open(result = fullPage) {
  const invoke = vi.fn().mockResolvedValueOnce({ binding, destination }).mockResolvedValueOnce(result);
  render(<AliasesPanel invoke={invoke} advanced />);
  fireEvent.click(await screen.findByText("Afficher les alias"));
  await screen.findByText(alias.email);
  expect(invoke.mock.calls).toEqual([["status", {}], ["list", { binding, page: 1 }]]);
  return invoke;
}

it("distingue les totaux de page, les valeurs absentes et les zéros", async () => {
  const invoke = await open({ ...fullPage, more: true, aliases: [
    { ...alias, emails_forwarded: 32, emails_sent: 5, emails_blocked: 0 },
    { ...alias, id: "second", email: "second@example.org", active: false, emails_forwarded: 10, emails_blocked: 0 },
  ] });
  const overview = within(screen.getByRole("region", { name: "Vue d’ensemble" }));
  expect(overview.getByText(/Alias de cette page/)).toBeTruthy();
  expect(overview.getByText("42")).toBeTruthy();
  expect(overview.getByText("0")).toBeTruthy();
  expect(overview.getByText("Incomplet")).toBeTruthy();
  expect(overview.queryByText("Réponses")).toBeNull();
  expect(screen.getByTitle("Envoyés").textContent).toContain("5");
  invoke.mockResolvedValueOnce(fullPage);
  change("Rechercher un alias", "shop");
  click("Rechercher");
  await screen.findByText(/Résultats affichés/);
  expect(overview.getByText("32")).toBeTruthy();
  expect(overview.queryByText("Envoyés")).toBeNull();
});

it("copie uniquement l’adresse choisie sans contacter Umbra", async () => {
  const invoke = await open();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  try {
    click(`Copier ${alias.email}`);
    await screen.findByText("Adresse copiée.");
    expect(writeText.mock.calls).toEqual([[alias.email]]);
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("attend la confirmation distante de la suspension et conserve les actions du pilote en v2", async () => {
  const invoke = await open();
  let done!: () => void;
  invoke.mockImplementationOnce(() => new Promise((resolve) => {
    done = () => resolve({ id: alias.id, active: false });
  })).mockResolvedValueOnce({ ...fullPage, aliases: [{ ...alias, active: false }] }).mockResolvedValueOnce(null);
  expect(screen.getByText(`Umbra · ${destination}`)).toBeTruthy();
  const toggle = screen.getByRole<HTMLButtonElement>("switch", { name: alias.email });
  expect(screen.getByRole("button", { name: `Écrire avec ${alias.email}` })).toBeTruthy();
  fireEvent.click(toggle);
  expect(toggle.disabled).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await act(async () => done());
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByRole("button", { name: /Écrire avec/ })).toBeNull();
  click("Actualiser les alias");
  await waitFor(() => expect(toggle.disabled).toBe(false));
  click("Déconnecter et effacer le jeton");
  await screen.findByLabelText("Jeton API dédié");
  expect(invoke.mock.calls.slice(2)).toEqual([
    ["set_active", { binding, id: alias.id, active: false }], ["list", { binding, page: 1 }], ["disconnect", { binding }],
  ]);
});

it("recherche sur validation et pagine avec le terme appliqué, pas avec le brouillon", async () => {
  const invoke = await open();
  invoke.mockResolvedValueOnce({ ...fullPage, more: true }).mockResolvedValueOnce({ ...fullPage, page: 2, aliases: [] })
    .mockResolvedValueOnce(fullPage);
  change("Rechercher un alias", "  boutique  ");
  expect(invoke).toHaveBeenCalledTimes(2);
  click("Rechercher");
  await screen.findByText("Page 1");
  change("Rechercher un alias", "autre");
  click("Suivante");
  await screen.findByText("Page 2");
  expect(screen.getByText(/Aucun alias ne correspond/)).toBeTruthy();
  click("Effacer la recherche");
  await screen.findByText(alias.email);
  expect(invoke.mock.calls.slice(2)).toEqual([
    ["list", { binding, page: 1, search: "boutique" }], ["list", { binding, page: 2, search: "boutique" }], ["list", { binding, page: 1 }],
  ]);
});

it("crée sur demande un alias personnalisé ou aléatoire sur le domaine choisi", async () => {
  const invoke = await open();
  const custom = { id: "custom", email: "factures@mail.exemple.fr", active: true };
  const random = { id: "random", email: "abcd@mail.exemple.fr", active: true };
  invoke.mockResolvedValueOnce({ domains: ["exemple.fr", "mail.exemple.fr"], default_domain: "mail.exemple.fr" })
    .mockResolvedValueOnce(custom).mockResolvedValueOnce(random);
  click("Nouvel alias");
  click("Personnalisé");
  change("Domaine", "mail.exemple.fr");
  for (const invalid of ["non..valide", "shop+tag"]) {
    change("Nom avant le @", invalid);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Créer l’alias" }).disabled).toBe(true);
  }
  expect(invoke).toHaveBeenCalledTimes(2);
  click("Mes domaines");
  await screen.findByRole("combobox");
  change("Nom avant le @", "factures");
  change("Description (facultatif)", "  Courses  ");
  click("Créer l’alias");
  await screen.findByText(custom.email);
  click("Nouvel alias");
  change("Domaine", "mail.exemple.fr");
  click("Créer l’alias");
  await screen.findByText(random.email);
  expect(invoke.mock.calls.slice(2)).toEqual([
    ["domains", { binding }],
    ["create", { binding, domain: "mail.exemple.fr", description: "Courses", local_part: "factures" }],
    ["create", { binding, domain: "mail.exemple.fr", description: "" }],
  ]);
});

it("affiche les compteurs disponibles et modifie uniquement la description puis les champs explicites du filtre", async () => {
  const invoke = await open({ ...fullPage, llm_configured: false });
  const target = { binding, id: alias.id };
  const filter: AliasFilter = { enabled: false, prompt: "Factures", on_error: "quarantine", threshold: 0.6, bypass_replies: true };
  const next = { ...filter, enabled: true, prompt: "Reçus", on_error: "forward", threshold: 0.8, bypass_replies: false };
  invoke.mockResolvedValueOnce({ ...alias, description: "Services" }).mockResolvedValueOnce({ ...filter, rules: [{ id: 1 }] })
    .mockRejectedValueOnce(new Error("Filtre refusé")).mockResolvedValueOnce(next);
  click(`Détails de ${alias.email}`);
  const details = within(screen.getByLabelText("Statistiques"));
  expect(details.getByText("32")).toBeTruthy();
  expect(details.getByText("0")).toBeTruthy();
  expect(screen.queryByText("Envoyés")).toBeNull();
  change("Description", " Services ");
  expect(invoke).toHaveBeenCalledTimes(2);
  click("Enregistrer la description");
  await screen.findByText("Description enregistrée.");
  click("Afficher le filtre IA");
  await screen.findByText(/Aucun fournisseur IA/);
  fireEvent.click(screen.getByRole("switch", { name: "Activer le filtre IA" }));
  change("Consignes de transfert", "   ");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Enregistrer le filtre" }).disabled).toBe(true);
  change("Consignes de transfert", next.prompt);
  change("Seuil de transfert", "0.8");
  change("En cas d’erreur", "forward");
  fireEvent.click(screen.getByLabelText("Ne pas filtrer les réponses"));
  expect(invoke).toHaveBeenCalledTimes(4);
  click("Enregistrer le filtre");
  await screen.findByText("Filtre refusé");
  expect(screen.getByDisplayValue("Reçus")).toBeTruthy();
  click("Enregistrer le filtre");
  await screen.findByText("Filtre IA enregistré.");
  expect(invoke.mock.calls.slice(2)).toEqual([
    ["update", { ...target, description: "Services" }], ["filter", target],
    ["save_filter", { ...target, filter: next }], ["save_filter", { ...target, filter: next }],
  ]);
});

const entry: LogEntry = {
  id: "log1", alias_id: alias.id, alias_address: alias.email, from: "ami@example.org", subject: "Reçu",
  received_at: "2026-03-01T10:15:00Z", decision: "quarantined", llm_reason: "Score insuffisant", releasable: true, released_at: null,
};

it("parcourt le journal et la quarantaine par curseur et confirme la libération d’un seul message", async () => {
  const invoke = await open();
  const first = { data: [entry], next_cursor: "older" };
  const last = { data: [{ ...entry, id: "log2", subject: "Ancien", releasable: false }], next_cursor: null };
  invoke.mockResolvedValueOnce(first).mockResolvedValueOnce(last).mockResolvedValueOnce(first).mockResolvedValueOnce(last)
    .mockResolvedValueOnce({ released: true, already_released: false });
  click("Journal");
  await screen.findByText("Reçu");
  click("Charger la suite");
  await screen.findByText("Ancien");
  click("Quarantaine");
  await screen.findByText("Messages en quarantaine");
  expect(screen.queryByText("Ancien")).toBeNull();
  click("Charger la suite");
  await screen.findByText("Ancien");
  click("Libérer");
  click("Annuler");
  click("Libérer");
  expect(invoke).toHaveBeenCalledTimes(6);
  click("Confirmer la libération");
  await screen.findByText("Message libéré.");
  expect(screen.queryByText("Reçu")).toBeNull();
  expect(screen.queryByText("Libérer")).toBeNull();
  click("Alias");
  expect(screen.getByText(alias.email)).toBeTruthy();
  expect(invoke.mock.calls.slice(2)).toEqual([
    ["logs", { binding }], ["logs", { binding, cursor: "older" }],
    ["logs", { binding }], ["logs", { binding, cursor: "older" }],
    ["release", { binding, id: entry.id }],
  ]);
});

it("affiche les erreurs IA retenues même après une page entièrement libérée", async () => {
  const invoke = await open();
  invoke.mockResolvedValueOnce({ data: [{ ...entry, decision: "forwarded" }], next_cursor: "older" })
    .mockResolvedValueOnce({ data: [{ ...entry, id: "log2", subject: "Retenu", decision: "error" }], next_cursor: null });
  click("Quarantaine");
  await screen.findByText(/Aucun résultat sur les pages chargées/);
  expect(screen.queryByText("Reçu")).toBeNull();
  click("Charger la suite");
  await screen.findByText("Retenu");
  expect(screen.getByText("Libérer")).toBeTruthy();
});

it("respecte les capacités du fournisseur", async () => {
  const invoke = await open({ ...fullPage, capabilities: { llm_filter: false, quarantine: false, filter_logs: true } });
  click(`Détails de ${alias.email}`);
  expect(screen.queryByText("Afficher le filtre IA")).toBeNull();
  expect(screen.queryByText("Quarantaine")).toBeNull();
  expect(screen.queryByRole("button", { name: /Écrire avec/ })).toBeNull();
  invoke.mockResolvedValueOnce({ data: [entry], next_cursor: null });
  click("Journal");
  await screen.findByText("Reçu");
  expect(screen.queryByText("Libérer")).toBeNull();
});
