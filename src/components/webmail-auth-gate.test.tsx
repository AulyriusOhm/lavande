// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ webmail: true }));

vi.mock("@/lib/api", () => ({
  get isWebmail() {
    return state.webmail;
  },
}));

vi.mock("qrcode", () => ({
  toDataURL: vi.fn(async () => "data:image/png;base64,TOTPQR"),
}));

import { AUTH_REQUIRED_EVENT, WebmailAuthGate } from "./webmail-auth-gate";
import { enqueue, pendingCount } from "@/lib/outbox";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  state.webmail = true;
});

describe("WebmailAuthGate", () => {
  it("masque immédiatement la boîte et purge cache et actions à la déconnexion ou au 401", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ authenticated: true, email: "alice@example.org" }))
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    render(<WebmailAuthGate><div>Privé</div></WebmailAuthGate>);
    expect(await screen.findByText("Privé")).toBeTruthy();
    localStorage.setItem("lavande.mailbox.v1", "privé");
    localStorage.setItem("lavande.bodies.v1", "corps");
    enqueue({ kind: "delete", accountId: "alpha", payload: { uid: 1, uidvalidity: 1, folder_path: "INBOX" } });
    fireEvent(window, new Event(AUTH_REQUIRED_EVENT));
    expect(screen.queryByText("Privé")).toBeNull();
    expect(localStorage.getItem("lavande.mailbox.v1")).toBeNull();
    expect(localStorage.getItem("lavande.bodies.v1")).toBeNull();
    expect(pendingCount()).toBe(0);
  });

  it("est totalement transparent hors Webmail", () => {
    state.webmail = false;
    render(
      <WebmailAuthGate>
        <div>Contenu app</div>
      </WebmailAuthGate>,
    );
    expect(screen.getByText("Contenu app")).toBeTruthy();
  });

  it("affiche le contenu si la session est déjà authentifiée", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        authenticated: true,
        setup_required: false,
        local_enabled: true,
        oidc_enabled: false,
        totp_required: false,
        email: "alice@exemple.fr",
      }),
    );
    render(
      <WebmailAuthGate>
        <div>Boîte ouverte</div>
      </WebmailAuthGate>,
    );
    expect(await screen.findByText("Boîte ouverte")).toBeTruthy();
  });

  it("affiche l'assistant de premier démarrage puis la proposition TOTP", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        jsonResponse({
          authenticated: false,
          setup_required: true,
          local_enabled: false,
          oidc_enabled: false,
          totp_required: false,
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ email: "alice@exemple.fr", totp_enabled: false }, 201))
      .mockResolvedValueOnce(
        jsonResponse({
          secret: "JBSWY3DPEHPK3PXP",
          otpauth_uri: "otpauth://totp/Lavande:alice@exemple.fr?secret=JBSWY3DPEHPK3PXP&issuer=Lavande",
        }),
      );

    render(
      <WebmailAuthGate>
        <div>Boîte ouverte</div>
      </WebmailAuthGate>,
    );

    expect(await screen.findByText("Bienvenue sur Lavande")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Ton adresse e-mail"), {
      target: { value: "alice@exemple.fr" },
    });
    fireEvent.change(screen.getByLabelText("Mot de passe maître (10 caractères min.)"), {
      target: { value: "mot-de-passe-solide-2026" },
    });
    fireEvent.change(screen.getByLabelText("Confirmer le mot de passe"), {
      target: { value: "mot-de-passe-solide-2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Créer mon compte propriétaire" }));

    expect(await screen.findByText("Double authentification (recommandé)")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText("JBSWY3DPEHPK3PXP")).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("affiche le champ TOTP quand la 2FA est active", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        authenticated: false,
        setup_required: false,
        local_enabled: true,
        oidc_enabled: false,
        totp_required: true,
      }),
    );

    render(
      <WebmailAuthGate>
        <div>Boîte ouverte</div>
      </WebmailAuthGate>,
    );

    expect(await screen.findByText("Connexion à Lavande")).toBeTruthy();
    expect(screen.getByLabelText("Code à 6 chiffres (TOTP)")).toBeTruthy();
  });
});
