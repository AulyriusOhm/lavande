import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mail } from "@/lib/mail";
import { ThreadSummary } from "./thread-summary";

const state = vi.hoisted(() => ({
  chat: vi.fn(),
  fetch: vi.fn(),
  consent: true,
  folders: ["INBOX"],
  decisions: {} as Record<string, unknown>,
}));
vi.mock("@/lib/llm", () => ({ useLlmReady: () => true, llmChat: state.chat }));
vi.mock("@/lib/api", () => ({ mailApi: { message: state.fetch }, errorText: String }));
vi.mock("@/lib/prefs", () => ({
  usePrefs: () => ({
    summary: { enabled: true, llmConsent: state.consent },
    llm: {},
    decision: { thresholds: { security: 0.8 } },
  }),
}));
vi.mock("@/lib/store", () => ({
  useMailStore: () => ({
    mode: "api",
    readOnly: false,
    decisions: state.decisions,
    folderRecords: [],
    accountById: () => ({ id: "work", aiFolders: state.folders }),
  }),
}));

function message(uid: number, patch: Partial<Mail> = {}): Mail {
  return {
    id: `work:INBOX:${uid}`,
    account: "work",
    folder: "inbox",
    source: { accountId: "work", folderPath: "INBOX", uid },
    bodyFetched: true,
    name: "Julie",
    email: "julie@example.test",
    subject: "Projet",
    body: [`texte ${uid}`],
    time: "10:00",
    preview: "aperçu",
    unread: false,
    starred: false,
    pgp: "none",
    tone: 1,
    ...patch,
  };
}

beforeEach(() => {
  state.chat.mockReset().mockResolvedValue("Décision : reporter.");
  state.fetch.mockReset();
  state.consent = true;
  state.folders = ["INBOX"];
  state.decisions = {};
});

describe("Résumé de conversation", () => {
  it("ne transmet que les textes du périmètre et uniquement après un clic", async () => {
    const outside = message(3, { source: { accountId: "work", folderPath: "Hors périmètre", uid: 3 } });
    render(<ThreadSummary messages={[message(1), message(2), outside]} />);
    expect(state.chat).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Résumer le fil/ }));
    expect(await screen.findByText("Décision : reporter.")).toBeTruthy();
    expect(JSON.parse(state.chat.mock.calls[0]![2])).toEqual([
      { auteur: "Julie", texte: "texte 1" },
      { auteur: "Julie", texte: "texte 2" },
    ]);
  });

  it("refuse les fils protégés, sans consentement ou hors périmètre", () => {
    const { rerender } = render(<ThreadSummary messages={[message(1), message(2, { pgp: "encrypted" })]} />);
    expect(screen.queryByRole("button")).toBeNull();
    const messages = [message(1), message(2)];
    state.consent = false;
    rerender(<ThreadSummary messages={messages} />);
    expect(screen.queryByRole("button")).toBeNull();
    state.consent = true;
    state.decisions = { "work:INBOX:1": { security: "prompt_injection", securityConf: 1 } };
    rerender(<ThreadSummary messages={messages} />);
    expect(screen.queryByRole("button")).toBeNull();
    state.decisions = {};
    state.folders = [];
    rerender(<ThreadSummary messages={messages} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(state.fetch).not.toHaveBeenCalled();
    expect(state.chat).not.toHaveBeenCalled();
  });

  it("annule la requête quand on quitte le fil", async () => {
    state.chat.mockImplementation(() => new Promise(() => {}));
    const { unmount } = render(<ThreadSummary messages={[message(1), message(2)]} />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(state.chat).toHaveBeenCalledOnce());
    unmount();
    expect(state.chat.mock.calls[0]![3].aborted).toBe(true);
  });
});
