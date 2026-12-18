import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiMailDecision } from "@/lib/api";
import type { MailDecision } from "@/lib/decision";

/** Routes du serveur, mutables : chaque test choisit ses réponses. */
const server = vi.hoisted(() => ({
  webmail: true,
  decisions: vi.fn(),
  importDecisions: vi.fn(),
  clearDecisions: vi.fn(),
  reviews: vi.fn(),
  putReview: vi.fn(),
  deleteReview: vi.fn(),
  senders: vi.fn(),
  setSender: vi.fn(),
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
      listDecisions: server.decisions,
      importDecisions: server.importDecisions,
      clearDecisions: server.clearDecisions,
      serverCleanupReviews: server.reviews,
      serverPutCleanupReview: server.putReview,
      serverDeleteCleanupReview: server.deleteReview,
      serverProtectedSenders: server.senders,
      serverSetSenderProtected: server.setSender,
    },
  };
});

import { ApiError } from "@/lib/api";
import { createServerDecisionDb, decisionDb, decisionMailKey } from "@/lib/decision-db";

/** Abonnements SSE capturés : les tests déclenchent eux-mêmes les événements. */
const sse = vi.hoisted(() => ({ handlers: {} as Record<string, (data: string) => void> }));

vi.mock("@/lib/sse", () => ({
  subscribeEvents: ({ handlers }: { handlers: Record<string, (data: string) => void> }) => {
    Object.assign(sse.handlers, handlers);
    return { close: () => undefined };
  },
}));

const apiDecision = (uid: number, overrides: Partial<ApiMailDecision> = {}): ApiMailDecision => ({
  account_id: "perso",
  folder_path: "INBOX",
  uid,
  message_id: `<m-${uid}@exemple.fr>`,
  content_hash: `h${uid}`,
  schema_version: 1,
  model: "mammoth-1",
  category: "promo",
  category_conf: 0.94,
  category_probs: { promo: 0.94 },
  urgency: 0.2,
  needs_reply: 0.02,
  has_task: 0.01,
  has_event: 0,
  security: "safe",
  security_conf: 0.99,
  cleanup_score: 0.95,
  decided_at: 1_700_000_000 + uid,
  source: "local",
  ...overrides,
});

const mailDecision = (uid: number): MailDecision => ({
  accountId: "perso",
  folderPath: "INBOX",
  uid,
  messageId: `<m-${uid}@exemple.fr>`,
  contentHash: `h${uid}`,
  schemaVersion: 1,
  model: "mammoth-1",
  category: "important",
  categoryConf: 0.9,
  categoryProbs: { important: 0.9 },
  urgency: 0.8,
  needsReply: 0.7,
  hasTask: 0.4,
  hasEvent: 0,
  security: "safe",
  securityConf: 0.99,
  cleanupScore: 0.1,
  decidedAt: 1_700_000_500,
  source: "local",
});

beforeEach(() => {
  server.webmail = true;
  server.decisions.mockReset();
  server.importDecisions.mockReset();
  server.clearDecisions.mockReset();
  server.reviews.mockReset();
  server.putReview.mockReset();
  server.deleteReview.mockReset();
  server.senders.mockReset();
  server.setSender.mockReset();
  server.decisions.mockResolvedValue([]);
  server.reviews.mockResolvedValue([]);
  server.senders.mockResolvedValue([]);
  server.importDecisions.mockResolvedValue({ imported: 1, skipped: 0 });
  server.clearDecisions.mockResolvedValue({ removed: 1 });
});

