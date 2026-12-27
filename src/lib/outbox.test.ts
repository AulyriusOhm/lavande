import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OUTBOX_STORAGE_KEY as STORAGE_KEY } from "@/lib/outbox";

const MOVE = {
  kind: "move",
  accountId: "alpha",
  payload: { from_path: "INBOX", uidvalidity: 1, uid: 7, to_path: "Archive" },
} as const;

/** Modules neufs : la file est un singleton de module, chaque test repart à vide. */
async function fresh() {
  vi.resetModules();
  window.localStorage.clear();
  const api = await import("@/lib/api");
  const outbox = await import("@/lib/outbox");
  return { ApiError: api.ApiError, mailApi: api.mailApi, ...outbox };
}

const stored = (): unknown[] => JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("outbox · file persistée", () => {
  it("écarte les anciennes purges et actions sans génération sans perdre les opérations sûres", async () => {
    await fresh();
    const legacy = { accountId: "alpha", attempts: 0, nextRetryAt: 0 };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([
      { ...legacy, id: "op-0", kind: "purge", payload: { folder_path: "Trash" } },
      { ...legacy, id: "op-1", kind: "delete", payload: { folder_path: "Trash", uid: 5 } },
      { ...legacy, id: "op-2", ...MOVE },
    ]));
    vi.resetModules();
    const api = await import("@/lib/api");
    const box = await import("@/lib/outbox");
    const purge = vi.spyOn(api.mailApi, "purgeFolder");
    const del = vi.spyOn(api.mailApi, "deleteMessage");
    const move = vi.spyOn(api.mailApi, "move").mockResolvedValue(undefined);
    const warn = vi.fn();
    box.startOutbox(vi.fn(), warn);
    expect(warn).toHaveBeenCalledOnce();
    expect(stored()).toHaveLength(1);
    expect(box.isPendingRemoval("alpha", "INBOX", 7, 2)).toBe(false);
    expect(box.isPendingRemoval("alpha", "INBOX", 7, 1)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(purge).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(move).toHaveBeenCalledOnce();
  });

  it("arrête le lot vidé pendant le premier envoi", async () => {
    const box = await fresh();
    let release!: () => void;
    const move = vi.spyOn(box.mailApi, "move").mockImplementationOnce(
      () => new Promise<void>((resolve) => { release = resolve; }),
    );
    box.startOutbox(vi.fn());
    box.enqueue(MOVE);
    box.enqueue({ ...MOVE, payload: { ...MOVE.payload, uid: 8 } });
    vi.advanceTimersByTime(1_000);
    box.discardOutbox();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(move).toHaveBeenCalledTimes(1);
    expect(box.pendingCount()).toBe(0);
  });

  it("rejoue la dernière étoile après trois bascules", async () => {
    const box = await fresh();
    const flags = vi.spyOn(box.mailApi, "setFlags").mockResolvedValue(undefined);
    for (const starred of [true, false, true]) {
      box.enqueue({ kind: "flags", accountId: "alpha", payload: { folder_path: "INBOX", uidvalidity: 1, uid: 7, unread: false, starred } });
    }
    box.startOutbox(vi.fn());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(flags).toHaveBeenCalledTimes(1);
    expect(flags.mock.calls[0][1].starred).toBe(true);
  });

  it("enfile une opération, la persiste et l'envoie au rejeu", async () => {
    const outbox = await fresh();
    const move = vi.spyOn(outbox.mailApi, "move").mockResolvedValue(undefined);

    outbox.startOutbox(vi.fn());
    outbox.enqueue(MOVE);

    expect(outbox.pendingCount()).toBe(1);
    expect(stored()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(move).toHaveBeenCalledWith("alpha", MOVE.payload);
    expect(outbox.pendingCount()).toBe(0);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("ne duplique pas une opération identique déjà en attente", async () => {
    const outbox = await fresh();
    vi.spyOn(outbox.mailApi, "move").mockResolvedValue(undefined);

    outbox.enqueue(MOVE);
    outbox.enqueue(MOVE);
    outbox.enqueue({ ...MOVE, payload: { ...MOVE.payload, uid: 8 } });

    expect(outbox.pendingCount()).toBe(2);
    expect(stored()).toHaveLength(2);
  });

  it("relit la file au rechargement et la rejoue", async () => {
    const first = await fresh();
    vi.spyOn(first.mailApi, "move").mockResolvedValue(undefined);
    first.enqueue(MOVE);
    expect(stored()).toHaveLength(1);

    vi.resetModules();
    const api = await import("@/lib/api");
    const outbox = await import("@/lib/outbox");
    const move = vi.spyOn(api.mailApi, "move").mockResolvedValue(undefined);

    expect(outbox.pendingCount()).toBe(1);
    outbox.startOutbox(vi.fn());
    await vi.advanceTimersByTimeAsync(60_000);

    expect(move).toHaveBeenCalledWith("alpha", MOVE.payload);
    expect(outbox.pendingCount()).toBe(0);
  });

  it("ne collisionne pas les IDs après rechargement et conserve les deux opérations", async () => {
    const first = await fresh();
    first.enqueue(MOVE);
    expect(stored()).toHaveLength(1);

    vi.resetModules();
    const api = await import("@/lib/api");
    const outbox = await import("@/lib/outbox");
    const SECOND = { ...MOVE, payload: { ...MOVE.payload, uid: 99 } };
    // La 1re échoue (réseau), la 2e réussit : si leurs IDs entraient en collision,
    // le succès de la 2e supprimerait aussi la 1re.
    const move = vi
      .spyOn(api.mailApi, "move")
      .mockRejectedValueOnce(new api.ApiError("hors-ligne", "network", 0))
      .mockResolvedValueOnce(undefined);

    outbox.startOutbox(vi.fn());
    outbox.enqueue(SECOND);
    expect(outbox.pendingCount()).toBe(2);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(move).toHaveBeenCalledTimes(2);
    expect(outbox.pendingCount()).toBe(1);
    expect(stored()).toHaveLength(1);
  });
});

describe("outbox · rejeu", () => {
  it("réessaie en backoff exponentiel puis réussit, sans jamais rendre l'opération", async () => {
    const outbox = await fresh();
    const move = vi
      .spyOn(outbox.mailApi, "move")
      .mockRejectedValueOnce(new outbox.ApiError("réseau", "network", 0))
      .mockRejectedValueOnce(new outbox.ApiError("réseau", "network", 0))
      .mockResolvedValue(undefined);
    const onDone = vi.fn();

    outbox.startOutbox(onDone);
    outbox.enqueue(MOVE);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(move).toHaveBeenCalledTimes(1);
    expect(outbox.pendingCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(move).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(move).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(move).toHaveBeenCalledTimes(3);
    expect(outbox.pendingCount()).toBe(0);
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: "move" }), "sent");
  });

  it("conserve les pannes réseau prolongées et court-circuite le délai au retour réseau", async () => {
    const outbox = await fresh();
    const move = vi.spyOn(outbox.mailApi, "move").mockRejectedValue(new outbox.ApiError("muet", "network", 0));
    const stop = outbox.startOutbox(vi.fn());
    outbox.enqueue(MOVE);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(move.mock.calls.length).toBeGreaterThan(20);
    expect(stored()).toHaveLength(1);
    move.mockResolvedValue(undefined);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(1);
    expect(stored()).toHaveLength(0);
    stop();
  });

  it("filtre par propriétaire au redémarrage avant tout envoi", async () => {
    const initial = await fresh();
    initial.enqueue(MOVE, "ancien");
    initial.enqueue({ ...MOVE, accountId: "beta" }, "inchangé");
    vi.resetModules();
    const api = await import("@/lib/api");
    const box = await import("@/lib/outbox");
    const move = vi.spyOn(api.mailApi, "move").mockResolvedValue(undefined);
    box.reconcileOutbox(new Map([["alpha", "nouveau"], ["beta", "inchangé"]]));
    const stop = box.startOutbox(vi.fn());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(move.mock.calls).toEqual([["beta", MOVE.payload]]);
    stop();
  });

  it("abandonne après le plafond de tentatives hors panne réseau", async () => {
    const outbox = await fresh();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const move = vi
      .spyOn(outbox.mailApi, "move")
      .mockRejectedValue(new outbox.ApiError("erreur interne", "config", 500));
    const onDone = vi.fn();

    outbox.startOutbox(onDone);
    outbox.enqueue(MOVE);
    for (let round = 0; round < 25; round += 1) {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    }

    expect(outbox.pendingCount()).toBe(0);
    expect(move.mock.calls.length).toBeGreaterThanOrEqual(19);
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: "move" }), "dropped");
  });

  it("abandonne tout de suite un refus définitif", async () => {
    const outbox = await fresh();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const move = vi
      .spyOn(outbox.mailApi, "move")
      .mockRejectedValue(new outbox.ApiError("message introuvable", "imap", 404));
    const onDone = vi.fn();

    outbox.startOutbox(onDone);
    outbox.enqueue(MOVE);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(move).toHaveBeenCalledTimes(1);
    expect(outbox.pendingCount()).toBe(0);
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: "move" }), "dropped");
  });

  it("n'envoie rien sans processeur démarré", async () => {
    const outbox = await fresh();
    const flags = vi.spyOn(outbox.mailApi, "setFlags").mockResolvedValue(undefined);

    outbox.enqueue({ kind: "flags", accountId: "alpha", payload: { folder_path: "INBOX", uidvalidity: 1, uid: 3, unread: false, starred: true } });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(flags).not.toHaveBeenCalled();
    expect(outbox.pendingCount()).toBe(1);
  });

  it("cesse de programmer après l'arrêt du processeur", async () => {
    const outbox = await fresh();
    const move = vi
      .spyOn(outbox.mailApi, "move")
      .mockRejectedValue(new outbox.ApiError("muet", "network", 0));

    const stop = outbox.startOutbox(vi.fn());
    outbox.enqueue(MOVE);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(move).not.toHaveBeenCalled();
  });
});

