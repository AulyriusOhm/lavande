import { describe, expect, it, vi } from "vitest";
import type { Account } from "@/lib/accounts";
import { llmChat } from "@/lib/llm";
import type { Mail } from "@/lib/mail";
import {
  clearTaskReplyLlmCache,
  detectAllTaskReplyUpdates,
  findTaskForMail,
  parseTaskReplyLlmHint,
  suggestTaskReplyWithLlm,
  taskReplyHintKey,
  type TaskReplyLlmHint,
  type TaskReplyUpdate,
} from "@/lib/task-reply-updates";
import type { Task } from "@/lib/tasks";
import type { AccountTeamContext } from "@/lib/team";

vi.mock("@/lib/llm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/llm")>();
  return {
    ...actual,
    llmChat: vi.fn(async () => '{"recommendedState":"waiting","reason":"Attente retour."}'),
  };
});

const ACCOUNTS: Account[] = [
  {
    id: "pro",
    label: "Travail",
    email: "roman@grenoble.archi.fr",
    provider: "IMAP",
    color: "#7c5dfa",
    tone: 0,
    synced: "maintenant",
  },
];

const TEAM: Record<string, AccountTeamContext> = {
  pro: {
    identity: "Roman",
    role: "DSI",
    context: "",
    sharedMailbox: false,
    members: [
      { name: "Stéphane Martin", email: "stephane@grenoble.archi.fr", scope: "Support" },
    ],
  },
};

