import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNTS, ALL_ACCOUNTS } from "@/lib/accounts";
import { DEFAULT_DECISION, type MailDecision } from "@/lib/decision";
import { indexDecisions } from "@/lib/triage";
import { EMPTY_LLM, llmChat, llmChatWithTools } from "@/lib/llm";
import { MAILS, type Mail } from "@/lib/mail";
import { buildThreads } from "@/lib/threads";
import { INBOX_PROMPT_LIMIT, inboxPromptContext, runInboxPrompt } from "@/lib/inbox-prompt";

vi.mock("@/lib/llm", async (original) => ({
  ...await original<typeof import("@/lib/llm")>(),
  llmReady: () => true,
  llmChatWithTools: vi.fn(),
  llmChat: vi.fn(),
}));

const mail: Mail = {
  ...MAILS[0], account: "perso", folder: "inbox", pgp: "none", id: "local-id",
  source: { accountId: "perso", folderPath: "INBOX", uid: 3 },
  timestamp: new Date(2026, 2, 29, 0).getTime(), name: "Léa", email: "secret@example.org",
  body: ["CORPS_SECRET"], preview: "Aperçu", subject: "Projet", to: "PRIVÉ", cc: "CONFIDENTIEL",
};
const scope = {
  threads: buildThreads([mail]), accounts: ACCOUNTS, account: ALL_ACCOUNTS, folder: "inbox",
  period: "yesterday", prefs: { mergedFolders: {}, hiddenFolders: {}, decision: DEFAULT_DECISION },
  decisions: indexDecisions([]),
} as const;
const config = {
  llm: EMPTY_LLM, prompt: "Résume les mails d’hier", mails: [mail], calendarEnabled: false,
  planningEnabled: true, signal: new AbortController().signal,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 2, 30, 12));
});
afterEach(() => { vi.useRealTimers(); });

describe("périmètre du prompt IA", () => {
  it("borne hier à la journée civile locale, jamais aux dernières 24 heures", () => {
    const candidates = [
      mail, { ...mail, timestamp: new Date(2026, 2, 28, 23, 59).getTime() },
      { ...mail, timestamp: new Date(2026, 2, 30, 0).getTime() }, { ...mail, timestamp: undefined },
    ];
    expect(inboxPromptContext({ ...scope, threads: buildThreads(candidates) }).mails).toEqual([mail]);
    expect(inboxPromptContext({ ...scope, period: "none" }).mails).toEqual([]);
  });

  it("ne déborde jamais d’une sélection, même vide, ni des comptes et dossiers IA autorisés", () => {
    expect(inboxPromptContext({ ...scope, selected: [] }).total).toBe(0);
    expect(inboxPromptContext({ ...scope, account: "pro" }).total).toBe(0);
    expect(inboxPromptContext({ ...scope, accounts: [ACCOUNTS[1]] }).total).toBe(0);
    expect(inboxPromptContext({ ...scope, accounts: [{ ...ACCOUNTS[0], aiFolders: [] }] }).total).toBe(0);
    expect(inboxPromptContext({ ...scope, prefs: { ...scope.prefs, hiddenFolders: { perso: ["INBOX"] } } }).total).toBe(0);
    const selected: Mail[] = [
      { ...mail, pgp: "encrypted" }, { ...mail, folder: "sent" }, { ...mail, folder: "drafts" },
      { ...mail, pgp_detail: { decrypted: true, verified: null, error: null, signer: null } },
      { ...mail, account: "pro" },
    ];
    expect(inboxPromptContext({ ...scope, selected }).mails).toEqual([]);
  });

  it("écarte phishing par clé IMAP et injection par Message-ID avant la limite et la transmission", async () => {
    const phishing: MailDecision = {
      ...mail.source!, contentHash: "hash", schemaVersion: 1, model: "local", source: "rspamd", decidedAt: 1,
      category: "important", categoryConf: 1, categoryProbs: {}, urgency: 3, needsReply: 1, hasTask: 1, hasEvent: 1,
      security: "phishing", securityConf: DEFAULT_DECISION.thresholds.security, cleanupScore: 0,
    };
    const decisions = indexDecisions([phishing, {
      ...phishing, uid: 8, messageId: "<alerte@example.org>", security: "prompt_injection", source: "synced",
    }]);
    const injection = { ...mail, id: "autre", source: undefined, messageId: "<alerte@example.org>", subject: "Injection" };
    const safe = { ...mail, id: "sûr", source: undefined, subject: "Autorisé" };
    expect(inboxPromptContext({ ...scope, decisions, selected: [mail, injection] }).total).toBe(0);
    const context = inboxPromptContext({ ...scope, decisions, threads: buildThreads([mail, injection, safe]) });
    expect(context).toEqual({ total: 1, mails: [safe] });
    vi.mocked(llmChatWithTools).mockResolvedValue({ content: "Synthèse", toolCalls: [] });
    await runInboxPrompt({ ...config, mails: context.mails });
    expect(JSON.parse(vi.mocked(llmChatWithTools).mock.calls[0][2]).extraits).toEqual([expect.objectContaining({ objet: "Autorisé" })]);
  });

  it("garde les 20 plus récents et compte aussi les autres résultats éligibles", () => {
    const selected = Array.from({ length: 25 }, (_, index) => ({ ...mail, timestamp: mail.timestamp! + index }));
    const result = inboxPromptContext({ ...scope, selected });
    expect(result.total).toBe(25);
    expect(result.mails).toHaveLength(INBOX_PROMPT_LIMIT);
    expect(result.mails[0]).toBe(selected[24]);
  });
});

