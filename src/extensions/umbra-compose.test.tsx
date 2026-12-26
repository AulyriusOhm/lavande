import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, request } from "@/lib/api";
import { baseDraft, retargetDraft } from "@/lib/draft";
import { MAILS } from "@/lib/mail";
import { ComposeScreen } from "@/screens/compose-screen";
import type { UmbraSession } from "./umbra-api";
import { UmbraComposeButton, UmbraComposer } from "./umbra-compose";
import { useUmbra } from "./use-umbra";

vi.mock("./use-umbra", () => ({ useUmbra: vi.fn() }));
const store = vi.hoisted(() => ({
  mailAccounts: [{ id: "perso", label: "Perso", email: "real@example.org" }],
  mails: [{ id: "relay", umbra: { id: "a1", email: "shop@example.org", replyTo: "contact@example.org" } }, { id: "normal" }],
  folderRecords: [], mode: "api",
}));
vi.mock("@/lib/store", () => ({ useMailStore: () => store }));
vi.mock("@/lib/prefs", () => ({
  activeSignature: () => "<p>Signature réelle</p>",
  usePrefs: () => ({ signatures: [], llm: {}, threadView: "inline" }),
}));

const invoke = vi.fn();
const session: UmbraSession = { binding: "connection-id", destination: "https://alias.example.org", invoke };
const alias = { id: "a1", email: "shop@example.org", active: true };
const inactive = { id: "a2", email: "inactive@example.org", active: false };
const page = { binding: session.binding, destination: session.destination, capabilities: { compose: true },
  page: 1, more: false, aliases: [alias, inactive] };
const to = "contact@example.org";
const subject = "Question";
const body = "Bonjour\n<b>Texte brut</b>";
const props = { session, alias, to, subject, onClose: vi.fn() };
const open = () => fireEvent.click(screen.getByRole("button", { name: /Écrire avec un alias Umbra/ }));
const dialog = () => within(screen.getByRole("dialog", { name: /Message privé/ }));
const change = (label: string, value: string) => fireEvent.change(dialog().getByLabelText(label), { target: { value } });
const review = () => dialog().getByRole<HTMLButtonElement>("button", { name: /Vérifier avant/ });
const confirm = () => dialog().getByRole("button", { name: /Confirmer l’envoi/ });

beforeEach(() => {
  vi.mocked(useUmbra).mockReturnValue(session);
  invoke.mockReset();
  props.onClose.mockReset();
  store.mode = "api";
});

it("isole le brouillon, les raccourcis et les fichiers, puis confirme une seule fois l’envoi par alias", async () => {
  const onSend = vi.fn();
  const onDraftChange = vi.fn();
  const draft = { ...baseDraft("perso", false, false), to: "normal@example.org", subject: "Objet habituel", body: "<p>Ne pas copier</p>" };
  let finish!: () => void;
  invoke.mockResolvedValueOnce(page).mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ sent: true });
  }));
  render(<ComposeScreen draft={draft} onDraftChange={onDraftChange} onSend={onSend} onClose={vi.fn()} />);
  expect(invoke).not.toHaveBeenCalled();
  open();
  fireEvent.click(await dialog().findByText(alias.email));
  expect(dialog().queryByText(/Signature réelle|real@example.org|Ne pas copier/)).toBeNull();
  expect(dialog().getAllByRole<HTMLInputElement>("textbox").map((el) => el.value)).toEqual(["", "", ""]);
  expect(dialog().queryByLabelText(/Joindre/)).toBeNull();
  const text = dialog().getByLabelText("Message en texte brut");
  fireEvent.keyDown(text, { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(text, { key: "Enter", metaKey: true });
  fireEvent.drop(text, { dataTransfer: { types: ["Files"], files: [new File(["secret"], "secret.txt")] } });
  change("Destinataire unique", to);
  change("Objet", ` ${subject} `);
  change("Message en texte brut", body);
  fireEvent.click(review());
  expect(invoke).toHaveBeenCalledTimes(1);
  for (const value of [session.destination, alias.email, to, subject]) expect(dialog().getByText(value, { exact: false })).toBeTruthy();
  expect(dialog().getByText(/<b>Texte brut<\/b>/)).toBeTruthy();
  fireEvent.click(dialog().getByText("Modifier"));
  fireEvent.click(review());
  const send = confirm();
  fireEvent.click(send);
  fireEvent.click(send);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(dialog().getByRole("status").textContent).toMatch(/Envoi via/);
  await act(async () => finish());
  expect(dialog().getByRole("status").textContent).toMatch(/confirmé/);
  expect(invoke.mock.calls).toEqual([
    ["list", { binding: session.binding, page: 1 }],
    ["send", { binding: session.binding, id: alias.id, email: alias.email, to, subject, body }],
  ]);
  fireEvent.click(dialog().getByLabelText("Fermer le message Umbra"));
  expect(screen.getByDisplayValue(draft.subject)).toBeTruthy();
  expect(onSend).not.toHaveBeenCalled();
  expect(onDraftChange).not.toHaveBeenCalled();
});

