import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNTS } from "@/lib/accounts";
import { mailApi, type ApiMessage, type ApiThread } from "@/lib/api";
import * as llm from "@/lib/llm";
import { messageToMail, type FolderRecord } from "@/lib/mail-backend";
import { PlanningContext, type PlanningValue } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { MailStoreContext, type MailStoreValue } from "@/lib/store";
import { clearTaskReplyLlmCache } from "@/lib/task-reply-updates";
import type { Task } from "@/lib/tasks";
import { useTaskReplyUpdates } from "@/lib/use-task-reply-updates";

const folders: FolderRecord[] = [
  { accountId: "pro", name: "Réception", path: "INBOX", role: "inbox" },
  { accountId: "pro", name: "Envoyés", path: "Envoyés", role: "sent" },
];

function message(uid: number, overrides: Partial<ApiMessage> = {}): ApiMessage {
  return {
    account_id: "pro", folder_path: "INBOX", uid, uidvalidity: 1, thread_id: "fil",
    message_id: `<${uid}@test.fr>`, in_reply_to: null, references: [],
    from: { name: "Camille", email: "camille@test.fr" }, to: [], cc: [],
    subject: "Devis", date: new Date(uid * 1000).toISOString(),
    flags: { unread: false, starred: false, answered: false }, size: 12, pgp: "none",
    preview: `Message ${uid}`, body_text: null, body_html: null, attachments: [],
    ...overrides,
  };
}

function thread(...messages: ApiMessage[]): ApiThread {
  const primary = messages[messages.length - 1];
  return {
    id: primary.thread_id, account_id: primary.account_id, messages, primary,
    count: messages.length, unread: 0, starred: false, encrypted: 0, attachments: 0,
    participants: [], subject: primary.subject, preview: primary.preview,
  };
}

function task(uid: number): Task {
  return {
    id: `task-${uid}`, mailId: `pro:INBOX:${uid}`, title: "Devis", state: "waiting",
    meta: "", due: "", dueTone: "none",
  };
}

function setup(tasks: Task[], value: Partial<MailStoreValue> = {}) {
  const setTasks = vi.fn();
  let store: Partial<MailStoreValue> = {
    mode: "api", accounts: ACCOUNTS, mailAccounts: ACCOUNTS, mails: [], receptionMails: [],
    folderStructure: [...folders], ...value,
  };
  const planning: Partial<PlanningValue> = { tasks, setTasks };
  const hook = renderHook(() => useTaskReplyUpdates(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <PrefsProvider>
        <PlanningContext.Provider value={planning as PlanningValue}>
          <MailStoreContext.Provider value={store as MailStoreValue}>{children}</MailStoreContext.Provider>
        </PlanningContext.Provider>
      </PrefsProvider>
    ),
  });
  const refresh = (patch: Partial<MailStoreValue> = {}) => {
    store = { ...store, receptionMails: [], ...patch };
    hook.rerender();
  };
  return { ...hook, refresh, setTasks };
}

const flush = (ms = 500) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(mailApi, "message").mockRejectedValue(new Error("Corps non autorisé"));
  vi.spyOn(mailApi, "messageHeader").mockImplementation(async (_account, _folder, uid) => message(uid));
  vi.spyOn(mailApi, "thread").mockResolvedValue(thread(message(1)));
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.removeItem("lavande.prefs");
  clearTaskReplyLlmCache();
});

