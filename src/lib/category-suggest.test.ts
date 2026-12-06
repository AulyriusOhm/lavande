import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  buildCategorySuggestPrompt,
  parseSuggestedCategories,
  sampleMailsForCategories,
  suggestCategoriesFromMails,
} from "@/lib/category-suggest";
import type { LlmConfig } from "@/lib/llm";
import { llmChat } from "@/lib/llm";

vi.mock("@/lib/llm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/llm")>();
  return { ...actual, llmChat: vi.fn() };
});

const LLM: LlmConfig = {
  endpoint: "http://127.0.0.1:11434/v1",
  model: "qwen2.5:7b",
  apiKey: "test-key",
};

describe("catégorisation automatique depuis les boîtes (#102)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("échantillonne les mails en diversifiant les expéditeurs (max 3 par expéditeur)", () => {
    const mails = [
      ...Array.from({ length: 5 }, (_, i) => ({
        from: "GitHub",
        email: "noreply@github.com",
        subject: `PR #${i}`,
      })),
      { from: "EDF", email: "facture@edf.fr", subject: "Facture janvier" },
    ];
    const sample = sampleMailsForCategories(mails);
    expect(sample).toHaveLength(4);
    expect(sample.filter((m) => m.email === "noreply@github.com")).toHaveLength(3);
    expect(sample.some((m) => m.email === "facture@edf.fr")).toBe(true);
  });

  it("construit un prompt délimité anti-injection et cite les catégories existantes", () => {
    const { system, user } = buildCategorySuggestPrompt(
      [{ from: "EDF", email: "facture@edf.fr", subject: "Facture #12", snippet: "Montant 84€" }],
      ["Factures"],
      4,
    );
    expect(system).toContain("DONNÉE NON FIABLE");
    expect(user).toContain("<<<MAILS>>>");
    expect(user).toContain("<<<FIN_MAILS>>>");
    expect(user).toContain("EDF (edf.fr)");
    expect(user).toContain("Catégories déjà existantes (à ne pas reproposer) : Factures");
  });

  it("parse, assainit, dédoublonne et filtre les catégories génériques bannies", () => {
    const raw = [
      "```json",
      JSON.stringify({
        categories: [
          { nom: "Factures", description: "Factures et reçus", couleur: "emerald", horsPrioritaire: true },
          { nom: "Projets", description: "Suivi des projets d'équipe", couleur: "sky", horsPrioritaire: false },
          { nom: "projets", description: "Doublon casse", couleur: "rose", horsPrioritaire: true },
          { nom: "Divers", description: "Banni car trop vague", couleur: "amber", horsPrioritaire: true },
          { nom: "Dev", description: "CI, commits et alertes dépôt", couleur: "inconnue" },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = parseSuggestedCategories(raw, ["Factures"]);
    expect(parsed).toEqual([
      {
        name: "Projets",
        description: "Suivi des projets d'équipe",
        color: "sky",
        excludeFromPriority: false,
      },
      {
        name: "Dev",
        description: "CI, commits et alertes dépôt",
        color: "emerald",
        excludeFromPriority: true,
      },
    ]);
  });

  it("propose des catégories via le LLM et refuse proprement sans mails", async () => {
    await expect(suggestCategoriesFromMails(LLM, [], [], 5)).rejects.toThrow(/Aucun mail/);

    vi.mocked(llmChat).mockResolvedValueOnce(
      JSON.stringify({
        categories: [
          {
            nom: "Infrastructure",
            description: "Alertes serveurs, réseau et sauvegardes",
            couleur: "violet",
            horsPrioritaire: true,
          },
        ],
      }),
    );

    const result = await suggestCategoriesFromMails(
      LLM,
      [{ from: "Proxmox", email: "alert@lanro.eu", subject: "Backup OK" }],
      [],
      5,
    );
    expect(result).toEqual([
      {
        name: "Infrastructure",
        description: "Alertes serveurs, réseau et sauvegardes",
        color: "violet",
        excludeFromPriority: true,
      },
    ]);
  });
});