function makeMail(overrides: Partial<Mail>): Mail {
  return {
    id: "pro:INBOX:1",
    account: "pro",
    folder: "inbox",
    folderName: "Réception",
    threadId: "t-1",
    name: "Camille",
    email: "camille@client.fr",
    subject: "Imprimante salle B",
    preview: "L'imprimante ne répond plus.",
    body: ["Bonjour"],
    time: "09:00",
    timestamp: 1000,
    unread: false,
    starred: false,
    pgp: "none",
    tone: 0,
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task>): Task {
  return {
    id: "task-1",
    title: "Réparer imprimante salle B",
    meta: "mail · Travail",
    state: "todo",
    due: "aujourd'hui",
    dueTone: "soon",
    mailId: "pro:INBOX:1",
    ...overrides,
  };
}

describe("task-reply-updates", () => {
  it("détecte une réponse envoyée par l'utilisateur sur une tâche todo", () => {
    const origin = makeMail({ id: "pro:INBOX:1", timestamp: 1000 });
    const reply = makeMail({
      id: "pro:Sent:2",
      folder: "sent",
      name: "Roman",
      email: "roman@grenoble.archi.fr",
      preview: "C'est réparé !",
      timestamp: 2000,
      time: "10:15",
    });
    const updates = detectAllTaskReplyUpdates([makeTask({})], [origin, reply], {
      accounts: ACCOUNTS,
      teamContext: TEAM,
    });
    const upd = updates.get("task-1");
    expect(upd).toBeDefined();
    expect(upd?.kind).toBe("self");
    expect(upd?.badgeLabel).toBe("Tu as répondu");
    expect(upd?.suggestedStates).toEqual(["done", "waiting"]);
    expect(upd?.recommendedState).toBe("done");
    expect(upd?.suggestAssignee).toBeNull();
  });

  it("détecte une réponse d'un collègue et propose de lui assigner la tâche", () => {
    const origin = makeMail({ id: "pro:INBOX:1", timestamp: 1000 });
    const colleagueReply = makeMail({
      id: "pro:INBOX:2",
      name: "Stéphane Martin",
      email: "stephane@grenoble.archi.fr",
      preview: "J'ai remplacé le rouleau, tout fonctionne.",
      timestamp: 2000,
    });
    const updates = detectAllTaskReplyUpdates([makeTask({})], [origin, colleagueReply], {
      accounts: ACCOUNTS,
      teamContext: TEAM,
    });
    const upd = updates.get("task-1");
    expect(upd?.kind).toBe("colleague");
    expect(upd?.badgeLabel).toBe("Répondu par Stéphane");
    expect(upd?.suggestAssignee).toBe("Stéphane Martin");
  });

  it("détecte une réponse externe sur une tâche en attente et propose À faire / En cours", () => {
    const origin = makeMail({ id: "pro:INBOX:10", threadId: "t-wait", timestamp: 1000 });
    const reply = makeMail({
      id: "pro:INBOX:11",
      threadId: "t-wait",
      name: "Marc Delacroix",
      email: "marc@prestataire.fr",
      preview: "Voici ma clé SSH.",
      timestamp: 3000,
    });
    const updates = detectAllTaskReplyUpdates(
      [makeTask({ id: "t-wait", state: "waiting", mailId: "pro:INBOX:10" })],
      [origin, reply],
      { accounts: ACCOUNTS, teamContext: TEAM },
    );
    const upd = updates.get("t-wait");
    expect(upd?.kind).toBe("correspondent");
    expect(upd?.badgeLabel).toBe("Réponse de Marc");
    expect(upd?.suggestedStates).toEqual(["todo", "doing"]);
  });

  it("respecte mailReplyAck et réapparaît si une nouvelle réponse arrive ensuite", () => {
    const origin = makeMail({ id: "pro:INBOX:1", timestamp: 1000 });
    const reply1 = makeMail({
      id: "pro:Sent:2",
      folder: "sent",
      email: "roman@grenoble.archi.fr",
      timestamp: 2000,
    });
    const reply2 = makeMail({
      id: "pro:INBOX:3",
      name: "Camille",
      email: "camille@client.fr",
      timestamp: 3000,
    });

    const ackedTask = makeTask({ mailReplyAck: "pro:Sent:2" });
    expect(
      detectAllTaskReplyUpdates([ackedTask], [origin, reply1], {
        accounts: ACCOUNTS,
        teamContext: TEAM,
      }).size,
    ).toBe(0);

    const afterNewReply = detectAllTaskReplyUpdates([ackedTask], [origin, reply1, reply2], {
      accounts: ACCOUNTS,
      teamContext: TEAM,
    });
    expect(afterNewReply.get("task-1")?.replyId).toBe("pro:INBOX:3");
  });

  it("ne déduit aucune chronologie de l'ordre des pages, des copies ou des brouillons", () => {
    const origin = makeMail({ messageId: "<origin>" });
    const noise = [
      makeMail({ id: "equal" }),
      makeMail({ id: "before", timestamp: 999 }),
      makeMail({ id: "missing", timestamp: undefined }),
      makeMail({ id: "invalid", timestamp: NaN }),
      makeMail({ id: "draft", folder: "drafts", timestamp: 6000 }),
      makeMail({ id: "copy", messageId: "<origin>", timestamp: 7000 }),
      makeMail({ id: "other", account: "perso", timestamp: 8000 }),
    ];
    const ctx = { accounts: ACCOUNTS, teamContext: TEAM };
    const task = makeTask({});
    expect(detectAllTaskReplyUpdates([task], [...noise, origin], ctx).size).toBe(0);
    const reply = makeMail({ id: "latest", timestamp: 3000 });
    const older = makeMail({ id: "older", timestamp: 2000 });
    const page = [reply, ...noise, older, origin, reply];
    for (const mails of [page, [...page].reverse()]) {
      expect(detectAllTaskReplyUpdates([task], mails, ctx).get(task.id)?.replyId).toBe(reply.id);
    }
    expect(detectAllTaskReplyUpdates([task], [reply, { ...origin, timestamp: undefined }], ctx).size).toBe(0);
  });

  it("complète l'origine partielle et ne repropose ni une copie acquittée ni le repli IMAP", () => {
    const origin = makeMail({ answered: true });
    const partial = { ...origin, timestamp: undefined, threadId: undefined };
    const reply = makeMail({ id: "pro:INBOX:2", timestamp: 2000, messageId: "<reply>" });
    const copy = { ...reply, id: "pro:Archive:3", timestamp: 3000 };
    const ctx = { accounts: ACCOUNTS, teamContext: TEAM };
    expect(detectAllTaskReplyUpdates([makeTask({})], [partial, origin, reply], ctx).size).toBe(1);
    const task = makeTask({ mailReplyAck: reply.id });
    expect(detectAllTaskReplyUpdates([task], [origin, reply, copy], ctx).size).toBe(0);
    expect(detectAllTaskReplyUpdates([task], [origin], ctx).size).toBe(0);
    const newer = makeMail({ id: "pro:INBOX:4", timestamp: 4000 });
    expect(detectAllTaskReplyUpdates([task], [newer, origin, reply, copy], ctx).get(task.id)?.replyId).toBe(newer.id);
  });

  it("ignore les tâches déjà terminées et utilise le repli IMAP answered", () => {
    const origin = makeMail({ id: "pro:INBOX:1", answered: true, timestamp: 1000 });
    expect(
      detectAllTaskReplyUpdates([makeTask({ state: "done" })], [origin], {
        accounts: ACCOUNTS,
        teamContext: TEAM,
      }).size,
    ).toBe(0);

    const answeredOnly = detectAllTaskReplyUpdates([makeTask({ state: "todo" })], [origin], {
      accounts: ACCOUNTS,
      teamContext: TEAM,
    });
    expect(answeredOnly.get("task-1")?.replyId).toBe("answered:pro:INBOX:1");
  });

  it("met en avant le statut recommandé par le LLM en mode hybride sans décider seul", () => {
    const origin = makeMail({ id: "pro:INBOX:1", timestamp: 1000 });
    const reply = makeMail({
      id: "pro:Sent:2",
      folder: "sent",
      email: "roman@grenoble.archi.fr",
      preview: "Peux-tu m'envoyer le devis révisé ?",
      timestamp: 2000,
    });
    const hints = new Map<string, TaskReplyLlmHint>([
      [
        taskReplyHintKey("task-1", "pro:Sent:2", "doing"),
        { recommendedState: "waiting", reason: "Tu attends le devis révisé du prestataire." },
      ],
    ]);
    const updates = detectAllTaskReplyUpdates([makeTask({ state: "doing" })], [origin, reply], {
      accounts: ACCOUNTS,
      teamContext: TEAM,
      llmHints: hints,
    });
    const upd = updates.get("task-1");
    expect(upd?.aiRefined).toBe(true);
    expect(upd?.recommendedState).toBe("waiting");
    expect(upd?.suggestedStates[0]).toBe("waiting");
    expect(upd?.reason).toContain("devis révisé");
  });

  it("retrouve la tâche liée à n'importe quel message du fil et parse le JSON LLM", () => {
    const origin = makeMail({ id: "pro:INBOX:1" });
    const reply = makeMail({ id: "pro:Sent:2", folder: "sent" });
    const doneTask = makeTask({ id: "t-done", state: "done", mailId: "pro:INBOX:1" });
    const openTask = makeTask({ id: "t-open", state: "todo", mailId: "pro:INBOX:1" });
    expect(findTaskForMail([doneTask, openTask], reply, { messages: [origin, reply] })?.id).toBe(
      "t-open",
    );

    expect(
      parseTaskReplyLlmHint('{"recommendedState":"waiting","reason":"Attente retour client."}'),
    ).toEqual({
      recommendedState: "waiting",
      reason: "Attente retour client.",
    });
    expect(parseTaskReplyLlmHint('{"recommendedState":"invalid"}')).toBeNull();
  });
});

describe("cache des suggestions LLM", () => {
  const CONFIG = {
    endpoint: "https://llm.test/v1",
    apiKey: "sk-test",
    model: "modele-test",
    provider: "custom" as const,
  };

  const UPDATE: TaskReplyUpdate = {
    taskId: "task-cache",
    replyId: "reply-0",
    kind: "correspondent",
    actorLabel: "Camille",
    badgeLabel: "Nouvelle réponse",
    replyPreview: "Merci pour le devis.",
    suggestedStates: ["waiting"],
    recommendedState: "waiting",
    reason: "réponse reçue",
    aiRefined: false,
    suggestAssignee: null,
  };

  it("partage une analyse entre écrans et ne l'annule qu'au départ du dernier", async () => {
    clearTaskReplyLlmCache();
    const task = makeTask({ id: UPDATE.taskId });
    const inbox = new AbortController();
    const planning = new AbortController();
    vi.mocked(llmChat).mockClear();
    const first = suggestTaskReplyWithLlm(CONFIG, task, UPDATE, inbox.signal);
    const second = suggestTaskReplyWithLlm(CONFIG, task, UPDATE, planning.signal);
    expect(llmChat).toHaveBeenCalledTimes(1);
    inbox.abort();
    expect(vi.mocked(llmChat).mock.calls[0][3]?.aborted).toBe(false);
    expect(await first).toBeNull();
    expect((await second)?.recommendedState).toBe("waiting");
    const last = suggestTaskReplyWithLlm(CONFIG, task, { ...UPDATE, replyId: "next" }, planning.signal);
    planning.abort();
    expect(vi.mocked(llmChat).mock.calls[1][3]?.aborted).toBe(true);
    expect(await last).toBeNull();
  });

  it("borne le cache mémoire et évince la plus ancienne entrée", async () => {
    clearTaskReplyLlmCache();
    const task = makeTask({ id: "task-cache", state: "todo" });
    vi.mocked(llmChat).mockClear();

    for (let index = 0; index < 51; index += 1) {
      await suggestTaskReplyWithLlm(CONFIG, task, { ...UPDATE, replyId: `reply-${index}` });
    }
    expect(llmChat).toHaveBeenCalledTimes(51);

    vi.mocked(llmChat).mockClear();
    await suggestTaskReplyWithLlm(CONFIG, task, { ...UPDATE, replyId: "reply-50" });
    expect(llmChat).not.toHaveBeenCalled();

    await suggestTaskReplyWithLlm(CONFIG, task, { ...UPDATE, replyId: "reply-0" });
    expect(llmChat).toHaveBeenCalledTimes(1);
  });
});
