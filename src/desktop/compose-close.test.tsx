import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PrefsProvider } from "@/lib/prefs";
import { PlanningProvider } from "@/lib/planning-store";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { MAILS } from "@/lib/mail";
import { baseDraft, type ComposeDraft } from "@/lib/draft";
import { loadPersistedCompose } from "@/lib/compose-bus";
import type { Mail } from "@/lib/mail";
import { createMemoryStorage } from "@/lib/sync/storage";
import { DesktopCompose } from "@/desktop/compose";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

const CAMILLE = MAILS.find((mail) => mail.id === "1")! as Mail;
const CLOSE_DIALOG = "Enregistrer ou supprimer le brouillon";

function Probe() {
  const { composeOpen, composeDraft } = useMailStore();
  return (
    <span data-testid="probe">{`${composeOpen ? "open" : "closed"}:${composeDraft ? "draft" : "none"}`}</span>
  );
}

let replyToStore: (mail: Mail) => void = () => {};

let newDraft: (values?: Partial<ComposeDraft>) => void;

function ReplyTrigger() {
  const { replyTo, openComposer, setComposeDraft } = useMailStore();
  newDraft = (values) => {
    openComposer();
    if (values) setComposeDraft({ ...baseDraft("perso", false, false), ...values });
  };
  replyToStore = (mail) => replyTo(mail);
  return null;
}

function mount() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PrefsProvider>
      <PlanningProvider storage={createMemoryStorage()}>
        <MailStoreProvider>{children}</MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>
  );
  render(
    <>
      <DesktopCompose />
      <Probe />
      <ReplyTrigger />
    </>,
    { wrapper },
  );
}

const probe = () => screen.getByTestId("probe").textContent;
const openReply = () => act(() => replyToStore(CAMILLE));
const dialog = () => screen.queryByRole("alertdialog", { name: CLOSE_DIALOG });
const dialogButton = (label: string) =>
  Array.from(screen.getByRole("alertdialog", { name: CLOSE_DIALOG }).querySelectorAll("button")).find(
    (button) => button.textContent === label,
  )!;

