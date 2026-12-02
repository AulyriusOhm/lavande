import { beforeEach, describe, expect, it, vi } from "vitest";

/** Routes du serveur, mutables : chaque test choisit ses réponses. */
const server = vi.hoisted(() => ({
  remote: true,
  webmail: false,
  decisions: vi.fn(),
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
    },
  };
});

vi.mock("@/lib/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/connection")>();
  return { ...actual, isRemote: () => server.remote };
});

import { decisionDb } from "@/lib/decision-db";

beforeEach(() => {
  server.remote = true;
  server.decisions.mockReset();
  server.decisions.mockResolvedValue([]);
});

describe("decisionDb · mode remote (poste appairé)", () => {
  it("rend le cache serveur, pas IndexedDB", async () => {
    const db = decisionDb();

    await expect(db.listDecisions()).resolves.toEqual([]);

    expect(server.decisions).toHaveBeenCalledWith({ limit: 1000 });
    expect(decisionDb()).toBe(db);
  });
});
