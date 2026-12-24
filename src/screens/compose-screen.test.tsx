import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import type { ComposeDraft, DraftAttachment, ForwardAttachment } from "@/lib/draft";
import { baseDraft } from "@/lib/draft";
import { mailApi } from "@/lib/api";
import { clearForwardAttachmentCache } from "@/lib/forward-attachments";
import { DEFAULT_DECISION, type DecisionConfig } from "@/lib/decision";
import { buildQuotedHtml, textToHtml } from "@/lib/rich-text";
import { sendInputOf } from "@/lib/mail-backend";

const storeMock = vi.hoisted(() => ({
  mode: "demo" as "api" | "demo",
  mails: [] as unknown[],
  save: async (_draft: ComposeDraft) => true,
  composeForwardLoadingIds: [] as string[],
  composeForwardScanning: false,
  cancelForwardAttachment: vi.fn(),
}));

vi.mock("@/lib/store", () => ({
  useMailStore: () => ({
    mailAccounts: [{ id: "perso", label: "Perso", email: "roman@lavande.mail" }],
    mails: storeMock.mails,
    mode: storeMock.mode,
    folderRecords: [],
    saveToDrafts: (draft: ComposeDraft) => storeMock.save(draft),
    composeForwardLoadingIds: storeMock.composeForwardLoadingIds,
    composeForwardScanning: storeMock.composeForwardScanning,
    cancelForwardAttachment: storeMock.cancelForwardAttachment,
  }),
}));

const draftLibMock = vi.hoisted(() => ({
  readAttachment: null as null | ((file: File) => Promise<DraftAttachment>),
}));

vi.mock("@/lib/draft", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/draft")>();
  return {
    ...actual,
    readAttachment: (file: File) =>
      draftLibMock.readAttachment
        ? draftLibMock.readAttachment(file)
        : actual.readAttachment(file),
  };
});

const signatureMock = vi.hoisted(() => ({ html: null as string | null }));
const prefsMock = vi.hoisted(() => ({
  threadView: "tidy" as "tidy" | "inline",
  decision: undefined as DecisionConfig | undefined,
}));
vi.mock("@/lib/prefs", () => ({
  usePrefs: () => ({
    signatures: [],
    llm: { endpoint: "", apiKey: "", model: "" },
    threadView: prefsMock.threadView,
    ...(prefsMock.decision ? { decision: prefsMock.decision } : {}),
  }),
  activeSignature: () => signatureMock.html,
}));

const { ComposeScreen } = await import("@/screens/compose-screen");

function Harness({
  onChange,
  onSend,
  quoted,
  body,
  threadId,
  to,
  cc,
  cci,
  subject,
  attachments,
  forwardAttachments,
  onClose,
}: {
  onChange?: (draft: ComposeDraft) => void;
  onSend?: (draft: ComposeDraft) => void;
  quoted?: string;
  body?: string;
  threadId?: string;
  to?: string;
  cc?: string;
  cci?: string;
  subject?: string;
  attachments?: DraftAttachment[];
  forwardAttachments?: ForwardAttachment[];
  onClose?: () => void;
}) {
  const [draft, setDraft] = useState<ComposeDraft>({
    ...baseDraft("perso", false, false, threadId),
    quoted,
    body: body ?? "",
    to: to ?? "",
    cc: cc ?? "",
    cci: cci ?? "",
    subject: subject ?? "",
    ...(attachments ? { attachments } : {}),
    ...(forwardAttachments ? { forwardAttachments } : {}),
  });
  return (
    <ComposeScreen
      draft={draft}
      onDraftChange={(next) => {
        setDraft(next);
        onChange?.(next);
      }}
      onSend={onSend}
      onClose={() => onClose?.()}
    />
  );
}

function pick(input: HTMLElement, file: File) {
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
}

