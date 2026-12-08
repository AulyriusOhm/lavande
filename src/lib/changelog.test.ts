import { describe, expect, it } from "vitest";
import packageJson from "../../package.json";
import {
  RELEASE_HISTORY,
  categoryKindOf,
  countReleaseItems,
  findRelease,
  formatReleaseDate,
  parseChangelog,
  parseReleaseItem,
  parseStructuredReleaseNotes,
} from "@/lib/changelog";
// @ts-expect-error — module Node ESM sans déclarations .d.ts
import { formatReleaseNotesForManifest, parseAndValidateChangelog } from "../../scripts/changelog.mjs";

describe("changelog parser", () => {
  it("reconnaît les 4 catégories canoniques et leurs variantes", () => {
    expect(categoryKindOf("Nouveautés")).toBe("new");
    expect(categoryKindOf("Améliorations")).toBe("improved");
    expect(categoryKindOf("Correctifs")).toBe("fixed");
    expect(categoryKindOf("Sécurité")).toBe("security");
    expect(categoryKindOf("Performances")).toBe("improved");
    expect(categoryKindOf("Section libre")).toBe("new");
  });

  it("sépare le titre en gras et la description d'une puce structurée", () => {
    expect(parseReleaseItem("- **Titre court** — Explication claire pour l'utilisateur.")).toEqual({
      title: "Titre court",
      description: "Explication claire pour l'utilisateur.",
      raw: "Titre court — Explication claire pour l'utilisateur.",
    });

    expect(parseReleaseItem("- **Option** : Détail complémentaire")).toEqual({
      title: "Option",
      description: "Détail complémentaire",
      raw: "Option — Détail complémentaire",
    });

    expect(parseReleaseItem("- Puce libre historique")).toEqual({
      description: "Puce libre historique",
      raw: "Puce libre historique",
    });
  });

  it("parse des notes structurées avec résumé et plusieurs catégories", () => {
    const raw = [
      "Résumé éditorial clair de la version.",
      "",
      "### Nouveautés",
      "- **Choix des PJ** — Retirer ou ajouter les pièces jointes au transfert.",
      "",
      "### Correctifs",
      "- **Statut Copilot** — Synchronisé en direct sur tous les clients.",
      "- **Erreurs IA** — Affichées clairement en cas d'échec.",
    ].join("\n");

    const parsed = parseStructuredReleaseNotes(raw);
    expect(parsed.summary).toBe("Résumé éditorial clair de la version.");
    expect(parsed.groups).toHaveLength(2);
    expect(parsed.groups[0]).toEqual({
      kind: "new",
      title: "Nouveautés",
      items: [
        {
          title: "Choix des PJ",
          description: "Retirer ou ajouter les pièces jointes au transfert.",
          raw: "Choix des PJ — Retirer ou ajouter les pièces jointes au transfert.",
        },
      ],
    });
    expect(countReleaseItems(parsed.groups)).toBe(3);
  });

  it("reste rétrocompatible avec les anciennes notes plates sans titre de section", () => {
    const parsed = parseStructuredReleaseNotes("Première ligne\n- Deuxième");
    expect(parsed.summary).toBeUndefined();
    expect(parsed.groups).toEqual([
      {
        kind: "new",
        title: "Nouveautés",
        items: [
          { description: "Première ligne", raw: "Première ligne" },
          { description: "Deuxième", raw: "Deuxième" },
        ],
      },
    ]);
  });

  it("ignore les commentaires HTML et les en-têtes redondants", () => {
    const parsed = parseStructuredReleaseNotes(
      "<!-- commentaire -->\n## [0.9.2] — 2026-12-07 — Titre\n### Correctifs\n- **Bug** — Corrigé.",
    );
    expect(parsed.groups).toHaveLength(1);
    expect(parsed.groups[0]?.items[0]?.title).toBe("Bug");
  });

  it("formate les dates ISO en français compact", () => {
    expect(formatReleaseDate("2026-12-07")).toBe("7 déc. 2026");
    expect(formatReleaseDate("2026-11-13")).toBe("13 nov. 2026");
    expect(formatReleaseDate("invalide")).toBe("invalide");
  });

  it("embarque l'historique complet CHANGELOG.md de la version courante jusqu'à la v0.2.3", () => {
    expect(RELEASE_HISTORY.length).toBeGreaterThanOrEqual(56);
    expect(RELEASE_HISTORY[0]?.version).toBe(packageJson.version);
    expect(RELEASE_HISTORY[RELEASE_HISTORY.length - 1]?.version).toBe("0.2.3");
    expect(findRelease("v0.9.0")?.title).toContain("Catégories IA");
    expect(findRelease("0.8.0")?.groups.length).toBeGreaterThanOrEqual(3);
  });

  it("parse plusieurs versions consécutives depuis du Markdown", () => {
    const entries = parseChangelog(
      [
        "# Notes",
        "## [1.1.0] — 2026-12-10 — Deuxième",
        "### Nouveautés",
        "- **Ajout** — Une nouveauté concrète pour les utilisateurs.",
        "## [1.0.0] — 2026-12-01 — Première",
        "### Correctifs",
        "- **Correction** — Un souci corrigé proprement.",
      ].join("\n"),
    );
    expect(entries.map((e) => e.version)).toEqual(["1.1.0", "1.0.0"]);
  });
});

describe("scripts/changelog.mjs — validation stricte", () => {
  it("valide une entrée bien formée et la formate pour latest.json", () => {
    const md = [
      "# Notes",
      "## [0.10.0] — 2026-12-10 — Patchnotes repensés",
      "Historique complet intégré dans l'application.",
      "### Nouveautés",
      "- **Historique des versions** — Consultable dans Réglages → Mise à jour.",
      "### Correctifs",
      "- **Séparation des tâches** — Chaque changement dispose de son titre et de sa description.",
    ].join("\n");

    const result = parseAndValidateChangelog(md, { targetVersion: "0.10.0" });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);

    const notes = formatReleaseNotesForManifest(result.releases[0]);
    expect(notes).toContain("Historique complet intégré dans l'application.");
    expect(notes).toContain("### Nouveautés");
    expect(notes).toContain("- **Historique des versions** — Consultable");
  });

  it("refuse les catégories inconnues, mauvaises puces, jargon interne et versions manquantes", () => {
    const bad = [
      "## [0.10.0] — 2026-12-10",
      "### Divers",
      "- Une puce sans titre gras ni séparation",
      "### Correctifs",
      "- **Fix CT 150** — Déployé sur CT 150 après commit 4c5bbd5.",
    ].join("\n");

    const result = parseAndValidateChangelog(bad, { targetVersion: "0.10.1" });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e: string) => e.includes("non autorisée"))).toBe(true);
    expect(result.errors.some((e: string) => e.includes("puce mal formatée"))).toBe(true);
    expect(result.errors.some((e: string) => e.includes("CT 150"))).toBe(true);
    expect(result.errors.some((e: string) => e.includes("Version 0.10.1 absente"))).toBe(true);
  });

  it("refuse les catégories dans le mauvais ordre", () => {
    const unordered = [
      "## [0.10.0] — 2026-12-10 — Ordre",
      "### Correctifs",
      "- **Bug corrigé** — Une correction claire et compréhensible.",
      "### Nouveautés",
      "- **Nouvelle option** — Une fonctionnalité placée trop bas.",
    ].join("\n");

    const result = parseAndValidateChangelog(unordered);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e: string) => e.includes("mal ordonnée"))).toBe(true);
  });
});
