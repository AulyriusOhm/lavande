import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

/** Réponses du serveur, mutables : chaque test choisit la sienne. */
const server = vi.hoisted(() => ({
  webmail: false,
  remote: false,
  llmConfig: vi.fn(),
  llmPut: vi.fn(),
  decisionConfig: vi.fn(),
  decisionPut: vi.fn(),
  copilotSession: vi.fn(),
}));

/** Abonnement SSE capturé : chaque test peut déclencher un événement du serveur. */
const sse = vi.hoisted(() => ({
  handlers: {} as Record<string, (data: string) => void>,
  close: vi.fn(),
}));

vi.mock("@/lib/sse", () => ({
  subscribeEvents: ({ handlers }: { handlers: Record<string, (data: string) => void> }) => {
    Object.assign(sse.handlers, handlers);
    return { close: sse.close };
  },
}));

vi.mock("@/lib/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/connection")>();
  return { ...actual, isRemote: () => server.remote };
});

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      get webmail() {
        return server.webmail;
      },
      serverLlmConfig: server.llmConfig,
      serverLlmPutConfig: server.llmPut,
      decisionConfig: server.decisionConfig,
      saveDecisionConfig: server.decisionPut,
      copilotSession: server.copilotSession,
    },
  };
});

import { EMPTY_LLM, type LlmConfig } from "@/lib/llm";
import { DEFAULT_DECISION, type DecisionConfig } from "@/lib/decision";
import { useAiSettingsSource } from "@/components/ai-settings-source";

const REMOTE_LLM = {
  endpoint: "https://llm.example/v1",
  model: "gpt-4o-mini",
  provider: "openai" as const,
  copilotClientId: "",
};

const publicLlm = (hasKey = true, model = REMOTE_LLM.model) => ({
  config: { ...REMOTE_LLM, model },
  has_api_key: hasKey,
  ready: hasKey,
});

const REMOTE_DECISION = {
  enabled: true,
  provider: "custom" as const,
  protocol: "systemone" as const,
  endpoint: "https://decision.example/v1",
  model: "mammoth-1",
  auth_header: "bearer" as const,
  thresholds: { llm_escalate: 0.5, category: 0.72, security: 0.8, folder: 0.85 },
  custom_categories: [
    {
      id: "factures",
      name: "Factures",
      description: "Comptes à payer",
      color: "amber",
      exclude_from_priority: false,
      allow_notifications: true,
      cleanup_eligible: false,
    },
  ],
  default_inbox_filter: "unread",
  notif_mode: "smart" as const,
  pre_send_guard: false,
  totp_popup: true,
  spam_enabled: false,
  trusted_senders: ["banque@exemple.fr"],
  trusted_domains: ["exemple.fr"],
  recent_mail_count: 60,
  has_api_key: true,
  ready: true,
};

function mount(options: { llm?: LlmConfig; decision?: DecisionConfig; daemon?: boolean } = {}) {
  const setLlm = vi.fn();
  const setDecision = vi.fn();
  const view = renderHook(() =>
    useAiSettingsSource({
      llm: options.llm ?? EMPTY_LLM,
      setLlm,
      decision: options.decision ?? DEFAULT_DECISION,
      setDecision,
      daemon: options.daemon ?? false,
    }),
  );
  return { ...view, setLlm, setDecision };
}

/** Laisse passer le debounce du PUT avant de conclure à son absence. */
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
};

