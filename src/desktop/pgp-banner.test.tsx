import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { DesktopMailPage } from "@/desktop/mail-reader-page";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";
import { saveDetachedMail, type DetachedMailSnapshot } from "@/lib/mail-window-bus";
import type { Mail } from "@/lib/mail";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

function baseMail(overrides: Partial<Mail> = {}): Mail {
  return {
    id: "m-pgp-test",
    account: "pro",
    folder: "inbox",
    name: "Alice Martin",
    email: "alice@exemple.fr",
    subject: "Contrat signé",
    preview: "Voici le contrat",
    time: "10:12",
    unread: false,
    starred: false,
    pgp: "signed",
    body: ["Bonjour, voici le document."],
    tone: 0,
    ...overrides,
  };
}

function mountDetached(snapshot: DetachedMailSnapshot) {
  const winId = "mail-pgp-test";
  saveDetachedMail(winId, snapshot);
  window.location.hash = `#mail=${winId}`;
  return render(
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>
            <DesktopMailPage />
          </MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = "";
});

describe("Bandeau PGP & alertes sécurité sur fenêtre détachée", () => {
  it("n'affiche jamais « Signature vérifiée » pour une signature PGP invalide", () => {
    mountDetached({
      mail: baseMail({
        pgp: "signed",
        pgp_detail: { decrypted: false, verified: false, signer: null, error: "bad signature" },
      }),
    });

    expect(screen.queryByText(/Signature vérifiée/i)).toBeNull();
    expect(screen.getByText(/Signature PGP invalide/i)).toBeTruthy();
  });

  it("affiche « Signature non vérifiée » quand la clé est inconnue", () => {
    mountDetached({
      mail: baseMail({
        pgp: "signed",
        pgp_detail: { decrypted: false, verified: null, signer: "inconnu@exemple.fr", error: null },
      }),
    });

    expect(screen.queryByText(/Signature vérifiée/i)).toBeNull();
    expect(screen.getByText(/Signature non vérifiée/i)).toBeTruthy();
  });

  it("affiche les alertes hameçonnage et injection de prompt dans la fenêtre détachée", () => {
    mountDetached({
      mail: baseMail({ pgp: "none" }),
      phishingAlert: true,
      promptInjectionAlert: true,
    });

    expect(screen.getByText(/Alerte hameçonnage/i)).toBeTruthy();
    expect(screen.getByText(/Mail isolé des automatismes IA/i)).toBeTruthy();
  });
});
