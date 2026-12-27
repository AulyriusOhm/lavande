import { expect, it, vi } from "vitest";
import { request } from "@/lib/api";
import corpus from "../../docs/sdk-v2.json";
import bundle from "../../crates/mail-api/src/extensions/store/official.json";
import { snapshot } from "./store";

vi.mock("@/lib/api", () => ({ request: vi.fn() }));

const source = { id: "official", official: true, url: null, publicKey: bundle.publicKey, name: "Lavande" };
function readOffers(packages: unknown[]) {
  const available = packages.map((item) => Object.assign({ sourceId: source.id }, item));
  vi.mocked(request).mockResolvedValueOnce({ sources: [source], available, installed: [], audit: [] });
  return snapshot(new AbortController().signal);
}

it("affiche les quatre offres signées livrées avec l’hôte", async () => {
  const index = JSON.parse(Buffer.from(JSON.parse(bundle.index).payload, "base64").toString());
  const store = await readOffers(index.packages);
  expect(store.available.map(({ manifest }) => manifest.id).sort()).toEqual(["majuscules", "remerciement", "rspamd", "umbra"]);
});

for (const group of ["accepted", "rejected"] as const) {
  const cases: object[] = corpus[group];
  it.each(cases)(`SDK 2 ${group} : %j`, async (patch) => {
    const manifest = { ...corpus.base, ...patch };
    const result = readOffers([{ manifest, sha256: "a".repeat(64) }]);
    if (group === "accepted") await expect(result).resolves.toMatchObject({ available: [{ manifest }] });
    else await expect(result).rejects.toThrow("Catalogue d’extensions invalide");
  });
}