beforeEach(() => {
  server.webmail = false;
  server.remote = false;
  sse.handlers = {};
  sse.close.mockReset();
  server.llmConfig.mockReset();
  server.llmPut.mockReset();
  server.decisionConfig.mockReset();
  server.decisionPut.mockReset();
  server.copilotSession.mockReset();
  server.llmConfig.mockResolvedValue(publicLlm());
  server.llmPut.mockResolvedValue(publicLlm());
  server.decisionConfig.mockResolvedValue(REMOTE_DECISION);
  server.decisionPut.mockResolvedValue(REMOTE_DECISION);
  server.copilotSession.mockResolvedValue({ connected: false, login: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("réglages IA · webmail", () => {
  beforeEach(() => {
    server.webmail = true;
  });

  it("lit la configuration du serveur au montage et ne réaffiche jamais la clé", async () => {
    const { result } = mount();

    await waitFor(() => expect(result.current.llm.model).toBe("gpt-4o-mini"));

    expect(server.llmConfig).toHaveBeenCalledTimes(1);
    expect(server.decisionConfig).toHaveBeenCalledTimes(1);
    expect(result.current.llm).toEqual({
      endpoint: "https://llm.example/v1",
      model: "gpt-4o-mini",
      provider: "openai",
      apiKey: "",
      copilotClientId: "",
    });
    expect(result.current.llmHasKey).toBe(true);
    expect(result.current.decision).toMatchObject({
      enabled: true,
      provider: "custom",
      endpoint: "https://decision.example/v1",
      model: "mammoth-1",
      authHeader: "bearer",
      apiKey: "",
      daemonHasKey: true,
      thresholds: { llmEscalate: 0.5, category: 0.72, security: 0.8, folder: 0.85 },
      defaultInboxFilter: "unread",
      notifMode: "smart",
      preSendGuard: false,
      trustedSenders: ["banque@exemple.fr"],
      trustedDomains: ["exemple.fr"],
      recentMailCount: 60,
    });
    expect(result.current.decision.customCategories[0]).toMatchObject({ id: "factures", name: "Factures" });
  });

  it("enregistre le fournisseur, l'endpoint et le modèle sur le serveur puis relit llmReady", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.llm.model).toBe("gpt-4o-mini"));

    act(() => result.current.patchLlm({ model: "gpt-4o" }));
    act(() => result.current.patchLlm({ endpoint: "https://llm.example/v2" }));

    await waitFor(() => expect(server.llmPut).toHaveBeenCalledTimes(1));
    expect(server.llmPut).toHaveBeenCalledWith({
      config: {
        endpoint: "https://llm.example/v2",
        model: "gpt-4o",
        provider: "openai",
        copilotClientId: "",
      },
    });
    // `refreshServerLlmReady()` relit la disponibilité : une requête de plus.
    await waitFor(() => expect(server.llmConfig).toHaveBeenCalledTimes(2));
    expect(result.current.llm).toMatchObject({ model: "gpt-4o", endpoint: "https://llm.example/v2" });
  });

  it("joint la clé saisie au PUT et vide le champ une fois enregistrée", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.llmHasKey).toBe(true));

    act(() => result.current.patchLlm({ apiKey: "sk-neuve" }));
    await waitFor(() => expect(server.llmPut).toHaveBeenCalledTimes(1));

    expect(server.llmPut.mock.calls[0][0]).toMatchObject({ api_key: "sk-neuve" });
    await waitFor(() => expect(result.current.llm.apiKey).toBe(""));
    expect(result.current.llmHasKey).toBe(true);
  });

  it("efface la clé du serveur sans en renvoyer une", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.llmHasKey).toBe(true));
    server.llmPut.mockResolvedValue(publicLlm(false));

    act(() => result.current.clearLlmKey());
    await waitFor(() => expect(server.llmPut).toHaveBeenCalledTimes(1));

    expect(server.llmPut.mock.calls[0][0]).toEqual({
      config: { endpoint: REMOTE_LLM.endpoint, model: REMOTE_LLM.model, provider: "openai", copilotClientId: "" },
      clear_api_key: true,
    });
    await waitFor(() => expect(result.current.llmHasKey).toBe(false));
  });

  it("enregistre la config décision complète, clé saisie comprise", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.decision.model).toBe("mammoth-1"));

    act(() => result.current.patchDecision({ model: "mammoth-2", recentMailCount: 80 }));
    await waitFor(() => expect(server.decisionPut).toHaveBeenCalledTimes(1));

    expect(server.decisionPut.mock.calls[0][0]).toEqual({
      enabled: true,
      provider: "custom",
      protocol: "systemone",
      endpoint: "https://decision.example/v1",
      model: "mammoth-2",
      auth_header: "bearer",
      thresholds: { llm_escalate: 0.5, category: 0.72, security: 0.8, folder: 0.85 },
      custom_categories: REMOTE_DECISION.custom_categories,
      default_inbox_filter: "unread",
      notif_mode: "smart",
      pre_send_guard: false,
      totp_popup: true,
      spam_enabled: false,
      trusted_senders: ["banque@exemple.fr"],
      trusted_domains: ["exemple.fr"],
      recent_mail_count: 80,
      preload_body_count: 50,
      notif_tags: {},
      rspamd_enabled: false,
      rspamd_url: "http://127.0.0.1:11333",
      rspamd_threshold: 6,
      rspamd_move_to_spam: true,
      rspamd_phishing_alerts: true,
      rspamd_learn_on_move: true,
    });

    act(() => result.current.patchDecision({ apiKey: "nw-neuve" }));
    await waitFor(() => expect(server.decisionPut).toHaveBeenCalledTimes(2));
    expect(server.decisionPut.mock.calls[1][0]).toMatchObject({ api_key: "nw-neuve" });
    await waitFor(() => expect(result.current.decision.apiKey).toBe(""));
  });

  it("relit la session GitHub Copilot au montage quand le serveur utilise Copilot", async () => {
    server.llmConfig.mockResolvedValue({
      config: { endpoint: "", model: "gpt-4o", provider: "copilot", copilotClientId: "" },
      has_api_key: false,
      ready: true,
    });
    server.copilotSession.mockResolvedValue({ connected: true, login: "roman" });

    const { result } = mount();

    await waitFor(() => expect(result.current.llm.provider).toBe("copilot"));
    await waitFor(() => expect(server.copilotSession).toHaveBeenCalledTimes(1));
  });

  it("ne marque pas la config LLM enregistrée quand le PUT échoue et signale l'erreur", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.llm.model).toBe("gpt-4o-mini"));

    server.llmPut.mockRejectedValue(new Error("serveur muet"));
    act(() => result.current.patchLlm({ model: "gpt-4o" }));
    await waitFor(() => expect(server.llmPut).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.llmSaveError).toContain("serveur muet"));

    server.llmConfig.mockResolvedValue(publicLlm(true, "gpt-4-turbo"));
    act(() => sse.handlers["llm-config-updated"](""));
    await settle();
    expect(result.current.llm.model).toBe("gpt-4o");

    server.llmPut.mockResolvedValue(publicLlm(true, "gpt-4o"));
    act(() => result.current.patchLlm({ model: "gpt-4o-mini" }));
    await waitFor(() => expect(server.llmPut).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.llmSaveError).toBeNull());
  });

  it("ne marque pas la config décision enregistrée quand le PUT échoue", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.decision.model).toBe("mammoth-1"));

    server.decisionPut.mockRejectedValue(new Error("quota dépassé"));
    act(() => result.current.patchDecision({ model: "mammoth-2" }));
    await waitFor(() => expect(server.decisionPut).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.decisionSaveError).toContain("quota dépassé"));

    server.decisionConfig.mockResolvedValue({ ...REMOTE_DECISION, model: "mammoth-3" });
    act(() => sse.handlers["decision-config-updated"](""));
    await settle();
    expect(result.current.decision.model).toBe("mammoth-2");
  });
});

