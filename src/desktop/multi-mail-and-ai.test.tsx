import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { llmChatWithTools, llmReady } = vi.hoisted(() => ({
  llmChatWithTools: vi.fn(),
  llmReady: vi.fn(() => true),
}));

vi.mock("@/lib/llm", async () => {
  const actual = await vi.importActual<typeof import("@/lib/llm")>("@/lib/llm");
  return {
    ...actual,
    llmChatWithTools,
    llmReady,
  };
});

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

const { default: App } = await import("@/App");
const { saveDetachedMail, mailWindowUrl } = await import("@/lib/mail-window-bus");
const { MAILS } = await import("@/lib/mail");

if (!window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) => ({
      media,
      matches: false,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

const rows = () => Array.from(document.querySelectorAll<HTMLElement>("[data-mail-row]"));

async function openDesktop() {
  window.history.replaceState(null, "", "?desktop");
  render(<App />);
  await waitFor(() => expect(document.querySelector("[data-desktop]")).toBeTruthy(), { timeout: 5000 });
  await waitFor(() => expect(rows().length).toBeGreaterThan(2));
}

beforeEach(() => {
  window.localStorage.clear();
  llmChatWithTools.mockReset();
  llmReady.mockReturnValue(true);
});

describe("multi-mails PC (onglets + fenêtres détachables)", () => {
  it("n'affiche la barre d'onglets qu'à partir de 2 mails ouverts et gère bascule, fermeture et Ctrl+W", async () => {
    await openDesktop();

    // 1er mail ouvert : aucune barre d'onglets
    fireEvent.click(rows()[0]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Répondre" })).toBeTruthy());
    expect(screen.queryByTestId("mail-tabs-bar")).toBeNull();

    // Double-clic sur le 2e mail → ouvre un 2e onglet
    fireEvent.doubleClick(rows()[1]);
    await waitFor(() => expect(screen.getByTestId("mail-tabs-bar")).toBeTruthy());
    const tabsBar = screen.getByTestId("mail-tabs-bar");
    expect(within(tabsBar).getAllByRole("tab")).toHaveLength(2);

    // Menu contextuel sur le 3e mail → "Ouvrir dans un nouvel onglet"
    fireEvent.contextMenu(rows()[2], { clientX: 120, clientY: 160 });
    const newTabItem = await screen.findByRole("menuitem", { name: "Ouvrir dans un nouvel onglet" });
    fireEvent.click(newTabItem);
    await waitFor(() => expect(within(screen.getByTestId("mail-tabs-bar")).getAllByRole("tab")).toHaveLength(3));

    // Ctrl+W ferme l'onglet actif → 2 onglets restants
    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    await waitFor(() => expect(within(screen.getByTestId("mail-tabs-bar")).getAllByRole("tab")).toHaveLength(2));

    // Fermer un onglet via le bouton × → retour à 1 mail, barre masquée
    const closeButtons = within(screen.getByTestId("mail-tabs-bar")).getAllByRole("button", {
      name: /^Fermer l'onglet/,
    });
    fireEvent.click(closeButtons[0]);
    await waitFor(() => expect(screen.queryByTestId("mail-tabs-bar")).toBeNull());
  });

  it("détache un mail dans une fenêtre dédiée et le rend dans DesktopMailPage", async () => {
    const sample = MAILS[0];
    const winId = "mail-test-123";
    saveDetachedMail(winId, { mail: sample, accountLabel: "Perso" });
    window.history.replaceState(null, "", mailWindowUrl(winId));

    render(<App />);
    await waitFor(() => expect(screen.getByTestId("detached-mail-page")).toBeTruthy());
    expect(screen.getByText(sample.subject)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rattacher à la fenêtre principale" })).toBeTruthy();
  });
});

describe("actions IA sur sélection de texte et prompt multi-actions", () => {
  it("ouvre le menu contextuel sur sélection et pré-remplit directement l'agenda pour une action unique", async () => {
    llmChatWithTools.mockResolvedValue({
      content: "",
      toolCalls: [
        {
          id: "c1",
          name: "prepare_calendar_event",
          arguments: {
            title: "Déjeuner projet",
            date: "2026-12-18",
            start: "12:30",
            end: "13:30",
            location: "Bistrot Lilas",
          },
        },
      ],
    });

    await openDesktop();
    fireEvent.click(rows()[0]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Répondre" })).toBeTruthy());

    // Simule une sélection de texte dans le corps texte brut du premier mail de démo
    const selectionSpy = vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "vendredi 18 décembre à 12h30 au Bistrot Lilas",
    } as Selection);

    const paragraph = document.querySelector("p.whitespace-pre-line") as HTMLElement;
    expect(paragraph).toBeTruthy();
    fireEvent.contextMenu(paragraph, { clientX: 300, clientY: 260 });

    const calItem = await screen.findByRole("menuitem", { name: "Ajouter à l'agenda (IA)" });
    expect(screen.getByRole("menuitem", { name: "Copier" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Ajouter à la planification (IA)" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Demander à l'IA…" })).toBeTruthy();

    fireEvent.click(calItem);

    // 1 seule action → ouvre directement le dialogue Agenda pré-rempli à valider
    await waitFor(() => expect(screen.getByDisplayValue("Déjeuner projet")).toBeTruthy());
    expect(screen.getByDisplayValue("Bistrot Lilas")).toBeTruthy();
    selectionSpy.mockRestore();
  });

  it("affiche la carte récapitulative multi-actions sans rien envoyer ni créer automatiquement", async () => {
    llmChatWithTools.mockResolvedValue({
      content: "J'ai préparé tes 3 éléments.",
      toolCalls: [
        {
          id: "r1",
          name: "prepare_reply_draft",
          arguments: { body: "C'est noté, je te confirme jeudi.", reply_all: false },
        },
        {
          id: "t1",
          name: "prepare_task",
          arguments: { title: "Préparer la proposition", due_date: "2026-12-16" },
        },
        {
          id: "e1",
          name: "prepare_calendar_event",
          arguments: { title: "Réunion jeudi", date: "2026-12-17", start: "14:00", end: "15:00" },
        },
      ],
    });

    await openDesktop();
    fireEvent.click(rows()[0]);
    const promptBtn = await screen.findByRole("button", { name: "Prompt IA pour ce message" });
    expect(screen.getByRole("button", { name: "Assistant IA" })).toBeTruthy();
    fireEvent.click(promptBtn);

    const bar = await screen.findByTestId("selection-prompt-bar");
    const textarea = within(bar).getByRole("textbox");
    fireEvent.change(textarea, {
      target: { value: "Réponds OK, ajoute une tâche proposition et mets la réunion jeudi 14h" },
    });
    fireEvent.click(within(bar).getByRole("button", { name: "Préparer" }));

    const plan = await screen.findByTestId("ai-action-plan");
    expect(within(plan).getByTestId("ai-action-reply")).toBeTruthy();
    expect(within(plan).getByTestId("ai-action-task")).toBeTruthy();
    expect(within(plan).getByTestId("ai-action-calendar")).toBeTruthy();

    // Aucun formulaire ni brouillon ouvert automatiquement
    expect(screen.queryByDisplayValue("Réunion jeudi")).toBeNull();
    expect(screen.queryByDisplayValue("Préparer la proposition")).toBeNull();

    // Validation humaine : clic sur "Valider dans la planif" → ouvre le dialogue Tâche pré-rempli
    fireEvent.click(within(plan).getByRole("button", { name: "Valider dans la planif" }));
    await waitFor(() => expect(screen.getByDisplayValue("Préparer la proposition")).toBeTruthy());
  });
});
