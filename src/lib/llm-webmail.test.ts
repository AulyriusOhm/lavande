import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

/** Réponses du serveur, mutables : chaque test choisit la sienne. */
const server = vi.hoisted(() => ({
  webmail: true,
  aiChat: vi.fn(),
  llmConfig: vi.fn(),
  llmProbe: vi.fn(),
  llmModels: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      get webmail() {
        return server.webmail;
      },
      aiChat: server.aiChat,
      serverLlmConfig: server.llmConfig,
      serverLlmProbe: server.llmProbe,
      serverLlmModels: server.llmModels,
    },
  };
});

import { NOT_CONNECTED, refreshCopilotSession } from "@/lib/copilot";
import {
  EMPTY_LLM,
  ensureServerLlmReady,
  refreshServerLlmReady,
  setServerLlmReady,
  llmChat,
  llmModels,
  llmProbe,
  llmReady,
  setUsageSink,
  useLlmReady,
} from "@/lib/llm";

const CONFIG = {
  endpoint: "https://llm.example/v1",
  apiKey: "sk-test",
  model: "qwen3-coder",
};

const reply = (content: string, usage?: unknown) => ({
  choices: [{ message: { content } }],
  ...(usage ? { usage } : {}),
});

beforeEach(() => {
  server.webmail = true;
  server.aiChat.mockReset();
  server.llmConfig.mockReset();
  server.llmProbe.mockReset();
  server.llmModels.mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({}) })));
});

afterEach(() => {
  setUsageSink(null);
  vi.unstubAllGlobals();
});

describe("llmChat · webmail", () => {
  it("passe par /ai/chat pour tous les fournisseurs et laisse le serveur choisir provider et modèle", async () => {
    server.aiChat.mockResolvedValue(reply(" Bonjour ", { prompt_tokens: 12, completion_tokens: 3 }));
    const seen: { prompt: number; completion: number }[] = [];
    setUsageSink((usage) => seen.push(usage));

    await expect(llmChat(CONFIG, "système", "utilisateur")).resolves.toBe("Bonjour");

    expect(server.aiChat).toHaveBeenCalledWith(
      {
        system: "système",
        user: "utilisateur",
        temperature: 0.6,
      },
      undefined,
    );
    expect(seen).toEqual([{ prompt: 12, completion: 3 }]);
  });

  it("n'écrase pas le fournisseur du serveur (ex. Copilot) avec prefs.llm vide", async () => {
    server.aiChat.mockResolvedValue(reply("OK"));

    await llmChat(EMPTY_LLM, "s", "u");

    expect(server.aiChat.mock.calls[0][0]).toEqual({
      system: "s",
      user: "u",
      temperature: 0.6,
    });
  });

  it("explique une session Copilot absente plutôt que de relayer 409", async () => {
    const { ApiError } = await import("@/lib/api");
    server.aiChat.mockRejectedValue(new ApiError("copilot non connecté", "config", 409));

    await expect(llmChat({ ...CONFIG, provider: "copilot" }, "s", "u")).rejects.toThrow(
      NOT_CONNECTED,
    );
  });

  it("refuse une réponse vide", async () => {
    server.aiChat.mockResolvedValue(reply("   "));

    await expect(llmChat(CONFIG, "s", "u")).rejects.toThrow("Réponse du modèle vide");
  });
});

describe("llmModels · webmail", () => {
  it("trie et dédoublonne la liste du serveur", async () => {
    server.llmModels.mockResolvedValue([
      { id: "qwen3-coder", name: "Qwen" },
      { id: "gpt-4o-mini", name: "GPT" },
      { id: "qwen3-coder", name: "Qwen" },
    ]);

    await expect(llmModels(CONFIG)).resolves.toEqual(["gpt-4o-mini", "qwen3-coder"]);
  });

  it("garde la saisie libre quand le serveur n'annonce aucun modèle", async () => {
    server.llmModels.mockResolvedValue([]);

    await expect(llmModels(CONFIG)).rejects.toThrow("Aucun modèle proposé par le serveur");
    await expect(llmModels({ ...CONFIG, provider: "copilot" })).resolves.toEqual([
      "gpt-4o",
      "gpt-4.1",
      "claude-sonnet-4",
      "o3-mini",
    ]);
  });
});