describe("outbox · abonnement du compteur", () => {
  it("notifie à l'ajout puis à l'envoi réussi", async () => {
    const outbox = await fresh();
    vi.spyOn(outbox.mailApi, "move").mockResolvedValue(undefined);
    const seen: number[] = [];
    const stop = outbox.subscribeOutbox(() => seen.push(outbox.pendingCount()));

    outbox.enqueue(MOVE);
    expect(seen).toEqual([1]);

    outbox.startOutbox(vi.fn());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen).toEqual([1, 0]);

    stop();
  });

  it("notifie à l'abandon d'un refus définitif et au vidage de la file", async () => {
    const outbox = await fresh();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(outbox.mailApi, "move").mockRejectedValue(
      new outbox.ApiError("message introuvable", "imap", 404),
    );
    const seen: number[] = [];
    outbox.subscribeOutbox(() => seen.push(outbox.pendingCount()));

    outbox.enqueue(MOVE);
    outbox.startOutbox(vi.fn());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen).toEqual([1, 0]);

    outbox.enqueue({ ...MOVE, payload: { ...MOVE.payload, uid: 9 } });
    outbox.discardOutbox();
    expect(seen).toEqual([1, 0, 1, 0]);
  });

  it("cesse de notifier après désabonnement", async () => {
    const outbox = await fresh();
    const counter = vi.fn();
    const stop = outbox.subscribeOutbox(counter);
    stop();

    outbox.enqueue(MOVE);
    outbox.discardOutbox();

    expect(counter).not.toHaveBeenCalled();
  });

  it("rejoue les drapeaux avant le déplacement du même message, y compris après un nouvel échec", async () => {
    const box = await fresh();
    const flags = vi.spyOn(box.mailApi, "bulkFlags").mockRejectedValueOnce(new Error("coupure"))
      .mockResolvedValue(undefined);
    const move = vi.spyOn(box.mailApi, "move").mockResolvedValue(undefined);
    box.startOutbox(vi.fn());
    box.enqueue({
      kind: "bulkFlags", accountId: "alpha",
      payload: { folder_path: "INBOX", uidvalidity: 1, uids: [7, 8], unread: false, starred: true },
    });
    expect(await box.sendOrQueue(MOVE, box.outboxGeneration())).toBe("queued");
    await vi.advanceTimersByTimeAsync(1000);
    expect(move).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(flags).toHaveBeenCalledTimes(2);
    expect(move).toHaveBeenCalledOnce();
    expect(box.pendingCount()).toBe(0);
  });

  it("une action groupée supplante une ancienne étoile et uniquement les UID communs aux lots", async () => {
    const box = await fresh();
    const body = { folder_path: "INBOX", uidvalidity: 42, unread: false, starred: false };
    const single = vi.spyOn(box.mailApi, "setFlags").mockResolvedValue(undefined);
    const bulk = vi.spyOn(box.mailApi, "bulkFlags").mockRejectedValueOnce(new Error("coupure"))
      .mockResolvedValue(undefined);
    box.startOutbox(vi.fn());
    box.enqueue({ kind: "flags", accountId: "alpha", payload: { ...body, uid: 1 } });
    box.enqueue({ kind: "bulkFlags", accountId: "alpha", payload: { ...body, uids: [2, 3] } });
    await box.sendOrQueue({
      kind: "bulkFlags", accountId: "alpha", payload: { ...body, uids: [1, 2], starred: true },
    }, box.outboxGeneration());
    expect(box.pendingFlagsOf("alpha", "INBOX", 2, 43)).toBeNull();
    expect(box.pendingFlagsOf("alpha", "INBOX", 2, 42)?.starred).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(single).not.toHaveBeenCalled();
    expect(bulk.mock.calls.map(([, p]) => [p.uids, p.starred])).toEqual([[[3], false], [[1, 2], true], [[3], false]]);
    expect(box.pendingCount()).toBe(0);
  });

  it("pendingFlagsOf retrouve les drapeaux en file (simple et groupé) en prenant le dernier", async () => {
    const outbox = await fresh();
    expect(outbox.pendingFlagsOf("alpha", "INBOX", 7)).toBeNull();
    outbox.enqueue({
      kind: "bulkFlags",
      accountId: "alpha",
      payload: { folder_path: "INBOX", uids: [7, 8], unread: false, starred: false },
    });
    expect(outbox.pendingFlagsOf("alpha", "INBOX", 7)).toEqual({ unread: false, starred: false });
    expect(outbox.pendingFlagsOf("alpha", "INBOX", 8)).toEqual({ unread: false, starred: false });
    expect(outbox.pendingFlagsOf("alpha", "INBOX", 9)).toBeNull();
    outbox.enqueue({
      kind: "flags",
      accountId: "alpha",
      payload: { folder_path: "INBOX", uid: 7, unread: true, starred: true },
    });
    expect(outbox.pendingFlagsOf("alpha", "INBOX", 7)).toEqual({ unread: true, starred: true });
    expect(outbox.pendingFlagsOf("alpha", "INBOX", 8)).toEqual({ unread: false, starred: false });
  });
});