describe("réglages IA · mode remote (poste appairé)", () => {
  beforeEach(() => {
    server.remote = true;
  });

  it("lit et écrit la configuration du serveur", async () => {
    const { result, setLlm } = mount();

    await waitFor(() => expect(result.current.llm.model).toBe("gpt-4o-mini"));
    expect(result.current.webmail).toBe(true);
    expect(server.llmConfig).toHaveBeenCalledTimes(1);
    expect(server.decisionConfig).toHaveBeenCalledTimes(1);

    act(() => result.current.patchLlm({ model: "gpt-4o" }));
    await waitFor(() => expect(server.llmPut).toHaveBeenCalledTimes(1));
    expect(server.llmPut.mock.calls[0][0]).toMatchObject({ config: { model: "gpt-4o" } });
    expect(setLlm).not.toHaveBeenCalled();

    act(() => result.current.patchDecision({ model: "mammoth-2" }));
    await waitFor(() => expect(server.decisionPut).toHaveBeenCalledTimes(1));
    expect(server.decisionPut.mock.calls[0][0]).toMatchObject({ model: "mammoth-2" });
  });

  it("relit les deux configs sur les événements du serveur", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.llm.model).toBe("gpt-4o-mini"));
    await waitFor(() => expect(Object.keys(sse.handlers)).toEqual(["llm-config-updated", "decision-config-updated"]));

    server.llmConfig.mockResolvedValue(publicLlm(false, "gpt-4o"));
    server.decisionConfig.mockResolvedValue({ ...REMOTE_DECISION, model: "mammoth-3" });

    act(() => sse.handlers["llm-config-updated"](""));
    act(() => sse.handlers["decision-config-updated"](""));

    await waitFor(() => expect(result.current.llm).toMatchObject({ model: "gpt-4o", apiKey: "" }));
    await waitFor(() => expect(result.current.decision.model).toBe("mammoth-3"));
    expect(result.current.llmHasKey).toBe(false);
  });

  it("garde la saisie en cours quand un événement du serveur arrive", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.llm.model).toBe("gpt-4o-mini"));
    await waitFor(() => expect(sse.handlers["llm-config-updated"]).toBeTypeOf("function"));

    act(() => result.current.patchLlm({ model: "gpt-4o" }));
    server.llmConfig.mockResolvedValue(publicLlm(true, "gpt-4-turbo"));
    act(() => sse.handlers["llm-config-updated"](""));
    await settle();

    expect(result.current.llm.model).toBe("gpt-4o");
  });
});

describe("réglages IA · mode classique", () => {
  it("écrit dans les préférences de l'appareil sans appeler le serveur", async () => {
    const { result, setLlm } = mount();

    act(() => result.current.patchLlm({ model: "qwen3-coder" }));
    await settle();

    expect(setLlm).toHaveBeenCalledWith({ model: "qwen3-coder" });
    expect(server.llmPut).not.toHaveBeenCalled();
    expect(server.llmConfig).not.toHaveBeenCalled();
    expect(result.current.llmHasKey).toBe(false);
  });

  it("garde la config décision en local et ne pousse au démon que s'il est là", async () => {
    const local = mount();
    act(() => local.result.current.patchDecision({ enabled: true }));
    await settle();

    expect(local.setDecision).toHaveBeenCalledWith({ enabled: true });
    expect(server.decisionPut).not.toHaveBeenCalled();

    const withDaemon = mount({ daemon: true });
    await waitFor(() => expect(server.decisionConfig).toHaveBeenCalledTimes(1));
    expect(withDaemon.setDecision).toHaveBeenCalledWith({ daemonHasKey: true });

    act(() => withDaemon.result.current.patchDecision({ model: "mammoth-2" }));
    await waitFor(() => expect(server.decisionPut).toHaveBeenCalledTimes(1));
    expect(server.decisionPut.mock.calls[0][0]).toMatchObject({ model: "mammoth-2" });
  });
});
