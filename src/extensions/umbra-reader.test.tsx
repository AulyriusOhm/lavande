import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, request } from "@/lib/api";
import { MAILS, type Mail } from "@/lib/mail";
import { UmbraReader } from "./umbra-reader";
import { invalidateUmbra } from "./use-umbra";

vi.mock("@/lib/api", async (original) => ({ ...await original<typeof import("@/lib/api")>(), request: vi.fn() }));
const api = vi.mocked(request);
const session = { sha256: "b".repeat(64), binding: "session-1", destination: "https://alias.example.org" };
const hint = { email: "shop@example.org", id: "al_1", replyTo: "client@store.test" };
const mail: Mail = { ...MAILS[0], email: hint.email, umbra: hint, subject: "Votre facture" };
const alias = { email: hint.email, id: hint.id, active: true, emails_forwarded: 32 };
const capabilities = { compose: true, llm_filter: true, quarantine: true, filter_logs: true };
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const badge = () => button(/Alias · shop/);
const actions = () => api.mock.calls.filter(([url]) => url.endsWith("/actions")).map(([, opts]) => opts!.body);

beforeEach(() => {
  api.mockReset();
  api.mockResolvedValueOnce(session);
});

it("partage la session locale, ne contacte pas le fournisseur à l’ouverture et exige une confirmation de suspension", async () => {
  api.mockResolvedValueOnce({ alias, capabilities }).mockResolvedValueOnce({ id: alias.id, active: false });
  render(<><UmbraReader mail={mail} /><UmbraReader mail={{ ...mail, id: "other" }} /></>);
  const badges = await screen.findAllByRole("button", { name: /Alias · shop/ });
  expect(badges).toHaveLength(2);
  expect(api).toHaveBeenCalledTimes(1);
  expect(api.mock.calls[0][0]).toBe("/extensions/store/umbra/session");
  fireEvent.click(badges[0]);
  await screen.findByText("32");
  await button("Afficher le filtre IA");
  fireEvent.click(await button("Suspendre l’alias"));
  fireEvent.click(await button("Annuler"));
  const target = { binding: session.binding, id: hint.id };
  expect(actions()).toEqual([{ sha256: session.sha256, request: { action: "inspect_alias", ...target } }]);
  fireEvent.click(await button("Suspendre l’alias"));
  fireEvent.click(await button("Confirmer la suspension"));
  await button("Réactiver l’alias");
  expect(screen.queryByText("Répondre avec l’alias")).toBeNull();
  expect(actions()[1]).toEqual({ sha256: session.sha256, request: { action: "set_active", ...target, active: false } });
});

it("verrouille la suspension pendant l’enregistrement de la description", async () => {
  let finish!: () => void;
  api.mockResolvedValueOnce({ alias, capabilities }).mockReturnValueOnce(new Promise((resolve) => {
    finish = () => resolve({ ...alias, description: "Achats" });
  }));
  render(<UmbraReader mail={mail} />);
  fireEvent.click(await badge());
  fireEvent.change(await screen.findByLabelText("Description"), { target: { value: "Achats" } });
  fireEvent.click(await button("Enregistrer la description"));
  expect((await button("Suspendre l’alias")).matches(":disabled")).toBe(true);
  await act(async () => finish());
  await screen.findByText("Description enregistrée.");
  expect((await button("Suspendre l’alias")).matches(":disabled")).toBe(false);
});

it("conserve le texte si Umbra détecte une suspension avant l’envoi", async () => {
  api.mockResolvedValueOnce({ alias, capabilities }).mockRejectedValueOnce(new ApiError("Alias suspendu", "alias_inactive", 409));
  render(<UmbraReader mail={mail} />);
  fireEvent.click(await badge());
  fireEvent.click(await button("Répondre avec l’alias"));
  fireEvent.change(await screen.findByLabelText("Message en texte brut"), { target: { value: "Réponse privée" } });
  fireEvent.click(await button("Vérifier avant l’envoi"));
  fireEvent.click(await button("Confirmer l’envoi via Umbra"));
  await screen.findByText(/Message non envoyé/);
  expect(screen.getByDisplayValue("Réponse privée")).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(3);
});

it("ne permet aucune action sur un identifiant usurpé ou une adresse différente", async () => {
  api.mockResolvedValueOnce({ alias: { ...alias, email: "other@example.org" }, capabilities });
  render(<UmbraReader mail={mail} />);
  fireEvent.click(await badge());
  await screen.findByRole("alert");
  expect(screen.queryByText("Répondre avec l’alias")).toBeNull();
  expect(screen.queryByText("Suspendre l’alias")).toBeNull();
  expect(actions()).toHaveLength(1);
});

it("prépare la réponse à part, sans citation, et retire l’accès lors d’une déconnexion", async () => {
  api.mockResolvedValueOnce({ alias, capabilities }).mockResolvedValueOnce(null);
  render(<UmbraReader mail={mail} />);
  fireEvent.click(await badge());
  fireEvent.click(await button("Répondre avec l’alias"));
  await screen.findByRole("dialog");
  expect(screen.getByDisplayValue(hint.replyTo)).toBeTruthy();
  expect(screen.getByDisplayValue("Re: Votre facture")).toBeTruthy();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message en texte brut").value).toBe("");
  act(() => invalidateUmbra());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("button")).toBeNull();
  expect(actions()).toHaveLength(1);
});

it("refuse une réponse sans adresse reverse et ne réutilise pas les détails entre deux messages", async () => {
  api.mockResolvedValueOnce({ alias, capabilities });
  const view = render(<UmbraReader mail={{ ...mail, umbra: { ...hint, replyTo: undefined } }} />);
  fireEvent.click(await badge());
  await screen.findByText(/Adresse de réponse non vérifiable/);
  expect(screen.queryByText("Répondre avec l’alias")).toBeNull();
  view.rerender(<UmbraReader mail={{ ...mail, id: "different" }} />);
  expect((await badge()).getAttribute("aria-expanded")).toBe("false");
  expect(actions()).toHaveLength(1);
});
