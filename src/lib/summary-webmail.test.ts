import { beforeEach, describe, expect, it, vi } from "vitest";

/** Réponses du serveur, mutables : chaque test choisit la sienne. */
const server = vi.hoisted(() => ({
  webmail: true,
  summary: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      get webmail() {
        return server.webmail;
      },
      serverSummary: server.summary,
    },
  };
});

vi.mock("@/lib/llm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/llm")>();
  return { ...actual, llmChat: vi.fn() };
});

import { llmChat } from "@/lib/llm";
import {
  DEFAULT_AI_TASKS,
  DEFAULT_SUMMARY,
  generateSummary,
  suggestEvents,
  suggestTasks,
  type SummaryMailInput,
  type SummaryResult,
} from "@/lib/summary";

const mail = (id: string, accountId: string): SummaryMailInput => ({
  id,
  from: "Camille",
  subject: `Sujet ${id}`,
  snippet: "Peux-tu valider la v3 avant vendredi ?",
  timestamp: 1_700_000_000_000,
  unread: false,
  source: { accountId, folderPath: "INBOX", uid: Number(id) },
});

const RESULT: SummaryResult = {
  period: { id: "morning", label: "Matin" },
  headline: "Deux mails, une action attendue.",
  groups: { actions: [], infos: [], notifications: [] },
  tasks: [],
  mailCount: 2,
  generatedAt: 1_700_000_100_000,
  source: "hybrid",
  mailIds: ["1", "2"],
};

const LLM = { endpoint: "https://llm.example/v1", apiKey: "sk-test", model: "modele" };

beforeEach(() => {
  server.webmail = true;
  server.summary.mockReset();
  server.summary.mockResolvedValue(RESULT);
  vi.mocked(llmChat).mockReset();
});

describe("generateSummary · webmail", () => {
  it("rend le résumé du serveur pour la boîte des mails reçus", async () => {
    await expect(
      generateSummary(DEFAULT_SUMMARY, LLM, [mail("1", "perso"), mail("2", "perso")]),
    ).resolves.toEqual(RESULT);

    expect(server.summary).toHaveBeenCalledWith({ account: "perso" });
    expect(llmChat).not.toHaveBeenCalled();
  });

  it("demande toutes les boîtes quand les mails en viennent de plusieurs", async () => {
    await generateSummary(
      DEFAULT_SUMMARY,
      LLM,
      [mail("1", "perso"), mail("2", "travail")],
      new Date(),
      undefined,
      "Équipe Design",
      { hybrid: true, force: true },
    );

    expect(server.summary).toHaveBeenCalledWith({ context: "Équipe Design", force: true });
  });

  it("ne touche à rien en mode classique", async () => {
    server.webmail = false;
    vi.mocked(llmChat).mockResolvedValue(
      JSON.stringify({ accroche: "Une action.", actions: [], infos: [], notifications: [], taches: [] }),
    );
    const now = new Date();
    const recent = { ...mail("1", "perso"), timestamp: now.getTime() };

    const result = await generateSummary(
      { ...DEFAULT_SUMMARY, llmConsent: true },
      LLM,
      [recent],
      now,
    );

    expect(server.summary).not.toHaveBeenCalled();
    expect(result.source).toBe("llm");
  });
});

describe("suggestions · webmail", () => {
  it("ne sollicite pas le modèle : le worker du serveur produit les suggestions", async () => {
    const mails = [mail("1", "perso")];

    await expect(suggestTasks(DEFAULT_AI_TASKS, LLM, mails)).resolves.toEqual([]);
    await expect(suggestEvents(DEFAULT_AI_TASKS, LLM, mails)).resolves.toEqual([]);
    expect(llmChat).not.toHaveBeenCalled();
  });
});
