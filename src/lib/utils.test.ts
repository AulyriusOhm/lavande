import { describe, expect, it } from "vitest";
import { poolMap } from "@/lib/utils";

describe("poolMap", () => {
  it("garde l'ordre des résultats et borne la concurrence", async () => {
    let active = 0;
    let peak = 0;
    const items = [1, 2, 3, 4, 5, 6];
    const results = await poolMap(items, 2, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return n * 10;
    });
    expect(results).toEqual([10, 20, 30, 40, 50, 60]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("rejette l'ensemble si un appel échoue", async () => {
    await expect(
      poolMap([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      }),
    ).rejects.toThrow("boom");
  });

  it("liste vide ne lance aucun worker", async () => {
    expect(await poolMap([], 2, async (n: number) => n)).toEqual([]);
  });
});
