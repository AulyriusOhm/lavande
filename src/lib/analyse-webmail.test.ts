import { beforeEach, describe, expect, it, vi } from "vitest";

/** Réponses du serveur, mutables : chaque test choisit la sienne. */
const server = vi.hoisted(() => ({
  webmail: true,
  analyse: vi.fn(),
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
      serverAnalyse: server.analyse,
    },
  };
});

vi.mock("@/lib/llm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/llm")>();
  return { ...actual, llmChat: vi.fn() };
});

import { analyseMail, type AnalyseResult } from "@/lib/analyse";
import { llmChat } from "@/lib/llm";

const LLM = { endpoint: "https://llm.example/v1", apiKey: "sk-test", model: "modele" };

const INPUT = {
  mailId: "perso:INBOX:7",
  from: "Camille",
  subject: "Point maquettes",
  body: "On se voit jeudi 10 h ?",
  conversation: "--- Moi\nBien reçu.",
};

const RESULT: AnalyseResult = {
  mailId: "perso:INBOX:7",
  tasks: [],
  events: [],
  conflicts: [],
  slots: [],
  generatedAt: 1_700_000_000_000,
  source: "llm",
};

beforeEach(() => {
  server.webmail = true;
  server.analyse.mockReset();
  server.analyse.mockResolvedValue(RESULT);
  vi.mocked(llmChat).mockReset();
});

describe("analyseMail · webmail", () => {
  it("délègue au serveur avec la cible tirée de l'identifiant du mail", async () => {
    await expect(
      analyseMail(LLM, INPUT, [], { team: "Équipe Design", style: "Formel" }),
    ).resolves.toEqual(RESULT);

    expect(server.analyse).toHaveBeenCalledWith({
      account: "perso",
      folder: "INBOX",
      uid: 7,
      team: "Équipe Design",
      style: "Formel",
      conversation: "--- Moi\nBien reçu.",
    });
    expect(llmChat).not.toHaveBeenCalled();
  });

  it("garde les dossiers à chemin composé", async () => {
    await analyseMail(LLM, { ...INPUT, mailId: "perso:Archive/2024:12", conversation: "" }, []);

    expect(server.analyse).toHaveBeenCalledWith({ account: "perso", folder: "Archive/2024", uid: 12 });
  });

  it("ne demande rien pour un identifiant qui n'est pas une clé de mail", async () => {
    const result = await analyseMail(LLM, { ...INPUT, mailId: "demo-1" }, []);

    expect(server.analyse).not.toHaveBeenCalled();
    expect(result).toMatchObject({ mailId: "demo-1", source: "local", tasks: [] });
  });
});
