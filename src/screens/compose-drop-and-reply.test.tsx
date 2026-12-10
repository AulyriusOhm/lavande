import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { PlanningProvider } from "@/lib/planning-store";
import { MailStoreProvider } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";
import { baseDraft, type ComposeDraft } from "@/lib/draft";
import type { Mail } from "@/lib/mail";
import type { Thread } from "@/lib/threads";
import { ComposeScreen } from "@/screens/compose-screen";
import { MessageScreen } from "@/screens/message-screen";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

beforeEach(() => {
  window.localStorage.clear();
});

function renderCompose(initial?: Partial<ComposeDraft>) {
  const onDraftChange = vi.fn();
  const draft: ComposeDraft = { ...baseDraft("perso", false, false), ...initial };
  const result = render(
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>
            <ComposeScreen
              variant="desktop"
              title="Nouveau message"
              draft={draft}
              onDraftChange={onDraftChange}
              onClose={() => {}}
            />
          </MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>,
  );
  return { ...result, onDraftChange };
}

describe("glisser-déposer intelligent dans la rédaction", () => {
  it("ajoute les fichiers déposés sur la zone pièces jointes (y compris les images)", async () => {
    const { onDraftChange } = renderCompose();
    const root = screen.getByText("Nouveau message").closest("div.relative") as HTMLElement;
    const png = new File(["pngbytes"], "schema.png", { type: "image/png" });
    const pdf = new File(["pdfbytes"], "devis.pdf", { type: "application/pdf" });
    const dataTransfer = {
      types: ["Files"],
      files: [png, pdf],
      items: [],
      dropEffect: "none",
    };

    fireEvent.dragEnter(root, { dataTransfer });
    await waitFor(() => expect(screen.getByTestId("compose-drop-banner")).toBeTruthy());

    fireEvent.drop(root, { dataTransfer });
    await waitFor(() =>
      expect(
        onDraftChange.mock.calls.some(([next]) => {
          const names = (next as ComposeDraft).attachments?.map((a) => a.filename) ?? [];
          return names.includes("schema.png") && names.includes("devis.pdf");
        }),
      ).toBe(true),
    );
  });

  it("ajoute un PDF déposé dans le corps en pièce jointe", async () => {
    const { onDraftChange } = renderCompose();
    const bodyZone = screen.getByTestId("compose-body-dropzone");
    const pdf = new File(["pdfbytes"], "contrat.pdf", { type: "application/pdf" });
    const dataTransfer = {
      types: ["Files"],
      files: [pdf],
      items: [],
      dropEffect: "none",
    };

    fireEvent.dragEnter(bodyZone, { dataTransfer });
    fireEvent.drop(bodyZone, { dataTransfer });

    await waitFor(() =>
      expect(
        onDraftChange.mock.calls.some(([next]) =>
          ((next as ComposeDraft).attachments ?? []).some((a) => a.filename === "contrat.pdf"),
        ),
      ).toBe(true),
    );
  });
});

describe("réponse devant et suivi des collègues", () => {
  const incoming: Mail = {
    id: "pro:INBOX:10",
    account: "pro",
    folder: "inbox",
    name: "Client Externe",
    email: "client@externe.fr",
    subject: "Accès serveur",
    preview: "Pouvez-vous ouvrir le port ?",
    body: ["Pouvez-vous ouvrir le port ?"],
    bodyFetched: true,
    time: "09:00",
    timestamp: 1000,
    unread: false,
    starred: false,
    pgp: "none",
    tone: 0,
  };

  it("place notre réponse en tête du lecteur avant le message d'origine", () => {
    const myReply: Mail = {
      ...incoming,
      id: "pro:Sent:11",
      folder: "sent",
      name: "Roman",
      email: "roman@ensag.fr",
      preview: "C'est ouvert de mon côté.",
      body: ["C'est ouvert de mon côté."],
      time: "09:15",
      timestamp: 2000,
    };
    const thread: Thread = {
      id: "pro:t-1",
      messages: [incoming, myReply],
      primary: incoming,
      count: 2,
      unread: 0,
      starred: false,
      encrypted: 0,
      attachments: 0,
      participants: ["Client Externe"],
      subject: incoming.subject,
      preview: incoming.preview,
      time: "09:15",
      order: 0,
    };

    render(
      <PrefsProvider>
        <MessageScreen
          thread={thread}
          selfEmail="roman@ensag.fr"
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

    const card = screen.getByTestId("lead-reply-card");
    expect(within(card).getByText("Ta réponse")).toBeTruthy();
    expect(within(card).getByText("C'est ouvert de mon côté.")).toBeTruthy();
    expect(screen.getByText("Message d'origine")).toBeTruthy();
    // La réponse promue en tête n'est plus dupliquée dans « message suivant »
    expect(screen.queryByText(/message suivant/i)).toBeNull();
  });

  it("affiche « Répondu par Stéphane » et sa réponse en tête grâce à son e-mail dans Moi et mon équipe", () => {
    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({
        teamContext: {
          pro: {
            identity: "Roman",
            role: "DSI",
            context: "",
            members: [{ name: "Stéphane Martin", email: "stephane@ensag.fr", scope: "Réseau" }],
          },
        },
      }),
    );

    const stephaneReply: Mail = {
      ...incoming,
      id: "pro:INBOX:12",
      name: "Stéphane Martin",
      email: "stephane@ensag.fr",
      preview: "Je viens d'ouvrir le port.",
      body: ["Je viens d'ouvrir le port."],
      time: "09:20",
      timestamp: 2500,
    };
    const thread: Thread = {
      id: "pro:t-2",
      messages: [incoming, stephaneReply],
      primary: incoming,
      count: 2,
      unread: 0,
      starred: false,
      encrypted: 0,
      attachments: 0,
      participants: ["Client Externe", "Stéphane Martin"],
      subject: incoming.subject,
      preview: stephaneReply.preview,
      time: "09:20",
      order: 0,
    };

    render(
      <PrefsProvider>
        <MessageScreen
          thread={thread}
          selfEmail="roman@ensag.fr"
          onClose={() => {}}
          onToggleStar={() => {}}
          onReply={() => {}}
        />
      </PrefsProvider>,
    );

    expect(screen.getByText("Répondu par Stéphane")).toBeTruthy();
    const card = screen.getByTestId("lead-reply-card");
    expect(within(card).getByText("Réponse de Stéphane")).toBeTruthy();
    expect(within(card).getByText("Je viens d'ouvrir le port.")).toBeTruthy();
  });
});