describe("useTaskReplyUpdates", () => {
  it("demande au démon uniquement les en-têtes pour retrouver le fil d'une tâche", async () => {
    vi.mocked(mailApi.messageHeader).mockRestore();
    const fetch = vi.fn(async (_input: RequestInfo | URL) => Response.json(message(1)));
    vi.stubGlobal("fetch", fetch);
    await mailApi.messageHeader("pro", "Clients/Devis", 1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toContain("/accounts/pro/folders/Clients%2FDevis/messages/1?fetch_body=false");
  });

  it("charge le fil même si l'origine est visible et mutualise les tâches, messages et sent_reply", async () => {
    const origin = message(1);
    const second = message(2);
    const sent = message(3, { folder_path: "Envoyés" });
    vi.mocked(mailApi.thread).mockResolvedValue({ ...thread(origin, second), sent_reply: sent });
    const tasks = [task(1), { ...task(1), id: "autre" }, task(2)];
    const mails = [messageToMail(origin, folders), messageToMail(second, folders)];
    const { result, rerender, setTasks } = setup(tasks, { mails, receptionMails: mails });
    await flush();
    rerender();
    await flush();
    expect(mailApi.messageHeader).not.toHaveBeenCalled();
    expect(mailApi.message).not.toHaveBeenCalled();
    expect(mailApi.thread).toHaveBeenCalledExactlyOnceWith("pro", "fil");
    expect(result.current.mailIndex.size).toBe(3);
    expect(result.current.updatesList).toHaveLength(3);
    expect(result.current.updatesList.every((u) => u.replyId === "pro:Envoyés:3" && u.kind === "self")).toBe(true);
    expect(setTasks).not.toHaveBeenCalled();
  });

  it("rafraîchit un fil hors page sans relire le corps et remplace son ancien instantané", async () => {
    const origin = message(1);
    const { result, refresh, setTasks } = setup([{ ...task(1), mailReplyAck: "pro:INBOX:2" }]);
    await flush();
    expect(result.current.updatesList).toEqual([]);
    vi.mocked(mailApi.thread).mockResolvedValue(thread(origin, message(2), message(3)));
    refresh();
    await flush(60_000);
    expect(result.current.updatesList.map((update) => update.replyId)).toEqual(["pro:INBOX:3"]);
    vi.mocked(mailApi.thread).mockResolvedValue(thread(origin, message(2)));
    refresh();
    await flush(60_000);
    expect(result.current.updatesList).toEqual([]);
    expect(result.current.mailIndex.has("pro:INBOX:3")).toBe(false);
    expect(mailApi.messageHeader).toHaveBeenCalledExactlyOnceWith("pro", "INBOX", 1);
    expect(mailApi.message).not.toHaveBeenCalled();
    expect(mailApi.thread).toHaveBeenCalledTimes(3);
    expect(setTasks).not.toHaveBeenCalled();
  });

  it("ne bloque pas au huitième mail, réessaie les erreurs et ignore les liens invalides ou hors périmètre", async () => {
    vi.mocked(mailApi.messageHeader).mockRejectedValueOnce(new Error("hors ligne"));
    vi.mocked(mailApi.thread).mockResolvedValue(thread(message(20)));
    const tasks = Array.from({ length: 10 }, (_, i) => task(i + 1));
    const { result, refresh } = setup([
      ...tasks, { ...task(1), id: "bis" }, { ...task(11), state: "done" },
      { ...task(12), mailId: "pro:INBOX:12x" }, { ...task(13), mailId: "absent:INBOX:13" },
    ]);
    await flush();
    expect(mailApi.messageHeader).toHaveBeenCalledTimes(8);
    expect(result.current.updatesList).toHaveLength(7);
    refresh();
    await flush(1000);
    expect(mailApi.messageHeader).toHaveBeenCalledTimes(10);
    expect(mailApi.thread).toHaveBeenCalledTimes(1);
    expect(result.current.updatesList).toHaveLength(9);
    refresh();
    await flush(61_000);
    expect(mailApi.messageHeader).toHaveBeenCalledTimes(11);
    expect(result.current.updatesList).toHaveLength(11);
    refresh({ mailAccounts: [] });
    await flush();
    expect(result.current.mailIndex.size).toBe(0);
    expect(mailApi.thread).toHaveBeenCalledTimes(2);
  });

  it("mutualise les écrans, limite les révisions et affiche immédiatement une réponse visible", async () => {
    const shared = { folderStructure: [...folders], receptionMails: [] };
    const inbox = setup([task(1)], shared);
    const planning = setup([task(1)], shared);
    await flush();
    expect(mailApi.messageHeader).toHaveBeenCalledTimes(1);
    expect(mailApi.thread).toHaveBeenCalledTimes(1);
    vi.mocked(mailApi.thread).mockResolvedValue(thread(message(1), message(2), message(3)));
    for (let i = 0; i < 6; i++) {
      const flags = { unread: false, starred: i % 2 === 0, answered: false };
      const receptionMails = [messageToMail(message(2, { flags }), folders)];
      inbox.refresh({ receptionMails });
      planning.refresh({ receptionMails });
      await flush(1000);
    }
    expect(mailApi.thread).toHaveBeenCalledTimes(1);
    expect(planning.result.current.updatesList[0]?.replyId).toBe("pro:INBOX:2");
    const reply = messageToMail(message(2), folders);
    expect(inbox.result.current.taskForMail(reply, { messages: [reply] })?.id).toBe("task-1");
    await flush(60_000);
    for (const screen of [inbox, planning]) {
      expect(screen.result.current.updatesList[0]?.replyId).toBe("pro:INBOX:3");
      expect(screen.setTasks).not.toHaveBeenCalled();
    }
    await flush(120_000);
    expect(mailApi.thread).toHaveBeenCalledTimes(2);
    expect(mailApi.messageHeader).toHaveBeenCalledTimes(1);
  });

  it.each([
    "autorisé", "sans consentement", "tâches IA désactivées", "compte exclu", "dossier exclu",
    "réponse chiffrée", "réponse déchiffrée", "origine chiffrée", "hors fenêtre", "lecture seule",
    "aucun dossier IA", "dossier fusionné restrictif", "dossier masqué",
  ])("garde la suggestion locale et contrôle l'envoi au LLM : %s", async (scenario) => {
    localStorage.setItem("lavande.prefs", JSON.stringify({
      llm: { endpoint: "https://llm.test/v1", apiKey: "test", model: "test" },
      summary: { enabled: true, llmConsent: scenario !== "sans consentement" },
      hiddenFolders: scenario === "dossier masqué" ? { pro: ["INBOX"] } : {},
      mergedFolders: scenario === "dossier fusionné restrictif"
        ? { pro: { enabled: true, folders: ["Envoyés"] } } : {},
      aiTasks: {
        enabled: scenario !== "tâches IA désactivées",
        excludedAccounts: scenario === "compte exclu" ? ["pro"] : [],
      },
    }));
    const chat = vi.spyOn(llm, "llmChat").mockResolvedValue('{"recommendedState":"done","reason":"Terminé"}');
    const origin = message(1, { pgp: scenario === "origine chiffrée" ? "encrypted" : "none" });
    const reply = message(2, {
      date: new Date(scenario === "hors fenêtre" ? 2000 : Date.now()).toISOString(),
      folder_path: scenario === "dossier exclu" ? "Envoyés" : "INBOX",
      pgp: scenario === "réponse chiffrée" ? "encrypted" : "none",
      pgp_detail: scenario === "réponse déchiffrée"
        ? { decrypted: true, verified: null, signer: null, error: null } : null,
    });
    vi.mocked(mailApi.thread).mockResolvedValue(thread(origin, reply));
    const { result, setTasks } = setup([task(1)], {
      mails: [messageToMail(origin, folders)], readOnly: scenario === "lecture seule",
      mailAccounts: scenario === "aucun dossier IA"
        ? ACCOUNTS.map((account) => ({ ...account, aiFolders: [] })) : ACCOUNTS,
    });
    await flush();
    expect(result.current.updatesList).toHaveLength(1);
    expect(result.current.updatesList[0].replyPreview).toBe("Message 2");
    expect(chat).toHaveBeenCalledTimes(scenario === "autorisé" ? 1 : 0);
    expect(result.current.updatesList[0].aiRefined).toBe(scenario === "autorisé");
    expect(setTasks).not.toHaveBeenCalled();
  });

  it("écarte une ancienne réponse réseau terminée après une révision plus récente", async () => {
    let finish!: (value: ApiThread) => void;
    vi.mocked(mailApi.thread).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue(thread(message(1), message(3)));
    const { result, refresh } = setup([task(1)], { mails: [messageToMail(message(1), folders)] });
    await flush();
    refresh();
    await flush(60_000);
    await act(async () => { finish(thread(message(1), message(2))); });
    expect(result.current.updatesList.map((u) => u.replyId)).toEqual(["pro:INBOX:3"]);
    expect(result.current.mailIndex.has("pro:INBOX:2")).toBe(false);
  });
});
