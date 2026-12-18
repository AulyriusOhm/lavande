import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { PrefsProvider } from "@/lib/prefs";
import { PlanningProvider } from "@/lib/planning-store";
import { MailStoreProvider } from "@/lib/store";
import { baseDraft } from "@/lib/draft";
import { createMemoryStorage } from "@/lib/sync/storage";
import type { ComposeMessage } from "@/lib/compose-bus";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

const posted: ComposeMessage[] = [];

vi.mock("@/lib/compose-bus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/compose-bus")>();
  return {
    ...actual,
    openComposeBus: () => ({
      post: (message: ComposeMessage) => posted.push(message),
      close: () => undefined,
    }),
  };
});

const { DesktopComposePage } = await import("@/desktop/compose-page");

const STORAGE_KEY = "lavande.compose.v1";

function seedDraft() {
  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      draft: {
        ...baseDraft("perso", false, false, "t-maquettes"),
        to: "marc.delaunay@exemple.tld",
        subject: "Maquettes mobiles",
        body: "<p>Bonjour, voici la version 3.</p>",
      },
      title: "Nouveau message",
    }),
  );
}

function mount() {
  render(
    <PrefsProvider>
      <PlanningProvider storage={createMemoryStorage()}>
        <MailStoreProvider>
          <DesktopComposePage />
        </MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>,
  );
}

const sendButton = () => screen.getByLabelText("Envoyer le message") as HTMLButtonElement;

beforeEach(() => {
  posted.length = 0;
  window.localStorage.clear();
  seedDraft();
  mount();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("composition détachée · garde d'envoi", () => {
  it("débloque la fenêtre si la fenêtre principale ne répond jamais", async () => {
    await screen.findByTestId("compose-page");
    vi.useFakeTimers();

    fireEvent.click(sendButton());

    expect(posted.some((message) => message.kind === "send")).toBe(true);
    expect(screen.getByText("Envoi…")).toBeTruthy();
    expect(sendButton().disabled).toBe(true);

    act(() => {
      vi.advanceTimersByTime(30_000);
    });

    expect(screen.getByRole("alert").textContent).toContain("la fenêtre principale n'a pas répondu");
    expect(sendButton().disabled).toBe(false);
    expect(screen.getByText("Envoyer")).toBeTruthy();
  });
});
