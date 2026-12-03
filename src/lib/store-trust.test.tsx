import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { mailApi, type ApiDecisionPublicConfig } from "@/lib/api";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

/**
 * #100 : en mode API/webmail la config locale n'est pas hydratée du serveur.
 * L'approbation doit relire la config serveur et ajouter sans écraser la
 * whitelist (ni le reste de la config).
 */
const SERVER_CONFIG: ApiDecisionPublicConfig = {
  enabled: true,
  provider: "custom",
  protocol: "systemone",
  endpoint: "https://decision.test/v1",
  model: "mammoth-1",
  auth_header: "bearer",
  has_api_key: true,
  ready: true,
  thresholds: { llm_escalate: 0.5, category: 0.72, security: 0.8, folder: 0.85 },
  custom_categories: [],
  default_inbox_filter: "all",
  notif_mode: "smart",
  pre_send_guard: true,
  totp_popup: true,
  spam_enabled: false,
  trusted_senders: ["deja@approuve.fr"],
  trusted_domains: ["deja-approuve.fr"],
  recent_mail_count: 80,
  preload_body_count: 50,
  notif_tags: {},
};

function mount() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PrefsProvider>
      <PlanningProvider storage={createMemoryStorage()}>
        <MailStoreProvider>{children}</MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>
  );
  return renderHook(() => useMailStore(), { wrapper });
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubEnv("VITE_MAIL_BACKEND", "api");
  vi.stubGlobal("EventSource", undefined);
  vi.stubGlobal(
    "fetch",
    async () => ({ ok: true, status: 200, json: async () => [] }) as unknown as Response,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("approbation sans écraser la whitelist (#100)", () => {
  it("trustDomain ajoute au serveur sans écraser les domaines existants", async () => {
    vi.spyOn(mailApi, "decisionConfig").mockResolvedValue(SERVER_CONFIG);
    const save = vi.spyOn(mailApi, "saveDecisionConfig").mockResolvedValue(SERVER_CONFIG);
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("empty"));

    act(() => result.current.trustDomain("nouveau.fr"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const payload = save.mock.calls[0][0];
    expect(payload.trusted_domains).toEqual(["deja-approuve.fr", "nouveau.fr"]);
    // Le reste de la config serveur est préservé, pas réécrit depuis le local.
    expect(payload.recent_mail_count).toBe(80);
    expect(payload.notif_mode).toBe("smart");
    expect(payload.endpoint).toBe("https://decision.test/v1");
  });

  it("trustSender ajoute au serveur sans écraser les expéditeurs existants", async () => {
    vi.spyOn(mailApi, "decisionConfig").mockResolvedValue(SERVER_CONFIG);
    const save = vi.spyOn(mailApi, "saveDecisionConfig").mockResolvedValue(SERVER_CONFIG);
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("empty"));

    act(() => result.current.trustSender("nouvel@expediteur.fr"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0].trusted_senders).toEqual([
      "deja@approuve.fr",
      "nouvel@expediteur.fr",
    ]);
  });

  it("ne réécrit rien quand le domaine est déjà approuvé côté serveur", async () => {
    vi.spyOn(mailApi, "decisionConfig").mockResolvedValue(SERVER_CONFIG);
    const save = vi.spyOn(mailApi, "saveDecisionConfig").mockResolvedValue(SERVER_CONFIG);
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("empty"));

    act(() => result.current.trustDomain("deja-approuve.fr"));

    await waitFor(() =>
      expect(result.current.notices.at(-1)?.message).toContain("Domaine approuvé"),
    );
    expect(save).not.toHaveBeenCalled();
  });
});