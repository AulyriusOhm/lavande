import { describe, expect, it } from "vitest";
import { createRefreshGate } from "@/lib/mailbox-refresh";

describe("déduplication du rechargement de liste", () => {
  it("laisse passer une liste jamais chargée puis bloque tant qu'elle est fraîche", () => {
    const gate = createRefreshGate(30_000, 1_000);

    expect(gate.request(1_000)).toBe(true);
    gate.settle(1_100, true);
    expect(gate.request(2_000)).toBe(false);
    expect(gate.request(10_000)).toBe(false);
  });

  it("accepte un retour après péremption et déduplique les événements simultanés", () => {
    const gate = createRefreshGate(30_000, 1_000);
    gate.request(0);
    gate.settle(100, true);

    expect(gate.request(30_100)).toBe(true);
    expect(gate.request(30_101)).toBe(false);
    expect(gate.request(30_102)).toBe(false);
    expect(gate.pending).toBe(true);

    gate.settle(31_000, true);
    expect(gate.pending).toBe(false);
    expect(gate.request(31_500)).toBe(false);
  });

  it("déduplique les demandes forcées simultanées", () => {
    const gate = createRefreshGate(30_000, 1_000);
    gate.request(0);
    gate.settle(100, true);

    expect(gate.request(200, { force: true })).toBe(true);
    expect(gate.request(201, { force: true })).toBe(false);
    expect(gate.request(202, { force: true })).toBe(false);
    gate.settle(300, true);
    expect(gate.request(400, { force: true })).toBe(true);
  });

  it("ne marque pas comme fraîche une synchronisation en échec", () => {
    const gate = createRefreshGate(30_000, 1_000);
    gate.request(0);
    gate.settle(100, true);
    expect(gate.request(5_000)).toBe(false);

    expect(gate.request(40_000)).toBe(true);
    gate.settle(40_100, false);
    expect(gate.request(45_000)).toBe(true);
  });
});