describe("llmProbe · webmail", () => {
  it("rend le modèle joint par le serveur", async () => {
    server.llmProbe.mockResolvedValue({ ok: true, model: "qwen3-coder", latency_ms: 42 });

    await expect(llmProbe(CONFIG)).resolves.toBe("Modèle joignable · qwen3-coder");
  });

  it("relaie l'échec du serveur en message d'erreur", async () => {
    server.llmProbe.mockResolvedValue({ ok: false, error: "le modèle a répondu 500" });

    await expect(llmProbe(CONFIG)).rejects.toThrow("le modèle a répondu 500");
  });
});

describe("llmReady · webmail", () => {
  it("reste synchrone et suit le drapeau du serveur", async () => {
    server.llmConfig.mockResolvedValue({ config: {}, has_api_key: true, ready: true });

    // Avant la première réponse du serveur : le modèle réglé dans le front décide.
    expect(llmReady(EMPTY_LLM)).toBe(false);
    await expect(refreshServerLlmReady()).resolves.toBe(true);
    expect(llmReady(EMPTY_LLM)).toBe(true);
  });

  it("laisse le serveur faire foi quand il se dit non prêt", async () => {
    server.llmConfig.mockResolvedValue({ config: {}, has_api_key: false, ready: false });
    await refreshServerLlmReady();

    expect(llmReady(CONFIG)).toBe(false);
  });

  it("retombe sur le modèle réglé quand la route ne répond pas", async () => {
    server.llmConfig.mockRejectedValue(new Error("route absente"));
    await refreshServerLlmReady();

    expect(llmReady(CONFIG)).toBe(true);
    expect(llmReady(EMPTY_LLM)).toBe(false);
  });

  it("ensureServerLlmReady résout la disponibilité au démarrage à froid", async () => {
    setServerLlmReady(null);
    server.llmConfig.mockResolvedValue({
      config: { endpoint: "", model: "gpt-4o", provider: "copilot" },
      has_api_key: false,
      ready: true,
    });

    await expect(ensureServerLlmReady()).resolves.toBe(true);
    expect(llmReady(EMPTY_LLM)).toBe(true);
    expect(server.llmConfig).toHaveBeenCalledTimes(1);
  });

  it("relit la disponibilité serveur quand la session Copilot change", async () => {
    server.llmConfig.mockResolvedValue({
      config: { endpoint: "", model: "gpt-4o", provider: "copilot" },
      has_api_key: false,
      ready: false,
    });
    await refreshServerLlmReady();
    expect(llmReady(EMPTY_LLM)).toBe(false);

    server.llmConfig.mockResolvedValue({
      config: { endpoint: "", model: "gpt-4o", provider: "copilot" },
      has_api_key: false,
      ready: true,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ connected: true, login: "roman" }) })),
    );
    await refreshCopilotSession();
    await vi.waitFor(() => expect(llmReady(EMPTY_LLM)).toBe(true));
  });

  it("ne déclenche aucun appel serveur quand on lit le drapeau", () => {
    setServerLlmReady(null);
    server.llmConfig.mockClear();

    expect(llmReady(EMPTY_LLM)).toBe(false);

    expect(server.llmConfig).not.toHaveBeenCalled();
  });

  it("relit la disponibilité hors du rendu via useLlmReady", async () => {
    setServerLlmReady(null);
    server.llmConfig.mockResolvedValue({ config: {}, has_api_key: true, ready: true });

    const { result, unmount } = renderHook(() => useLlmReady(EMPTY_LLM));

    await waitFor(() => expect(result.current).toBe(true));
    unmount();
  });
});
