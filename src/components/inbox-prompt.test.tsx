import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "@/App";
import { loadPersistedCompose } from "@/lib/compose-bus";
import { llmChatWithTools } from "@/lib/llm";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");
vi.mock("@/lib/llm", async (original) => ({
  ...await original<typeof import("@/lib/llm")>(),
  llmReady: () => true,
  llmChatWithTools: vi.fn(),
}));

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(llmChatWithTools).mockReset();
  vi.stubGlobal("matchMedia", (media: string) => ({
    media, matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  Element.prototype.scrollTo ??= () => {};
});

async function open(view: string, select = false) {
  window.history.replaceState(null, "", `?${view}`);
  render(<App />);
  const button = await screen.findByRole("button", { name: "Assistant IA" }, { timeout: 5000 });
  if (select) fireEvent.click(document.querySelector("[data-mail-row]")!, { ctrlKey: true });
  button.focus();
  fireEvent.click(button);
  return within(screen.getByRole("dialog", { name: "Assistant IA" }));
}

describe("Assistant IA de la boîte de réception", () => {
  it.each(["desktop", "mobile"])("%s : ne prépare un nouveau message que sur confirmation, sans exposer de mails", async (view) => {
    vi.mocked(llmChatWithTools).mockResolvedValue({
      content: "", toolCalls: [{ id: "1", name: "prepare_new_draft", arguments: {
        to: "lea@example.org", subject: "Devis", body: "Bonjour Léa,\nDevis reçu & validé.",
      } }],
    });
    const ui = await open(view);
    expect(llmChatWithTools).not.toHaveBeenCalled();
    fireEvent.change(ui.getByLabelText("Consigne IA"), { target: { value: "Écris à lea@example.org au sujet des mails d’hier" } });
    fireEvent.click(ui.getByRole("button", { name: "Préparer la proposition" }));
    const confirm = await ui.findByText("Ouvrir le brouillon");
    expect(JSON.parse(vi.mocked(llmChatWithTools).mock.calls[0][2]).extraits).toEqual([]);
    expect(loadPersistedCompose()).toBeNull();
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(ui.getByLabelText("Expéditeur du brouillon"), { target: { value: "pro" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(loadPersistedCompose()?.draft).toMatchObject({
      account: "pro", to: "lea@example.org", subject: "Devis", cc: "", cci: "",
      body: "<p>Bonjour Léa,<br>Devis reçu &amp; validé.</p>",
    }));
    expect(await screen.findByDisplayValue("Devis")).toBeTruthy();
  });

  it("isole les expéditeurs de deux brouillons et ouvre uniquement celui confirmé", async () => {
    vi.mocked(llmChatWithTools).mockResolvedValue({
      content: "", toolCalls: ["Premier", "Second"].map((subject) => ({
        id: subject, name: "prepare_new_draft", arguments: { subject, body: "Bonjour", sender: "gmail" },
      })),
    });
    const ui = await open("desktop");
    fireEvent.change(ui.getByLabelText("Consigne IA"), { target: { value: "Prépare deux mails" } });
    fireEvent.click(ui.getByText("Préparer la proposition"));
    const [first, second] = await ui.findAllByLabelText<HTMLSelectElement>("Expéditeur du brouillon");
    const [confirmFirst, confirmSecond] = ui.getAllByRole<HTMLButtonElement>("button", { name: "Ouvrir le brouillon" });
    fireEvent.change(first, { target: { value: "perso" } });
    expect(second.value).toBe("");
    expect(confirmSecond.disabled).toBe(true);
    fireEvent.change(second, { target: { value: "pro" } });
    expect(first.value).toBe("perso");
    expect(loadPersistedCompose()).toBeNull();
    fireEvent.click(confirmFirst);
    await waitFor(() => expect(loadPersistedCompose()?.draft).toMatchObject({ account: "perso", subject: "Premier" }));
    fireEvent.click(await screen.findByLabelText("Réduire le brouillon"));
    fireEvent.click(screen.getByRole("button", { name: "Assistant IA" }));
    expect(screen.getByLabelText<HTMLSelectElement>("Expéditeur du brouillon").value).toBe("pro");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Ouvrir le brouillon" }).disabled).toBe(true);
  });

  it.each(["desktop", "mobile"])("%s : focalise la consigne et n’inclut aucun mail, même si elle mentionne hier", async (view) => {
    const ui = await open(view);
    expect(ui.getByRole("heading", { name: "Assistant IA" })).toBeTruthy();
    expect(ui.getByRole("combobox", { name: "Comptes" })).toBeTruthy();
    expect(ui.getByRole("button", { name: "Fermer l’assistant IA" })).toBeTruthy();
    const input = ui.getByLabelText("Consigne IA");
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(ui.getByText(/Aucun envoi ni aucune action automatique/).id);
    const context = ui.getByRole<HTMLSelectElement>("combobox", { name: "Mails à inclure" });
    fireEvent.change(input, { target: { value: "Résume les mails d’hier" } });
    expect(context.value).toBe("none");
    const disclosure = ui.getByText(/Aucun mail ne sera joint/);
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(disclosure.id);
    fireEvent.change(context, { target: { value: "loaded" } });
    expect(ui.getByText(/ta consigne et \d+ extraits?.*de la liste filtrée/)).toBeTruthy();
    fireEvent.click(ui.getByText("Résumer les mails d’hier"));
    expect(context.value).toBe("yesterday");
    expect(ui.getByText(/modèle IA.*d’hier/)).toBeTruthy();
    fireEvent.click(ui.getByText("Rédiger un mail"));
    expect(context.value).toBe("none");
    expect(llmChatWithTools).not.toHaveBeenCalled();
    fireEvent.click(ui.getByText("Annuler"));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Assistant IA" }));
  });

  it("limite le contexte PC à la sélection explicite et ferme sans la modifier", async () => {
    const ui = await open("desktop", true);
    const context = ui.getByLabelText<HTMLSelectElement>("Mails à inclure");
    expect(context.value).toBe("none");
    expect(ui.queryByText(/Vérifier les extraits/)).toBeNull();
    fireEvent.change(context, { target: { value: "loaded" } });
    expect(ui.getByText(/modèle IA.*de la sélection/)).toBeTruthy();
    expect(ui.getByText(/Sélection uniquement/)).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Assistant IA" })).toBeNull();
    expect(document.querySelectorAll('[data-mail-row][aria-pressed="true"]')).toHaveLength(1);
    expect(llmChatWithTools).not.toHaveBeenCalled();
  });

  it("mobile : affiche les limites de pagination et annule une requête en cours", async () => {
    vi.mocked(llmChatWithTools).mockImplementation(() => new Promise(() => {}));
    const ui = await open("mobile");
    fireEvent.change(ui.getByLabelText("Consigne IA"), { target: { value: "Résume mes mails" } });
    fireEvent.change(ui.getByLabelText("Mails à inclure"), { target: { value: "loaded" } });
    expect(ui.getByText(/20 mails les plus récents.*pages chargées uniquement/)).toBeTruthy();
    expect(ui.getByText(/recevra ta consigne/).textContent).toMatch(/et \d+ extraits? de la liste filtrée \(date, expéditeur, objet, aperçu de 400/);
    fireEvent.click(ui.getByText("Préparer la proposition"));
    const signal = vi.mocked(llmChatWithTools).mock.calls[0][4]?.signal;
    fireEvent.click(ui.getByText("Annuler"));
    expect(signal?.aborted).toBe(true);
    expect(loadPersistedCompose()).toBeNull();
  });
});
