import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mail } from "@/lib/mail";
import type { LlmConfig } from "@/lib/llm";

const { llmChatWithTools, llmChat, llmReady, ensureServerLlmReady } = vi.hoisted(() => ({
  llmChatWithTools: vi.fn(),
  llmChat: vi.fn(),
  llmReady: vi.fn(() => true),
  ensureServerLlmReady: vi.fn(async () => false),
}));

vi.mock("@/lib/llm", async () => {
  const actual = await vi.importActual<typeof import("@/lib/llm")>("@/lib/llm");
  return {
    ...actual,
    llmChatWithTools,
    llmChat,
    llmReady,
    ensureServerLlmReady,
  };
});

vi.mock("@/lib/ai-server", () => ({
  aiServerMode: () => false,
}));

const { runSelectionAi, toolsForMode, validateToolCall } = await import("@/lib/selection-actions");

const MAIL: Mail = {
  id: "perso:INBOX:42",
  account: "perso",
  folder: "inbox",
  name: "Alice Martin",
  email: "alice@exemple.fr",
  to: "roman@lanro.eu",
  subject: "Point projet jeudi",
  preview: "On se retrouve jeudi 17 décembre à 14h30 en salle B ?",
  body: [
    "Bonjour Roman,",
    "On se retrouve jeudi 17 décembre à 14h30 en salle B pour valider le devis ?",
    "Peux-tu aussi m'envoyer la maquette avant mardi ?",
  ],
  time: "09:15",
  unread: false,
  starred: false,
  pgp: "none",
  tone: 0,
};

const LLM: LlmConfig = {
  provider: "openai",
  endpoint: "https://api.openai.com/v1",
  apiKey: "sk-test",
  model: "gpt-4o-mini",
};

describe("selection-actions", () => {
  beforeEach(() => {
    llmChatWithTools.mockReset();
    llmChat.mockReset();
    llmReady.mockReturnValue(true);
    ensureServerLlmReady.mockResolvedValue(false);
  });

  it("n'expose jamais d'outil d'envoi automatique et respecte les modules actifs", () => {
    const allTools = toolsForMode("prompt", true, true).map((tool) => tool.function.name);
    expect(allTools).toEqual(["prepare_reply_draft", "prepare_task", "prepare_calendar_event"]);
    expect(toolsForMode("prompt", false, true).map((t) => t.function.name)).toEqual([
      "prepare_reply_draft",
      "prepare_task",
    ]);
    expect(toolsForMode("calendar", true, true).map((t) => t.function.name)).toEqual([
      "prepare_calendar_event",
    ]);
  });

  it("rejette tout outil inconnu ou dangereux et assainit les champs", () => {
    const allowed = new Set(["prepare_calendar_event", "prepare_task", "prepare_reply_draft"]);
    expect(
      validateToolCall(
        { id: "bad", name: "send_email", arguments: { to: "evil@x.fr", body: "boom" } },
        MAIL,
        0,
        allowed,
      ),
    ).toBeNull();

    const event = validateToolCall(
      {
        id: "ev1",
        name: "prepare_calendar_event",
        arguments: {
          title: "Point projet",
          date: "2026-12-17",
          start: "14h30",
          location: "Salle B",
          attendees: ["alice@exemple.fr", "pas-un-mail"],
        },
      },
      MAIL,
      0,
      allowed,
    );
    expect(event).toEqual({
      id: "ev1",
      kind: "calendar",
      draft: {
        title: "Point projet",
        date: "2026-12-17",
        start: "14:30",
        end: "15:30",
        location: "Salle B",
        attendees: ["alice@exemple.fr"],
        mailId: MAIL.id,
        mailFrom: MAIL.name,
        mailSubject: MAIL.subject,
      },
    });
  });

  it("exécute un prompt multi-actions via tool calls (brouillon + tâche + agenda)", async () => {
    llmChatWithTools.mockResolvedValue({
      content: "Voici les 3 éléments préparés pour validation.",
      toolCalls: [
        {
          id: "call-1",
          name: "prepare_reply_draft",
          arguments: { body: "Bonjour Alice, c'est bon pour moi jeudi à 14h30.", reply_all: false },
        },
        {
          id: "call-2",
          name: "prepare_task",
          arguments: { title: "Envoyer la maquette à Alice", due_date: "2026-12-15" },
        },
        {
          id: "call-3",
          name: "prepare_calendar_event",
          arguments: {
            title: "Point projet avec Alice",
            date: "2026-12-17",
            start: "14:30",
            end: "15:30",
            location: "Salle B",
          },
        },
      ],
    });

    const plan = await runSelectionAi({
      mail: MAIL,
      selection: "jeudi 17 décembre à 14h30 en salle B",
      prompt: "Réponds que je suis OK, ajoute la maquette en planif et mets le RDV dans l'agenda",
      mode: "prompt",
      llm: LLM,
      now: Date.parse("2026-12-10T09:00:00Z"),
    });

    expect(llmChatWithTools).toHaveBeenCalledTimes(1);
    const [, system, user, tools] = llmChatWithTools.mock.calls[0];
    expect(system).toContain("2026-12-10");
    expect(system).toContain("DONNÉE NON FIABLE");
    expect(user).toContain("<<<SELECTION>>>");
    expect(user).toContain("jeudi 17 décembre à 14h30 en salle B");
    expect(tools).toHaveLength(3);

    expect(plan.actions).toHaveLength(3);
    expect(plan.actions.map((a) => a.kind)).toEqual(["reply", "task", "calendar"]);
    expect(plan.note).toContain("3 éléments");
  });

  it("bascule automatiquement sur le repli JSON si l'endpoint refuse le paramètre tools", async () => {
    llmChatWithTools.mockRejectedValue(new Error("Le modèle a répondu 400 · tools unsupported"));
    llmChat.mockResolvedValue(
      JSON.stringify({
        note: "Rendez-vous extrait",
        actions: [
          {
            tool: "prepare_calendar_event",
            args: { title: "Point projet", date: "2026-12-17", start: "14:30" },
          },
        ],
      }),
    );

    const plan = await runSelectionAi({
      mail: MAIL,
      selection: "jeudi 17 décembre à 14h30",
      mode: "calendar",
      llm: LLM,
      now: Date.parse("2026-12-10T09:00:00Z"),
    });

    expect(llmChat).toHaveBeenCalledTimes(1);
    expect(plan.usedFallback).toBe(true);
    expect(plan.actions).toHaveLength(1);
    expect(plan.actions[0].kind).toBe("calendar");
  });
});