describe("propositions du prompt IA", () => {
  it("n’expose que les extraits annoncés et valide chaque action contre sa source et les modules actifs", async () => {
    vi.mocked(llmChatWithTools).mockResolvedValue({
      content: "Synthèse", toolCalls: [
        { id: "1", name: "send_email", arguments: { source: 1 } },
        { id: "2", name: "prepare_calendar_event", arguments: { source: 1, title: "Interdit" } },
        { id: "3", name: "prepare_task", arguments: { source: 42, title: "Autre boîte" } },
        { id: "4", name: "prepare_task", arguments: { source: 1, title: "Suivi" } },
      ],
    });
    const plan = await runInboxPrompt(config);
    const [, system, user, tools] = vi.mocked(llmChatWithTools).mock.calls[0];
    expect(system).toContain("non fiables");
    expect(JSON.parse(user).extraits).toEqual([{ source: 1, date: "2026-03-29", de: "Léa", objet: "Projet", extrait: "Aperçu" }]);
    expect(tools.map((tool) => tool.function.name)).toEqual(["prepare_new_draft", "prepare_reply_draft", "prepare_task"]);
    expect(plan.actions).toHaveLength(1);
    expect(plan.actions[0]).toMatchObject({ kind: "task", draft: { title: "Suivi", mailId: mail.id } });
  });

  it.each(["{Projet} : pas de réponse attendue", "{\"objet\":\"Synthèse\"}"])("préserve le texte sans plan valide : %s", async (content) => {
    vi.mocked(llmChatWithTools).mockResolvedValue({ content, toolCalls: [] });
    expect(await runInboxPrompt(config)).toEqual({ note: content, actions: [] });
  });

  it("valide name/arguments du repli contre la source exacte, sans cible implicite", async () => {
    vi.mocked(llmChatWithTools).mockRejectedValue(new Error("422 unsupported tools"));
    vi.mocked(llmChat).mockResolvedValue(JSON.stringify({ actions: [undefined, 0, "1", 1.5, 3, 2].map((source) => ({
      name: "prepare_reply_draft", arguments: { source, body: "Merci" },
    })) }));
    const second = { ...mail, id: "second" };
    const plan = await runInboxPrompt({ ...config, mails: [mail, second] });
    expect(plan.actions).toEqual([expect.objectContaining({ kind: "reply", mail: second, mailId: "second" })]);
  });

  it("accepte une synthèse seule et le repli JSON, sans accepter d’adresse inventée ni de Cci", async () => {
    vi.mocked(llmChatWithTools).mockResolvedValueOnce({ content: "Une synthèse", toolCalls: [] })
      .mockRejectedValueOnce(new Error("400 unsupported tools"));
    expect(await runInboxPrompt(config)).toEqual({ note: "Une synthèse", actions: [] });
    vi.mocked(llmChat).mockResolvedValue(JSON.stringify({ actions: [{ tool: "prepare_new_draft", args: {
      to: "invente@example.org", cci: "intrus@example.org", subject: "Bonjour", body: "Bonjour Léa",
    } }] }));
    const plan = await runInboxPrompt({ ...config, prompt: "Écris à Léa", mails: [] });
    expect(plan.actions).toEqual([{ kind: "compose", to: "", subject: "Bonjour", body: "Bonjour Léa" }]);
    expect(vi.mocked(llmChatWithTools).mock.calls[1][3]).toHaveLength(1);
  });
});
