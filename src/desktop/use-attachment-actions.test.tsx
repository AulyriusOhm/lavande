import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useAttachmentActions } from "@/desktop/use-attachment-actions";
import { downloadAttachment, openAttachment } from "@/lib/attachments";
import type { Mail, MailAttachment } from "@/lib/mail";

vi.mock("@/lib/attachments", () => ({
  openAttachment: vi.fn(),
  downloadAttachment: vi.fn(),
}));

const FILE_A: MailAttachment = { name: "a.pdf", size: "1 o", bytes: 1, index: 0 };
const FILE_B: MailAttachment = { name: "b.pdf", size: "1 o", bytes: 1, index: 1 };

function mail(): Mail {
  return {
    id: "m1",
    account: "perso",
    folder: "inbox",
    name: "Alice",
    email: "alice@exemple.fr",
    subject: "Sujet",
    preview: "Aperçu",
    body: ["Corps"],
    time: "10:00",
    unread: false,
    starred: false,
    pgp: "none",
    tone: 0,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.mocked(downloadAttachment).mockReset();
  vi.mocked(openAttachment).mockReset();
});

describe("useAttachmentActions", () => {
  it("suit chaque fichier séparément et ignore la fin d'un téléchargement dépassé", async () => {
    const target = mail();
    const first = deferred<{ message: string; path: string | null }>();
    const second = deferred<{ message: string; path: string | null }>();
    vi.mocked(downloadAttachment)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { result } = renderHook(() => useAttachmentActions());
    const firstResult = vi.fn();
    const secondResult = vi.fn();

    let runFirst!: Promise<void>;
    let runSecond!: Promise<void>;
    act(() => {
      runFirst = result.current.download(target, FILE_A, { onResult: firstResult });
      runSecond = result.current.download(target, FILE_B, { onResult: secondResult });
    });

    expect(result.current.isBusy(target, FILE_A)).toBe(true);
    expect(result.current.isBusy(target, FILE_B)).toBe(true);

    await act(async () => {
      first.resolve({ message: "A terminé", path: "/tmp/a.pdf" });
      await runFirst;
    });
    expect(result.current.isBusy(target, FILE_A)).toBe(false);
    expect(result.current.isBusy(target, FILE_B)).toBe(true);
    expect(firstResult).not.toHaveBeenCalled();

    await act(async () => {
      second.resolve({ message: "B terminé", path: "/tmp/b.pdf" });
      await runSecond;
    });
    expect(result.current.isBusy(target, FILE_B)).toBe(false);
    expect(secondResult).toHaveBeenCalledWith({ message: "B terminé", path: "/tmp/b.pdf" });
  });

  it("ouvre une pièce jointe avec sa propre clé d'occupation", async () => {
    const target = mail();
    const pending = deferred<{ message: string; path: string | null }>();
    vi.mocked(openAttachment).mockReturnValueOnce(pending.promise);
    const onResult = vi.fn();

    const { result } = renderHook(() => useAttachmentActions());
    let run!: Promise<void>;
    act(() => {
      run = result.current.open(target, FILE_A, { onResult });
    });

    expect(result.current.isBusy(target, FILE_A)).toBe(true);
    expect(result.current.isBusy(target, FILE_B)).toBe(false);

    await act(async () => {
      pending.resolve({ message: "Ouverture de « a.pdf »", path: null });
      await run;
    });
    expect(result.current.isBusy(target, FILE_A)).toBe(false);
    expect(onResult).toHaveBeenCalledWith({ message: "Ouverture de « a.pdf »", path: null });
  });
});