it("avertit uniquement sur la réponse ordinaire au message Umbra, hors démo et si connecté", () => {
  const compose = (replyTargetId?: string) => (
    <ComposeScreen draft={{ ...baseDraft("perso", false, false), replyTargetId }} onDraftChange={vi.fn()} onClose={vi.fn()} />
  );
  const { rerender } = render(compose("relay"));
  expect(screen.getByText(/adresse réelle.*Répondre avec l’alias/)).toBeTruthy();
  rerender(compose("normal"));
  expect(screen.queryByText(/adresse réelle/)).toBeNull();
  rerender(compose());
  expect(screen.queryByText(/adresse réelle/)).toBeNull();
  vi.mocked(useUmbra).mockReturnValue(null);
  rerender(compose("relay"));
  expect(screen.queryByText(/adresse réelle/)).toBeNull();
  vi.mocked(useUmbra).mockReturnValue(session);
  store.mode = "demo";
  rerender(compose("relay"));
  expect(screen.queryByText(/adresse réelle|Alias Umbra/)).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it("conserve l’avertissement dans une fenêtre détachée sans le message et le retire au changement de cible", () => {
  const relay = { ...MAILS[0], id: "hors-liste", umbra: { id: alias.id, email: alias.email, replyTo: to } };
  const draft = retargetDraft(baseDraft("perso", false, false), relay, false);
  const { rerender } = render(<ComposeScreen draft={structuredClone(draft)} onDraftChange={vi.fn()} onClose={vi.fn()} />);
  expect(screen.getByText(/adresse réelle.*Répondre avec l’alias/)).toBeTruthy();
  const next = retargetDraft(draft, MAILS[1], false);
  rerender(<ComposeScreen draft={next} onDraftChange={vi.fn()} onClose={vi.fn()} />);
  expect(screen.queryByText(/adresse réelle/)).toBeNull();
});

it("permet de créer et sélectionner un alias sans imbriquer les formulaires", async () => {
  invoke.mockResolvedValueOnce({ ...page, aliases: [] }).mockResolvedValueOnce(alias);
  render(<UmbraComposeButton />);
  open();
  fireEvent.click(await dialog().findByText("Créer un alias"));
  await dialog().findByLabelText("Domaine");
  expect(document.querySelector("form form")).toBeNull();
  change("Domaine", "example.org");
  fireEvent.click(dialog().getByText("Créer l’alias"));
  await dialog().findByText(alias.email);
  expect(review().disabled).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith("create", { binding: session.binding, domain: "example.org", description: "" });
});

it("recherche uniquement des alias actifs et garde le filtre sur les autres pages", async () => {
  invoke.mockResolvedValueOnce(page).mockResolvedValueOnce({ ...page, aliases: [inactive], more: true })
    .mockResolvedValueOnce({ ...page, page: 2 });
  render(<UmbraComposeButton />);
  open();
  await dialog().findByText(alias.email);
  expect(dialog().queryByText(inactive.email)).toBeNull();
  change("Rechercher un alias actif", " shop ");
  fireEvent.click(dialog().getByText("Rechercher"));
  fireEvent.click(await dialog().findByText("Suivante"));
  fireEvent.click(await dialog().findByText(alias.email));
  expect(invoke.mock.calls.slice(1)).toEqual([1, 2].map((page) => ["list", { binding: session.binding, page, search: "shop" }]));
  expect(dialog().getByText("Changer d’alias")).toBeTruthy();
});

it.each([{ capabilities: {} }, { binding: "obsolete" }, { destination: "https://other.example.org" }])(
  "refuse une liste sans capacité d’envoi ou liée à une autre connexion : %j", async (override) => {
    invoke.mockResolvedValueOnce({ ...page, ...override });
    render(<UmbraComposeButton />);
    open();
    await dialog().findByRole("alert");
    expect(dialog().queryByText(alias.email)).toBeNull();
    expect(dialog().queryByText("Créer un alias")).toBeNull();
  },
);

it("verrouille l’alias fourni et contrôle destinataire, contenu UTF-8 et taille JSON", () => {
  render(<UmbraComposer {...props} />);
  expect(dialog().queryByText("Changer d’alias")).toBeNull();
  expect(review().disabled).toBe(true);
  change("Message en texte brut", body);
  for (const address of [`${to},autre@example.org`, "a..b@example.org", "nom@-example.org"]) {
    change("Destinataire unique", address);
    expect(review().disabled).toBe(true);
  }
  change("Destinataire unique", to);
  change("Objet", "É".repeat(513));
  expect(review().disabled).toBe(true);
  change("Objet", subject);
  change("Message en texte brut", "\u0000");
  expect(review().disabled).toBe(true);
  change("Message en texte brut", "é".repeat(10 * 1024));
  expect(review().disabled).toBe(false);
  change("Message en texte brut", "é".repeat(10 * 1024 + 1));
  expect(review().disabled).toBe(true);
  expect(dialog().getByRole("alert").textContent).toMatch(/20 Kio/);
  change("Message en texte brut", '"'.repeat(16 * 1024));
  expect(review().disabled).toBe(true);
  expect(dialog().getByRole("alert").textContent).toMatch(/volumineux/);
  expect(invoke).not.toHaveBeenCalled();
});

it.each(["me+tag=x@example.org", "o'connor@example.org", "a.!#$%&'*+-/=?^_`{|}~@example.org"])(
  "accepte le destinataire dot-atom %s jusqu’à l’envoi", async (address) => {
    invoke.mockResolvedValueOnce({ sent: true });
    render(<UmbraComposer {...props} to={address} />);
    change("Message en texte brut", body);
    fireEvent.click(review());
    expect(dialog().getByText(address)).toBeTruthy();
    fireEvent.click(confirm());
    await dialog().findByText(/Envoi confirmé/);
    expect(invoke).toHaveBeenCalledWith("send", expect.objectContaining({ to: address }));
  },
);

it("annule le changement d’alias après une erreur de liste sans perdre le brouillon", async () => {
  invoke.mockResolvedValueOnce(page).mockRejectedValueOnce(new Error("réseau"));
  render(<UmbraComposer {...props} alias={undefined} />);
  fireEvent.click(await dialog().findByText(alias.email));
  change("Message en texte brut", body);
  fireEvent.click(dialog().getByText("Changer d’alias"));
  await dialog().findByRole("alert");
  fireEvent.click(dialog().getByText("Annuler le changement d’alias"));
  expect(dialog().getByText(alias.email)).toBeTruthy();
  expect(dialog().getAllByRole<HTMLInputElement>("textbox").map((el) => el.value)).toEqual([to, subject, body]);
  expect(review().disabled).toBe(false);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("distingue le refus avant envoi et redemande une confirmation après sélection d’un alias actif", async () => {
  const replacement = { ...alias, id: "a3", email: "other@example.org" };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ kind: "alias_inactive", error: "inactif" }, { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  invoke.mockResolvedValueOnce(page)
    .mockImplementationOnce(() => request("/extensions/store/umbra/actions", { method: "POST" }))
    .mockResolvedValueOnce({ ...page, aliases: [replacement] }).mockResolvedValueOnce({ sent: true });
  render(<UmbraComposer {...props} alias={undefined} />);
  fireEvent.click(await dialog().findByText(alias.email));
  change("Message en texte brut", body);
  fireEvent.click(review());
  fireEvent.click(confirm());
  expect((await dialog().findByRole("alert")).textContent).toMatch(/Message non envoyé.*inactif/);
  expect(review().disabled).toBe(true);
  expect(dialog().getAllByRole<HTMLInputElement>("textbox").map((el) => el.value)).toEqual([to, subject, body]);
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(dialog().getByText("Changer d’alias"));
  fireEvent.click(await dialog().findByText(replacement.email));
  fireEvent.click(review());
  expect(invoke).toHaveBeenCalledTimes(3);
  fireEvent.click(confirm());
  await dialog().findByText(/Envoi confirmé/);
  expect(invoke).toHaveBeenLastCalledWith("send", { binding: session.binding, id: replacement.id, email: replacement.email, to, subject, body });
});

it.each(["rejet", "conflit", "réponse invalide"])("n’autorise aucune répétition après un envoi incertain (%s)", async (failure) => {
  if (failure === "rejet") invoke.mockRejectedValueOnce(new Error("secret"));
  else if (failure === "conflit") invoke.mockRejectedValueOnce(new ApiError("secret", "extension", 409));
  else invoke.mockResolvedValueOnce({ sent: false });
  render(<UmbraComposer {...props} />);
  change("Message en texte brut", body);
  fireEvent.click(review());
  fireEvent.click(confirm());
  const alert = await dialog().findByRole("alert");
  expect(alert.textContent).toMatch(/peut-être déjà été envoyé/);
  expect(alert.textContent).not.toMatch(/secret/);
  expect(dialog().getAllByRole("button")).toEqual([dialog().getByLabelText("Fermer le message Umbra")]);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("réinitialise le formulaire au changement de connexion et refuse un alias désactivé", () => {
  const { rerender } = render(<UmbraComposer {...props} />);
  change("Message en texte brut", body);
  fireEvent.click(review());
  rerender(<UmbraComposer {...props} session={{ ...session, binding: "other" }} />);
  expect(dialog().getByLabelText<HTMLTextAreaElement>("Message en texte brut").value).toBe("");
  rerender(<UmbraComposer {...props} alias={inactive} />);
  expect(dialog().getByRole("alert").textContent).toMatch(/inactif/);
  expect(invoke).not.toHaveBeenCalled();
});

it("ferme le dialogue en cas de déconnexion et ne le rouvre pas au retour de l’extension", async () => {
  invoke.mockResolvedValueOnce(page);
  const { rerender } = render(<UmbraComposeButton />);
  open();
  fireEvent.click(await dialog().findByText(alias.email));
  change("Message en texte brut", body);
  vi.mocked(useUmbra).mockReturnValue(null);
  rerender(<UmbraComposeButton />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  vi.mocked(useUmbra).mockReturnValue(session);
  rerender(<UmbraComposeButton />);
  expect(screen.queryByRole("dialog")).toBeNull();
});
