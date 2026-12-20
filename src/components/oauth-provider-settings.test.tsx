// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OAuthProviderSettings } from "./oauth-provider-settings";
import { mailApi } from "@/lib/api";

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      oauthProviders: vi.fn(),
      saveOAuthProvider: vi.fn(),
      deleteOAuthProvider: vi.fn(),
    },
  };
});

describe("OAuthProviderSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("permet d'enregistrer un client Web Google puis de le supprimer", async () => {
    vi.mocked(mailApi.oauthProviders).mockResolvedValue({
      redirect_uri: "https://lavande.int.lanro.eu/api/oauth/callback",
      providers: [
        { provider: "google", configured: false, source: "none", has_secret: false },
        { provider: "microsoft", configured: false, source: "none", has_secret: false },
      ],
    });
    vi.mocked(mailApi.saveOAuthProvider).mockResolvedValue({
      provider: "google",
      configured: true,
      source: "saved",
      client_id: "web-id.apps.googleusercontent.com",
      has_secret: true,
    });
    vi.mocked(mailApi.deleteOAuthProvider).mockResolvedValue({
      provider: "google",
      configured: false,
      source: "none",
      has_secret: false,
    });

    render(<OAuthProviderSettings />);

    await waitFor(() =>
      expect(
        screen.getAllByText("https://lavande.int.lanro.eu/api/oauth/callback").length,
      ).toBeGreaterThan(0),
    );
    expect(screen.getByText("Non configuré")).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Client ID/i), {
      target: { value: "web-id.apps.googleusercontent.com" },
    });
    fireEvent.change(screen.getByLabelText(/Client secret/i), {
      target: { value: "GOCSPX-secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Enregistrer/i }));

    await waitFor(() => expect(screen.getByText("Configuré (coffre)")).toBeTruthy());
    expect(mailApi.saveOAuthProvider).toHaveBeenCalledWith("google", {
      client_id: "web-id.apps.googleusercontent.com",
      client_secret: "GOCSPX-secret",
    });

    fireEvent.click(screen.getByRole("button", { name: /Supprimer/i }));
    await waitFor(() => expect(screen.getByText("Non configuré")).toBeTruthy());
    expect(mailApi.deleteOAuthProvider).toHaveBeenCalledWith("google");
  });

  it("affiche l'état lecture seule lorsque défini par variable serveur", async () => {
    vi.mocked(mailApi.oauthProviders).mockResolvedValue({
      redirect_uri: "https://lavande.int.lanro.eu/api/oauth/callback",
      providers: [
        {
          provider: "google",
          configured: true,
          source: "env",
          client_id: "env-id.apps.googleusercontent.com",
          has_secret: true,
        },
      ],
    });

    render(<OAuthProviderSettings />);
    await waitFor(() => expect(screen.getByText("Configuré (serveur)")).toBeTruthy());
    expect(screen.queryByLabelText(/Client ID/i)).toBeNull();
  });
});