describe("decisionDb · webmail", () => {
  it("lit et filtre les décisions du serveur, retrouve par messageId", async () => {
    server.decisions.mockResolvedValue([
      apiDecision(10),
      apiDecision(11, { category: "important" }),
      apiDecision(12, { account_id: "travail" }),
    ]);
    const db = decisionDb();

    const byKey = await db.getDecision(decisionMailKey("perso", "INBOX", 10));
    expect(byKey).toMatchObject({ mailKey: "perso:INBOX:10", uid: 10, category: "promo" });

    const byMessageId = await db.getDecisionByMessageId("<M-11@EXEMPLE.FR>");
    expect(byMessageId?.uid).toBe(11);

    const important = await db.listDecisions({ accountId: "perso", category: "important" });
    expect(important.map((entry) => entry.uid)).toEqual([11]);

    // Une seule lecture pour toute la session : le triage ne fait pas une requête par mail.
    expect(server.decisions).toHaveBeenCalledTimes(1);
    expect(server.decisions).toHaveBeenCalledWith({ limit: 1000 });
  });

  it("renvoie au serveur ce que le front calcule", async () => {
    const db = decisionDb();
    await db.listDecisions();

    await db.putDecisions([mailDecision(20)]);
    expect(server.importDecisions).toHaveBeenCalledWith([
      expect.objectContaining({ account_id: "perso", uid: 20, category: "important" }),
    ]);

    await db.clearDecisions("perso");
    expect(server.clearDecisions).toHaveBeenCalledWith("perso");
  });

  it("passe les choix du mode Nettoyage et les expéditeurs protégés par leurs routes", async () => {
    server.reviews.mockResolvedValue([
      { mailKey: "perso:INBOX:10", action: "trashed", reviewedAt: 1_700_000_000 },
    ]);
    server.senders.mockResolvedValue(["camille@exemple.fr"]);
    const db = createServerDecisionDb();

    await expect(db.getCleanupReview("perso:INBOX:10")).resolves.toMatchObject({ action: "trashed" });
    await expect(db.listCleanupReviews()).resolves.toHaveLength(1);

    await db.putCleanupReview({ mailKey: "perso:INBOX:11", action: "kept", reviewedAt: 0 });
    expect(server.putReview).toHaveBeenCalledWith({
      mailKey: "perso:INBOX:11",
      action: "kept",
      reviewedAt: 0,
    });

    await expect(db.listProtectedSenders()).resolves.toEqual(["camille@exemple.fr"]);
    await expect(db.isSenderProtected(" Camille@Exemple.FR ")).resolves.toBe(true);

    await db.setSenderProtected("Camille@Exemple.FR", true);
    expect(server.setSender).toHaveBeenCalledWith("camille@exemple.fr", true);
  });

  it("tolère la suppression d'un choix déjà absent", async () => {
    const db = createServerDecisionDb();
    server.deleteReview.mockRejectedValue(new ApiError("inconnu", "config", 404));
    await expect(db.deleteCleanupReview("perso:INBOX:99")).resolves.toBeUndefined();

    server.deleteReview.mockRejectedValue(new ApiError("panne", "store", 500));
    await expect(db.deleteCleanupReview("perso:INBOX:99")).rejects.toThrow("panne");
  });

  it("relit les décisions quand le worker en publie une", async () => {
    server.decisions.mockResolvedValue([apiDecision(10)]);
    const db = createServerDecisionDb();

    await expect(db.listDecisions()).resolves.toHaveLength(1);
    await db.listDecisions();
    expect(server.decisions).toHaveBeenCalledTimes(1);

    server.decisions.mockResolvedValue([apiDecision(10), apiDecision(11)]);
    sse.handlers["decision-updated"]?.("");

    await expect(db.listDecisions()).resolves.toHaveLength(2);
    expect(server.decisions).toHaveBeenCalledTimes(2);
  });

  it("n'a ni lecture ni écriture d'extractions LLM : le serveur les garde", async () => {
    const db = createServerDecisionDb();

    await expect(db.getLlmExtraction("perso:INBOX:10")).resolves.toBeNull();
    await expect(db.putLlmExtractions([])).resolves.toBeUndefined();
    await expect(db.clearLlmExtractions()).resolves.toBeUndefined();
  });
});