async function openReplyAndClickClose() {
  openReply();
  expect(await screen.findByTestId("desktop-compose")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Fermer"));
  return screen.findByRole("alertdialog", { name: CLOSE_DIALOG });
}

beforeEach(() => {
  window.localStorage.clear();
  mount();
});

describe("composition PC · réduction et rédaction", () => {
  it.each(["Échap", "Réduire"])("%s ne laisse pas de brouillon vierge en mémoire ou en pastille", async (action) => {
    act(() => newDraft());
    await screen.findByTestId("desktop-compose");
    if (action === "Échap") fireEvent.keyDown(window, { key: "Escape" });
    else fireEvent.click(screen.getByLabelText("Réduire le brouillon"));
    await waitFor(() => expect(probe()).toBe("closed:none"));
    expect(screen.queryByTestId("desktop-compose-pill")).toBeNull();
    expect(loadPersistedCompose()).toBeNull();
  });

  it.each([
    { replyTargetId: "parent", body: "<p></p>" },
    { body: "<p>Contenu</p>" },
    { body: '<img src="data:image/png;base64,AAAA">' },
    { attachments: [{ filename: "note.txt", size: 1, mime: "text/plain", data_base64: "YQ==" }] },
  ])("Échap conserve le contenu ou contexte %j et réserve une place à la pastille", async (values) => {
    act(() => newDraft(values));
    await screen.findByTestId("desktop-compose");
    fireEvent.keyDown(window, { key: "Escape" });
    const pill = await screen.findByTestId("desktop-compose-pill");
    expect(pill.classList.contains("absolute")).toBe(false);
    expect(probe()).toBe("closed:draft");
    fireEvent.click(screen.getByLabelText("Reprendre le brouillon"));
    expect(probe()).toBe("open:draft");
    expect(loadPersistedCompose()?.draft).toMatchObject(values);
  });

  it("actualise le motif près d’Envoyer et permet de créer une signature sans perdre le message", async () => {
    act(() => newDraft({ subject: "Mon objet", body: "<p>Bonjour</p>" }));
    const recipient = await screen.findByLabelText("À");
    expect(screen.getByText("Destinataire manquant")).toBeTruthy();
    fireEvent.change(recipient, { target: { value: "alice" } });
    expect(screen.getByText("Adresse invalide")).toBeTruthy();
    expect(screen.queryByText("Destinataire manquant")).toBeNull();
    fireEvent.change(recipient, { target: { value: "alice@example.org" } });
    expect(screen.queryByText("Adresse invalide")).toBeNull();
    fireEvent.click(screen.getByText("Ajouter une signature"));
    fireEvent.click(screen.getByText("Créer ma signature"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Signature du compte" })).toBeNull();
    expect(screen.getByTestId("signature-preview")).toBeTruthy();
    expect(probe()).toBe("open:draft");
    expect(loadPersistedCompose()?.draft).toMatchObject({ subject: "Mon objet", body: "<p>Bonjour</p>", to: "alice@example.org" });
  });

  it("garde les commandes essentielles et referme chaque menu avant de réduire", async () => {
    vi.stubGlobal("innerWidth", 380);
    fireEvent(window, new Event("resize"));
    act(() => newDraft({ body: "<p>Bonjour Alice</p>" }));
    expect(await screen.findByLabelText("Joindre un fichier")).toBeTruthy();
    expect(screen.queryByLabelText("Ajouter une image")).toBeNull();
    fireEvent.click(screen.getByLabelText("Plus d’actions de rédaction"));
    expect(screen.getByLabelText("Ajouter une image")).toBeTruthy();
    expect(screen.getByLabelText("Détacher dans une nouvelle fenêtre")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText("Ajouter une image")).toBeNull();
    const more = await screen.findByLabelText("Plus de mise en forme");
    expect(screen.getByLabelText("Lien (Markdown : [texte](url))")).toBeTruthy();
    expect(screen.getByLabelText("Annuler")).toBeTruthy();
    expect(screen.getByLabelText("Rétablir")).toBeTruthy();
    expect(fireEvent.mouseDown(more)).toBe(false);
    fireEvent.click(more);
    expect(screen.getByLabelText("Barré")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText("Barré")).toBeNull();
    expect(probe()).toBe("open:draft");

    const text = screen.getByText("Bonjour Alice").firstChild!;
    const selection = document.getSelection()!;
    act(() => {
      (text.parentElement!.closest("[contenteditable]") as HTMLElement).focus();
      selection.setBaseAndExtent(text, 8, text, 13);
      fireEvent(document, new Event("selectionchange"));
    });
    fireEvent.mouseDown(more);
    fireEvent.click(more);
    expect(selection.toString()).toBe("Alice");
    fireEvent.click(screen.getByLabelText("Barré"));
    await waitFor(() => expect(loadPersistedCompose()?.draft.body).toBe("<p>Bonjour <s>Alice</s></p>"));
  });
});

describe("composition PC · la croix de l'en-tête ferme ou demande un choix visible", () => {
  it("agrandit la rédaction sans remplacer la géométrie enregistrée", async () => {
    openReply();
    const panel = await screen.findByTestId("desktop-compose");
    const saved = window.localStorage.getItem("lavande.compose.geom.v1");
    const normal = panel.style.width;
    expect(normal).toBe("900px");
    fireEvent.click(screen.getByLabelText("Agrandir la fenêtre"));
    expect(panel.style.width).toBe(`${Math.min(1120, Math.round(window.innerWidth * 0.94))}px`);
    expect(window.localStorage.getItem("lavande.compose.geom.v1")).toBe(saved);
    fireEvent.click(screen.getByLabelText("Restaurer la taille de la fenêtre"));
    expect(panel.style.width).toBe(normal);
  });

  it("affiche la confirmation en surimpression centrée de la fenêtre de composition", async () => {
    const confirm = await openReplyAndClickClose();

    const fenetre = screen.getByTestId("desktop-compose");
    expect(fenetre.contains(confirm)).toBe(true);
    expect(fenetre.querySelector("[data-testid='compose-close-backdrop']")).toBeTruthy();
    expect(confirm.getAttribute("aria-modal")).toBe("true");
    expect(confirm.textContent).toContain("Enregistrer ce message avant de fermer ?");
    expect(probe()).toBe("open:draft");
  });

  it("« Supprimer » ferme la fenêtre et jette le brouillon", async () => {
    await openReplyAndClickClose();

    fireEvent.click(dialogButton("Supprimer"));

    await waitFor(() => expect(probe()).toBe("closed:none"));
    await waitFor(() => expect(screen.queryByTestId("desktop-compose")).toBeNull());
  });

  it("« Brouillons » enregistre puis ferme", async () => {
    await openReplyAndClickClose();

    fireEvent.click(dialogButton("Brouillons"));

    await waitFor(() => expect(probe()).toBe("closed:none"));
  });

  it("« Annuler », le voile et Échap referment la confirmation sans fermer la fenêtre", async () => {
    await openReplyAndClickClose();
    fireEvent.click(dialogButton("Annuler"));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(probe()).toBe("open:draft");

    fireEvent.click(screen.getByLabelText("Fermer"));
    fireEvent.click(await screen.findByTestId("compose-close-backdrop"));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(probe()).toBe("open:draft");

    fireEvent.click(screen.getByLabelText("Fermer"));
    await screen.findByRole("alertdialog", { name: CLOSE_DIALOG });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(dialog()).toBeNull());
    expect(probe()).toBe("open:draft");
  });

  it("ne démarre pas de déplacement de fenêtre quand on presse la croix", async () => {
    openReply();
    const fenetre = await screen.findByTestId("desktop-compose");
    const left = fenetre.style.left;

    const croix = screen.getByLabelText("Fermer");
    fireEvent.pointerDown(croix.querySelector("svg")!, { button: 0, clientX: 40, clientY: 40 });
    fireEvent.pointerMove(window, { clientX: 260, clientY: 220 });
    fireEvent.pointerUp(window, { clientX: 260, clientY: 220 });
    fireEvent.click(croix);

    expect(await screen.findByRole("alertdialog", { name: CLOSE_DIALOG })).toBeTruthy();
    expect(screen.getByTestId("desktop-compose").style.left).toBe(left);
  });

  it("interrompt le déplacement quand le pointeur est annulé", async () => {
    openReply();
    const fenetre = await screen.findByTestId("desktop-compose");
    const left = fenetre.style.left;

    fireEvent.pointerDown(fenetre.querySelector("h2")!, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 160, clientY: 140 });
    const moved = fenetre.style.left;
    expect(moved).not.toBe(left);

    fireEvent.pointerCancel(window, { clientX: 160, clientY: 140 });
    fireEvent.pointerMove(window, { clientX: 320, clientY: 300 });

    expect(fenetre.style.left).toBe(moved);
  });

  it("ne rouvre pas une confirmation périmée après réduction puis reprise", async () => {
    await openReplyAndClickClose();

    fireEvent.click(screen.getByLabelText("Réduire le brouillon"));
    await waitFor(() => expect(probe()).toBe("closed:draft"));
    fireEvent.click(await screen.findByLabelText("Reprendre le brouillon"));

    await waitFor(() => expect(probe()).toBe("open:draft"));
    expect(dialog()).toBeNull();
  });

  it("garde la fermeture immédiate de la pilule réduite", async () => {
    openReply();
    await screen.findByTestId("desktop-compose");
    fireEvent.click(screen.getByLabelText("Réduire le brouillon"));
    await waitFor(() => expect(probe()).toBe("closed:draft"));

    fireEvent.click(await screen.findByLabelText("Fermer le brouillon"));

    await waitFor(() => expect(probe()).toBe("closed:none"));
  });
});
