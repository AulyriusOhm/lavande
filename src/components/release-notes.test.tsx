import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ReleaseHistory, ReleaseNotesGroups } from "@/components/release-notes";
import type { ReleaseEntry } from "@/lib/changelog";

const SAMPLE_RELEASES: ReleaseEntry[] = [
  {
    version: "0.9.2",
    date: "2026-12-07",
    title: "Disponibilité IA serveur",
    summary: "Statut Copilot en direct.",
    groups: [
      {
        kind: "fixed",
        title: "Correctifs",
        items: [
          {
            title: "Statut Copilot synchronisé",
            description: "Mise à jour immédiate sur `lavande-server` et *webmail*.",
            raw: "Statut Copilot synchronisé — Mise à jour immédiate.",
          },
        ],
      },
    ],
  },
  {
    version: "0.9.1",
    date: "2026-12-07",
    title: "Pièces jointes au transfert",
    groups: [
      {
        kind: "new",
        title: "Nouveautés",
        items: [
          {
            title: "Choix des PJ",
            description: "Sélection des pièces jointes du fil au transfert.",
            raw: "Choix des PJ — Sélection des pièces jointes.",
          },
        ],
      },
    ],
  },
  {
    version: "0.9.0",
    date: "2026-12-06",
    title: "Catégories IA",
    groups: [
      {
        kind: "security",
        title: "Sécurité",
        items: [
          {
            title: "OAuth Google dédié",
            description: "Client Web dédié côté serveur.",
            raw: "OAuth Google dédié — Client Web dédié côté serveur.",
          },
        ],
      },
    ],
  },
];

describe("ReleaseNotesGroups", () => {
  it("rend les cartes par catégorie avec titre gras, description et formatage inline sûr", () => {
    render(
      <ReleaseNotesGroups
        summary={SAMPLE_RELEASES[0].summary}
        groups={SAMPLE_RELEASES[0].groups}
      />,
    );

    expect(screen.getByText("Statut Copilot en direct.")).toBeTruthy();
    expect(screen.getByText("Correctifs")).toBeTruthy();
    expect(screen.getByText("Statut Copilot synchronisé")).toBeTruthy();
    expect(screen.getByText("lavande-server").tagName).toBe("CODE");
    expect(screen.getByText("webmail").tagName).toBe("EM");
  });
});

describe("ReleaseHistory", () => {
  it("ouvre la version installée par défaut avec son badge et replie les autres", () => {
    render(
      <ReleaseHistory
        installedVersion="0.9.2"
        releases={SAMPLE_RELEASES}
        initialVisible={2}
      />,
    );

    expect(screen.getByText("Installée")).toBeTruthy();
    expect(screen.getByText("Statut Copilot synchronisé")).toBeTruthy();
    expect(screen.queryByText("Choix des PJ")).toBeNull();

    // Déplier v0.9.1
    fireEvent.click(screen.getByRole("button", { name: /v0\.9\.1/ }));
    expect(screen.getByText("Choix des PJ")).toBeTruthy();

    // Charger les versions plus anciennes (v0.9.0)
    expect(screen.queryByText("v0.9.0")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Afficher les versions plus anciennes \(1\)/ }));
    expect(screen.getByText("v0.9.0")).toBeTruthy();
  });

  it("filtre les versions par catégorie", () => {
    render(
      <ReleaseHistory
        installedVersion="0.9.2"
        releases={SAMPLE_RELEASES}
        initialVisible={5}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Sécurité" }));
    expect(screen.queryByText("v0.9.2")).toBeNull();
    expect(screen.queryByText("v0.9.1")).toBeNull();
    expect(screen.getByText("v0.9.0")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Tout" }));
    expect(screen.getByText("v0.9.2")).toBeTruthy();
  });
});
