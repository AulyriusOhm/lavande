import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OUTBOX_STORAGE_KEY as STORAGE_KEY } from "@/lib/outbox";

const MOVE = {
  kind: "move",
  accountId: "alpha",
  payload: { from_path: "INBOX", uid: 7, to_path: "Archive" },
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
      box.enqueue({ kind: "flags", accountId: "alpha", payload: { folder_path: "INBOX", uid: 7, unread: false, starred } });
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

  it("abandonne après le plafond de tentatives", async () => {
    const outbox = await fresh();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const move = vi
      .spyOn(outbox.mailApi, "move")
      .mockRejectedValue(new outbox.ApiError("muet", "network", 0));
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

    outbox.enqueue({ kind: "flags", accountId: "alpha", payload: { folder_path: "INBOX", uid: 3, unread: false, starred: true } });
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