beforeEach(() => {
  draftLibMock.readAttachment = null;
  clearForwardAttachmentCache();
  signatureMock.html = null;
  prefsMock.threadView = "tidy";
  prefsMock.decision = undefined;
  storeMock.mode = "demo";
  storeMock.save = async () => true;
  storeMock.composeForwardLoadingIds = [];
  storeMock.composeForwardScanning = false;
  storeMock.cancelForwardAttachment.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("rédaction sans variant explicite dans la disposition étroite", () => {
  it.each(["desktop", "mobile"])("%s à 380 px : applique les menus et la validation uniquement sur PC", async (view) => {
    const previous = window.location.href;
    vi.stubGlobal("innerWidth", 380);
    window.history.replaceState(null, "", `?${view}`);
    try {
      render(<Harness />);
      await screen.findByRole("toolbar", { name: "Mise en forme du message" });
      expect(screen.getByText("Nouveau message")).toBeTruthy();
      const desktop = view === "desktop";
      expect(Boolean(screen.queryByLabelText("Plus d’actions de rédaction"))).toBe(desktop);
      expect(Boolean(screen.queryByLabelText("Plus de mise en forme"))).toBe(desktop);
      expect(Boolean(screen.queryByText("Destinataire manquant"))).toBe(desktop);
      expect(Boolean(screen.queryByLabelText("Ajouter une image"))).toBe(!desktop);
      expect(Boolean(screen.queryByLabelText("Barré"))).toBe(!desktop);
    } finally {
      window.history.replaceState(null, "", previous);
    }
  });
});

describe("pièces jointes de la composition", () => {
  it("ajoute le fichier choisi au brouillon et affiche une puce", async () => {
    const drafts: ComposeDraft[] = [];
    render(<Harness onChange={(draft) => drafts.push(draft)} />);

    pick(screen.getByTestId("compose-attach-input"), new File(["hello"], "facture.pdf", { type: "application/pdf" }));

    await waitFor(() => expect(screen.getByText("facture.pdf")).toBeTruthy());
    expect(screen.getByText("5 o")).toBeTruthy();
    expect(drafts.at(-1)?.attachments).toEqual([
      { filename: "facture.pdf", mime: "application/pdf", data_base64: "aGVsbG8=", size: 5 },
    ]);
  });

  it("devine le type MIME quand le système ne le renseigne pas", async () => {
    const drafts: ComposeDraft[] = [];
    render(<Harness onChange={(draft) => drafts.push(draft)} />);

    pick(screen.getByTestId("compose-attach-input"), new File(["aGVsbG8="], "notes.md"));

    await waitFor(() => expect(screen.getByText("notes.md")).toBeTruthy());
    expect(drafts.at(-1)?.attachments?.[0].mime).toBe("text/markdown");
  });

  it("retire la pièce jointe depuis la puce", async () => {
    const drafts: ComposeDraft[] = [];
    render(<Harness onChange={(draft) => drafts.push(draft)} />);

    pick(screen.getByTestId("compose-attach-input"), new File(["hello"], "facture.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(screen.getByText("facture.pdf")).toBeTruthy());

    fireEvent.click(screen.getByLabelText("Retirer facture.pdf"));

    await waitFor(() => expect(screen.queryByText("facture.pdf")).toBeNull());
    expect(drafts.at(-1)?.attachments).toEqual([]);
  });

  it("conserve la saisie commencée pendant la lecture d'une pièce jointe", async () => {
    const drafts: ComposeDraft[] = [];
    const releases: Array<() => void> = [];
    draftLibMock.readAttachment = (file) =>
      new Promise((resolve) => {
        releases.push(() =>
          resolve({ filename: file.name, mime: "text/plain", data_base64: "eA==", size: 1 }),
        );
      });
    render(<Harness onChange={(draft) => drafts.push(draft)} />);

    pick(screen.getByTestId("compose-attach-input"), new File(["x"], "a.txt", { type: "text/plain" }));
    fireEvent.change(screen.getByLabelText("Objet"), { target: { value: "Bonjour" } });
    await waitFor(() => expect(drafts.at(-1)?.subject).toBe("Bonjour"));

    releases[0]();
    await waitFor(() => expect(drafts.at(-1)?.attachments?.map((file) => file.filename)).toEqual(["a.txt"]));
    expect(drafts.at(-1)?.subject).toBe("Bonjour");
  });

  it("accumule deux ajouts de pièces jointes concurrents", async () => {
    const drafts: ComposeDraft[] = [];
    const releases: Array<() => void> = [];
    draftLibMock.readAttachment = (file) =>
      new Promise((resolve) => {
        releases.push(() =>
          resolve({ filename: file.name, mime: "text/plain", data_base64: "eA==", size: 1 }),
        );
      });
    render(<Harness onChange={(draft) => drafts.push(draft)} />);

    const input = screen.getByTestId("compose-attach-input");
    pick(input, new File(["a"], "a.txt", { type: "text/plain" }));
    pick(input, new File(["b"], "b.txt", { type: "text/plain" }));
    releases[0]();
    await waitFor(() => expect(drafts.at(-1)?.attachments?.map((file) => file.filename)).toEqual(["a.txt"]));
    releases[1]();
    await waitFor(() =>
      expect(drafts.at(-1)?.attachments?.map((file) => file.filename)).toEqual(["a.txt", "b.txt"]),
    );
  });

  it("refuse un fichier au-delà de la limite et le dit", async () => {
    const drafts: ComposeDraft[] = [];
    render(<Harness onChange={(draft) => drafts.push(draft)} />);

    const heavy = new File(["x"], "enorme.zip", { type: "application/zip" });
    Object.defineProperty(heavy, "size", { value: 30 * 1024 * 1024 });
    pick(screen.getByTestId("compose-attach-input"), heavy);

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("est trop lourd"));
    expect(screen.queryByText("enorme.zip")).toBeNull();
    expect(drafts.at(-1)?.attachments).toBeUndefined();
  });
});

describe("aperçu de la signature", () => {
  it("affiche la signature dans le corps quand elle est activée", () => {
    signatureMock.html = "<p>Cordialement,<br>Roman</p>";
    render(<Harness />);
    const preview = screen.getByTestId("signature-preview");
    expect(preview.textContent).toContain("Cordialement");
    expect(preview.textContent).toContain("Roman");
  });

  it("masque l'aperçu quand la signature est retirée du message", () => {
    signatureMock.html = "<p>Cordialement</p>";
    render(<Harness />);
    fireEvent.click(screen.getByText("Signature activée"));
    expect(screen.queryByTestId("signature-preview")).toBeNull();
  });
});

describe("historique cité replié", () => {
  const QUOTED = buildQuotedHtml("Le 9 novembre, Support a écrit :", textToHtml("Bonjour\nSuite du fil"));

  it("reste replié par défaut puis se déroule et se replie au clic", () => {
    render(<Harness quoted={QUOTED} />);

    const toggle = screen.getByRole("button", { name: "Voir la conversation précédente" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.className).toContain("min-h-11");
    expect(screen.queryByTestId("compose-quoted")).toBeNull();

    fireEvent.click(toggle);

    const opened = screen.getByRole("button", { name: "Masquer la conversation précédente" });
    expect(opened.getAttribute("aria-expanded")).toBe("true");
    const quoted = screen.getByTestId("compose-quoted");
    expect(quoted.textContent).toContain("Support a écrit");
    expect(quoted.textContent).toContain("Suite du fil");

    fireEvent.click(opened);
    expect(screen.queryByTestId("compose-quoted")).toBeNull();
  });

  it("rend l'historique en lecture seule, sans éditeur ni interaction", () => {
    render(<Harness quoted={QUOTED} />);
    fireEvent.click(screen.getByRole("button", { name: "Voir la conversation précédente" }));

    const quoted = screen.getByTestId("compose-quoted");
    expect(quoted.getAttribute("contenteditable")).toBeNull();
    expect(quoted.querySelector("[contenteditable]")).toBeNull();
    expect(quoted.querySelector("input, textarea, button")).toBeNull();
    expect(quoted.innerHTML).not.toContain("contenteditable=");
    expect(quoted.className).toContain("select-text");
    expect(quoted.className).not.toContain("pointer-events-none");
    expect(quoted.className).toContain("text-ink-soft");
    expect(quoted.className).toContain("bg-surface-2");
    expect(quoted.className).toContain("rounded-2xl");
  });

  it("place l'aperçu de la signature avant le bloc citation", () => {
    signatureMock.html = "<p>Cordialement</p>";
    render(<Harness quoted={QUOTED} />);

    const preview = screen.getByTestId("signature-preview");
    const block = screen.getByTestId("compose-quoted-block");
    expect(preview.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("n'affiche aucun bloc citation sans historique", () => {
    render(<Harness />);
    expect(screen.queryByTestId("compose-quoted-block")).toBeNull();
    expect(screen.queryByRole("button", { name: "Voir la conversation précédente" })).toBeNull();
  });
});

describe("réécriture sans perte d'image inline", () => {
  const IMAGE = '<img src="data:image/png;base64,iVBORw==">';

  it("garde l'image du corps après une correction locale", async () => {
    const drafts: ComposeDraft[] = [];
    render(
      <Harness body={`<p>bonjour  ,le monde</p>${IMAGE}<p>merci</p>`} onChange={(draft) => drafts.push(draft)} />,
    );

    fireEvent.click(screen.getByLabelText("Corriger ou reformuler le message"));
    fireEvent.click(await screen.findByRole("radio", { name: /Correction/ }));
    fireEvent.click(screen.getByText("Appliquer"));

    await waitFor(() => expect(drafts.at(-1)?.body).toContain(IMAGE));
    const result = drafts.at(-1)?.body ?? "";
    expect(result).toContain("Bonjour, le monde");
    expect(result).toContain("<p>merci.</p>");
    expect(result).not.toContain("⟦img-");
    expect(result).not.toContain("[image]");
  });
});

describe("confirmations de rédaction · cibles tactiles", () => {
  it("donne 44 px de haut aux boutons de la confirmation d'envoi", async () => {
    render(<Harness />);
    fireEvent.change(screen.getByPlaceholderText("Nom ou adresse e-mail"), {
      target: { value: "camille@lavande.mail" },
    });
    fireEvent.click(screen.getByLabelText("Envoyer le message"));

    const dialog = await screen.findByRole("alertdialog", { name: "Confirmer l'envoi sans objet ou sans message" });
    const buttons = Array.from(dialog.querySelectorAll("button"));
    expect(buttons.length).toBeGreaterThan(1);
    for (const button of buttons) expect(button.className).toContain("min-h-11");
  });

  it("traite un corps HTML vide comme vide à l'envoi", async () => {
    const onSend = vi.fn();
    render(<Harness to="camille@lavande.mail" subject="Bonjour" body="<p></p>" onSend={onSend} />);
    fireEvent.click(screen.getByLabelText("Envoyer le message"));

    const dialog = await screen.findByRole("alertdialog", { name: "Confirmer l'envoi sans objet ou sans message" });
    expect(dialog).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("ne considère pas un corps HTML vide comme un brouillon modifié", () => {
    const onClose = vi.fn();
    render(<Harness body="<p></p>" onClose={onClose} />);
    fireEvent.click(screen.getByLabelText("Fermer"));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("donne 44 px de haut au bouton « Supprimer » du brouillon, en rose conforme", async () => {
    render(<Harness />);
    fireEvent.change(screen.getByPlaceholderText("Objet du message"), { target: { value: "Brouillon" } });
    fireEvent.click(screen.getByLabelText("Fermer"));

    const dialog = await screen.findByRole("alertdialog", { name: "Enregistrer ou supprimer le brouillon" });
    const remove = Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent === "Supprimer");
    expect(remove?.className).toContain("min-h-11");
    expect(remove?.className).toContain("text-rose-700");
    expect(remove?.className).toContain("dark:text-rose-300");
  });

  it("« Brouillons » enregistre le message puis ferme la composition", async () => {
    const saved: ComposeDraft[] = [];
    storeMock.save = async (draft) => {
      saved.push(draft);
      return true;
    };
    const onClose = vi.fn();
    render(<Harness subject="Re: Maquettes" onClose={onClose} />);
    fireEvent.click(screen.getByLabelText("Fermer"));

    const dialog = await screen.findByRole("alertdialog", { name: "Enregistrer ou supprimer le brouillon" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Brouillons" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(saved).toHaveLength(1);
    expect(saved[0].subject).toBe("Re: Maquettes");
  });

  it("garde la composition ouverte et le dit quand l'enregistrement échoue", async () => {
    storeMock.save = async () => false;
    const onClose = vi.fn();
    render(<Harness subject="Re: Maquettes" onClose={onClose} />);
    fireEvent.click(screen.getByLabelText("Fermer"));

    const dialog = await screen.findByRole("alertdialog", { name: "Enregistrer ou supprimer le brouillon" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Brouillons" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("Brouillon non enregistré");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog", { name: "Enregistrer ou supprimer le brouillon" })).toBeTruthy();
  });

  it("libelle les champs de rédaction avec une couleur de placeholder conforme", () => {
    render(<Harness />);
    for (const placeholder of ["Nom ou adresse e-mail", "Objet du message"]) {
      const field = screen.getByPlaceholderText(placeholder);
      expect(field.className).toContain("placeholder:text-ink-soft");
      expect(field.className).not.toContain("placeholder:text-ink-muted/70");
    }
  });
});

describe("envoi · verrou et retours visuels", () => {
  const ready = (): ComposeDraft => ({
    ...baseDraft("perso", false, false),
    to: "camille@lavande.mail",
    subject: "Bonjour",
    body: "<p>Texte</p>",
  });

  function SendHarness({
    onSend,
    sending,
    sent,
    sendError,
  }: {
    onSend?: () => void;
    sending?: boolean;
    sent?: boolean;
    sendError?: string | null;
  }) {
    const [draft, setDraft] = useState<ComposeDraft>(ready);
    return (
      <ComposeScreen
        draft={draft}
        onDraftChange={setDraft}
        onClose={() => {}}
        onSend={() => onSend?.()}
        sending={sending}
        sent={sent}
        sendError={sendError}
      />
    );
  }

  function StoreLikeHarness({ onSend }: { onSend: () => void }) {
    const [draft, setDraft] = useState<ComposeDraft>(ready);
    const [sending, setSending] = useState(false);
    return (
      <ComposeScreen
        draft={draft}
        onDraftChange={setDraft}
        onClose={() => {}}
        sending={sending}
        onSend={() => {
          setSending(true);
          onSend();
        }}
      />
    );
  }

  const sendButton = () => screen.getByLabelText("Envoyer le message") as HTMLButtonElement;

  it("verrouille le bouton et affiche « Envoi… » pendant l'envoi", () => {
    const onSend = vi.fn();
    render(<SendHarness sending onSend={onSend} />);

    expect(sendButton().disabled).toBe(true);
    expect(sendButton().textContent).toContain("Envoi…");
    fireEvent.click(sendButton());
    expect(onSend).not.toHaveBeenCalled();
  });

  it("affiche « Envoyé » une fois le message parti", () => {
    render(<SendHarness sent />);

    expect(sendButton().disabled).toBe(true);
    expect(sendButton().textContent).toContain("Envoyé");
  });

  it("réactive le bouton et montre l'erreur quand l'envoi échoue", () => {
    render(<SendHarness sendError="Envoi impossible · smtp · relais refusé" />);

    expect(screen.getByRole("alert").textContent).toContain("Envoi impossible");
    expect(sendButton().disabled).toBe(false);
    expect(sendButton().textContent).toContain("Envoyer");
  });

  it("n'envoie qu'une fois malgré des clics répétés", () => {
    const onSend = vi.fn();
    render(<StoreLikeHarness onSend={onSend} />);

    fireEvent.click(sendButton());
    for (let index = 0; index < 35; index += 1) fireEvent.click(sendButton());

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(sendButton().disabled).toBe(true);
  });
});

describe("conversation dans la rédaction", () => {
  const QUOTED = buildQuotedHtml("Le 9 novembre, Support a écrit :", textToHtml("Bonjour\nSuite du fil"));

  it("range le fil dans un panneau repliable et masque la citation", async () => {
    render(<Harness quoted={QUOTED} threadId="t-maquettes" />);

    expect(await screen.findByRole("button", { name: "Voir la conversation · 4 messages" })).toBeTruthy();
    expect(screen.getByTestId("conversation-panel")).toBeTruthy();
    expect(screen.queryByTestId("compose-quoted-block")).toBeNull();
    expect(screen.queryByRole("button", { name: "Voir la conversation précédente" })).toBeNull();
  });

  it("place le panneau après l'aperçu de signature", async () => {
    signatureMock.html = "<p>Cordialement</p>";
    render(<Harness quoted={QUOTED} threadId="t-maquettes" />);

    const preview = screen.getByTestId("signature-preview");
    const panel = await screen.findByTestId("conversation-panel");
    expect(preview.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("garde la citation classique en mode « tout dans le même mail »", () => {
    prefsMock.threadView = "inline";
    render(<Harness quoted={QUOTED} threadId="t-maquettes" />);

    expect(screen.queryByTestId("conversation-panel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Voir la conversation précédente" }));
    expect(screen.getByTestId("compose-quoted").textContent).toContain("Suite du fil");
  });

  it("retombe sur la citation quand le fil manque", () => {
    render(<Harness quoted={QUOTED} />);

    expect(screen.getByTestId("compose-quoted-block")).toBeTruthy();
    expect(screen.queryByTestId("conversation-panel")).toBeNull();
  });

  it("n'ajoute rien au payload d'envoi, dans les deux modes", async () => {
    const sent: ComposeDraft[] = [];
    const props = {
      quoted: QUOTED,
      threadId: "t-maquettes",
      to: "camille@lavande.mail",
      subject: "Re: Maquettes",
      body: "<p>Merci</p>",
      onSend: (draft: ComposeDraft) => sent.push(draft),
    };

    const tidy = render(<Harness {...props} />);
    expect(await screen.findByTestId("conversation-panel")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Envoyer le message"));
    await waitFor(() => expect(sent).toHaveLength(1));
    tidy.unmount();

    prefsMock.threadView = "inline";
    render(<Harness {...props} />);
    fireEvent.click(screen.getByLabelText("Envoyer le message"));
    await waitFor(() => expect(sent).toHaveLength(2));

    expect(sent[0].quoted).toBe(QUOTED);
    expect(sent[1].quoted).toBe(QUOTED);
    for (const draft of sent) {
      const input = sendInputOf(draft);
      expect(input.html).toContain("Suite du fil");
      expect(input.text).toContain("Suite du fil");
      expect(input.to).toEqual([{ name: null, email: "camille@lavande.mail" }]);
    }
  });
});

describe("récapitulatif des destinataires", () => {
  it("reste absent sans destinataire", () => {
    render(<Harness />);

    expect(screen.queryByTestId("compose-recipients")).toBeNull();
  });

  it("compte les trois champs et ventile par champ", () => {
    render(
      <Harness
        to="camille@lavande.mail, marc@lavande.mail"
        cc="copie@lavande.mail"
        cci="secret@lavande.mail"
      />,
    );

    const button = screen.getByTestId("compose-recipients");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.textContent).toContain("4 destinataires");
    expect(button.textContent).toContain("2 À · 1 Cc · 1 Cci");
    expect(screen.queryByTestId("compose-recipients-detail")).toBeNull();
  });

  it("déplie les adresses groupées par champ", () => {
    render(<Harness to="camille@lavande.mail, marc@lavande.mail" cc="copie@lavande.mail" />);

    fireEvent.click(screen.getByTestId("compose-recipients"));

    expect(screen.getByTestId("compose-recipients").getAttribute("aria-expanded")).toBe("true");
    const detail = within(screen.getByTestId("compose-recipients-detail"));
    expect(detail.getByText("À")).toBeTruthy();
    expect(detail.getByText("camille@lavande.mail")).toBeTruthy();
    expect(detail.getByText("marc@lavande.mail")).toBeTruthy();
    expect(detail.getByText("Cc")).toBeTruthy();
    expect(detail.getByText("copie@lavande.mail")).toBeTruthy();
    expect(detail.queryByText("Cci")).toBeNull();
  });

  it("suit la saisie des champs", async () => {
    render(<Harness />);

    fireEvent.change(screen.getByLabelText("À"), { target: { value: "camille@lavande.mail" } });
    await waitFor(() => expect(screen.getByTestId("compose-recipients").textContent).toContain("1 destinataire"));

    fireEvent.click(screen.getByLabelText("Afficher le champ Cc"));
    fireEvent.change(screen.getByLabelText("Cc"), { target: { value: "copie@lavande.mail" } });
    await waitFor(() =>
      expect(screen.getByTestId("compose-recipients").textContent).toContain("2 destinataires · 1 À · 1 Cc"),
    );

    fireEvent.change(screen.getByLabelText("À"), { target: { value: "" } });
    await waitFor(() =>
      expect(screen.getByTestId("compose-recipients").textContent).toContain("1 destinataire · 1 Cc"),
    );

    fireEvent.change(screen.getByLabelText("Cc"), { target: { value: "" } });
    await waitFor(() => expect(screen.queryByTestId("compose-recipients")).toBeNull());
  });
});

describe("garde-fou avant envoi (Pre-send Guard)", () => {
  const GUARD_CONFIG: DecisionConfig = {
    ...DEFAULT_DECISION,
    enabled: true,
    apiKey: "test-key",
    preSendGuard: true,
  };

  it("affiche les alertes détectées avec « Corriger » et « Envoyer quand même »", async () => {
    prefsMock.decision = GUARD_CONFIG;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          model: "mammoth-1",
          answers: {
            missing_attachment: { type: "noul", noul: 0.91 },
            tone_risk: { type: "score", score: 0.2 },
            sensitive_unencrypted: { type: "noul", noul: 0.89 },
          },
          usage: { input_tokens: 90, output_tokens: 0 },
        }),
      })),
    );

    const onSend = vi.fn();
    render(
      <Harness
        to="camille@lavande.mail"
        subject="Facture ci-jointe"
        body="<p>Voici le fichier ci-joint et mon mot de passe.</p>"
        onSend={onSend}
      />,
    );

    fireEvent.click(screen.getByLabelText("Envoyer le message"));

    const dialog = await screen.findByRole("alertdialog", { name: "Alertes avant envoi" });
    expect(dialog.textContent).toContain("Pièce jointe possiblement oubliée");
    expect(dialog.textContent).toContain("Données sensibles sans chiffrement PGP");
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Corriger" }));
    expect(screen.queryByRole("alertdialog", { name: "Alertes avant envoi" })).toBeNull();
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("Envoyer le message"));
    const dialogAgain = await screen.findByRole("alertdialog", { name: "Alertes avant envoi" });
    fireEvent.click(within(dialogAgain).getByRole("button", { name: "Envoyer quand même" }));

    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("envoie immédiatement sans friction si aucune alerte ou si le modèle échoue", async () => {
    prefsMock.decision = GUARD_CONFIG;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("timeout réseau");
      }),
    );

    const onSend = vi.fn();
    render(
      <Harness
        to="camille@lavande.mail"
        subject="Bonjour"
        body="<p>Tout va bien.</p>"
        onSend={onSend}
      />,
    );

    fireEvent.click(screen.getByLabelText("Envoyer le message"));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog", { name: "Alertes avant envoi" })).toBeNull();
  });
});

describe("pièces jointes des messages précédents au transfert", () => {
  const TARGET_ITEM: ForwardAttachment = {
    id: "m2:0:avenant.pdf",
    filename: "avenant.pdf",
    mime: "application/pdf",
    size: 5,
    sizeLabel: "5 o",
    fromLabel: "Marc · 10:00",
    fromTarget: true,
    source: { accountId: "perso", folderPath: "INBOX", uid: 2 },
    index: 0,
  };
  const PREV_ITEM: ForwardAttachment = {
    id: "m1:1:devis.pdf",
    filename: "devis.pdf",
    mime: "application/pdf",
    size: 7,
    sizeLabel: "7 o",
    fromLabel: "Camille · 09:00",
    fromTarget: false,
    source: { accountId: "perso", folderPath: "INBOX", uid: 1 },
    index: 1,
  };
  const TARGET_ATTACHED: DraftAttachment = {
    filename: "avenant.pdf",
    mime: "application/pdf",
    data_base64: "aGVsbG8=",
    size: 5,
    sourceId: TARGET_ITEM.id,
  };

  it("permet de joindre une pièce jointe d'un mail précédent et de la retirer", async () => {
    const spy = vi
      .spyOn(mailApi, "attachment")
      .mockResolvedValue(new Blob(["bonjour"], { type: "application/pdf" }));
    const drafts: ComposeDraft[] = [];

    render(
      <Harness
        subject="Tr: Projet"
        attachments={[TARGET_ATTACHED]}
        forwardAttachments={[TARGET_ITEM, PREV_ITEM]}
        onChange={(draft) => drafts.push(draft)}
      />,
    );

    const section = screen.getByTestId("forward-attachments");
    expect(section.textContent).toContain("Pièces jointes des messages précédents");
    expect(section.textContent).toContain("1/2");
    expect(section.textContent).toContain("Camille · 09:00");

    // Joindre la PJ du mail précédent
    fireEvent.click(screen.getByLabelText("Joindre devis.pdf"));

    await waitFor(() =>
      expect(drafts.at(-1)?.attachments?.map((file) => file.filename)).toEqual([
        "avenant.pdf",
        "devis.pdf",
      ]),
    );
    expect(spy).toHaveBeenCalledWith("perso", "INBOX", 1, 1);
    expect(screen.getByTestId("forward-attachments").textContent).toContain("2/2");

    // Retirer la PJ via la puce du haut : reste disponible pour la remettre
    fireEvent.click(screen.getByLabelText("Retirer avenant.pdf"));
    await waitFor(() =>
      expect(drafts.at(-1)?.attachments?.map((file) => file.filename)).toEqual(["devis.pdf"]),
    );
    expect(screen.getByLabelText("Joindre avenant.pdf")).toBeTruthy();

    // Retirer l'autre via son bouton dans la section
    fireEvent.click(screen.getByLabelText("Retirer la pièce jointe d'origine devis.pdf"));
    await waitFor(() => expect(drafts.at(-1)?.attachments).toEqual([]));
  });

  it("gère Tout joindre et Tout retirer sans toucher aux fichiers ajoutés depuis le poste", async () => {
    vi.spyOn(mailApi, "attachment").mockResolvedValue(new Blob(["bonjour"], { type: "application/pdf" }));
    const drafts: ComposeDraft[] = [];
    const manual: DraftAttachment = {
      filename: "notes-perso.txt",
      mime: "text/plain",
      data_base64: "bm90ZXM=",
      size: 5,
    };

    render(
      <Harness
        subject="Tr: Projet"
        attachments={[manual]}
        forwardAttachments={[TARGET_ITEM, PREV_ITEM]}
        onChange={(draft) => drafts.push(draft)}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Tout joindre" }));

    await waitFor(() =>
      expect(drafts.at(-1)?.attachments?.map((file) => file.filename)).toEqual([
        "notes-perso.txt",
        "avenant.pdf",
        "devis.pdf",
      ]),
    );

    fireEvent.click(screen.getByRole("button", { name: "Tout retirer" }));

    await waitFor(() =>
      expect(drafts.at(-1)?.attachments?.map((file) => file.filename)).toEqual(["notes-perso.txt"]),
    );
  });

  it("verrouille le bouton Envoyer pendant le téléchargement d'une pièce jointe d'origine", () => {
    storeMock.composeForwardLoadingIds = [TARGET_ITEM.id];
    const onSend = vi.fn();

    render(
      <Harness
        to="dest@example.com"
        subject="Tr: Projet"
        body="<p>Voir pièce jointe</p>"
        forwardAttachments={[TARGET_ITEM]}
        onSend={onSend}
      />,
    );

    const sendButton = screen.getByLabelText("Envoyer le message");
    expect((sendButton as HTMLButtonElement).disabled).toBe(true);
    expect(sendButton.textContent).toContain("Pièces jointes…");
  });

  it("affiche une erreur claire si le téléchargement IMAP échoue", async () => {
    vi.spyOn(mailApi, "attachment").mockRejectedValue(new Error("IMAP hors ligne"));

    render(
      <Harness
        subject="Tr: Projet"
        forwardAttachments={[PREV_ITEM]}
      />,
    );

    fireEvent.click(screen.getByLabelText("Joindre devis.pdf"));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Impossible de joindre « devis.pdf »"),
    );
  });
});
