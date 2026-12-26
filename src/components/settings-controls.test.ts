import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAccountPassword, useTeamSettings } from "@/components/account-settings-controls";
import { useDecisionSettings, useLlmSettings } from "@/components/ai-settings-controls";
import { ACCOUNTS } from "@/lib/accounts";
import { mailApi } from "@/lib/api";
import { DEFAULT_DECISION } from "@/lib/decision";
import * as llm from "@/lib/llm";

describe("Réglages partagés · IA", () => {
  it.each(["desktop", "mobile"] as const)("invalide la liste des modèles selon le champ (%s)", async (platform) => {
    vi.spyOn(llm, "llmModels").mockResolvedValue(["alpha"]);
    const source = { llm: llm.EMPTY_LLM, patchLlm: vi.fn() };
    const { result } = renderHook(() => useLlmSettings(source, platform));
    await act(() => result.current.loadModels());
    act(() => result.current.updateLlm("model", "alpha"));
    expect(result.current.models).toEqual(["alpha"]);
    act(() => result.current.updateLlm("vertexLocation", "europe-west1"));
    expect(result.current.models).toEqual(platform === "desktop" ? ["alpha"] : []);
    act(() => result.current.updateLlm("endpoint", "https://example.org"));
    expect(result.current.models).toEqual([]);
  });

  it("déduit le projet Vertex du JSON sans écraser un projet explicite", () => {
    const patchLlm = vi.fn();
    const patchDecision = vi.fn();
    const apiKey = JSON.stringify({ project_id: " projet-json " });
    vi.spyOn(llm, "useLlmReady").mockReturnValue(false);
    const { result } = renderHook(() => ({
      model: useLlmSettings({ llm: { ...llm.EMPTY_LLM, provider: "vertex" }, patchLlm }, "desktop"),
      decision: useDecisionSettings({
        decision: { ...DEFAULT_DECISION, provider: "vertex", vertexProject: "manuel" }, patchDecision,
      }, true),
    }));
    act(() => {
      result.current.model.updateLlm("apiKey", apiKey);
      result.current.decision.updateDecision({ apiKey });
    });
    expect(patchLlm).toHaveBeenCalledWith({ apiKey, vertexProject: "projet-json" });
    expect(patchDecision).toHaveBeenCalledWith({ apiKey });
  });

  it("teste la décision via le démon sans renvoyer une clé vide et affiche l'énergie", async () => {
    const probe = vi.spyOn(mailApi, "decisionProbe").mockResolvedValue({
      ok: true, model: "alpha", latency_ms: 37, answer: 1,
      usage: { prompt_tokens: 1, completion_tokens: 1 },
      energy: { energy_joules: 1.26, energy_kwh: 0, avg_power_watts: 0, duration_seconds: 0 },
    });
    const decision = {
      ...DEFAULT_DECISION, provider: "vertex" as const, vertexProject: " projet ", vertexLocation: " ", apiKey: " ",
    };
    const { result } = renderHook(() => useDecisionSettings({ decision, patchDecision: vi.fn() }, true));
    await act(() => result.current.runDecisionProbe());
    expect(probe).toHaveBeenCalledWith({
      provider: "vertex", protocol: decision.protocol, endpoint: decision.endpoint, model: decision.model,
      auth_header: decision.authHeader, vertex_project: "projet",
    });
    expect(result.current.decisionProbeState).toEqual({ ok: true, text: "alpha · 37 ms · 1.3 J" });
    act(() => result.current.updateDecision({ model: "beta" }));
    expect(result.current.decisionProbeState).toBeNull();
  });
});

describe("Réglages partagés · comptes", () => {
  it("privilégie la boîte active sur mobile, sauf choix explicite, et la première sur PC", () => {
    const { result, rerender } = renderHook((preferred?: string) =>
      useTeamSettings(ACCOUNTS, {}, vi.fn(), preferred),
    );
    expect(result.current.teamTarget?.id).toBe(ACCOUNTS[0].id);
    rerender(ACCOUNTS[1].id);
    expect(result.current.teamTarget?.id).toBe(ACCOUNTS[1].id);
    act(() => result.current.setTeamAccount(ACCOUNTS[0].id));
    expect(result.current.teamTarget?.id).toBe(ACCOUNTS[0].id);
  });

  it("efface la saisie, sa visibilité et l'erreur IMAP en changeant de boîte", async () => {
    const save = vi.fn().mockRejectedValue(new Error("Refus IMAP"));
    const { result } = renderHook(() => useAccountPassword(save));
    act(() => result.current.togglePasswordEdit("perso"));
    act(() => {
      result.current.changePassword(" essai ");
      result.current.setPasswordVisible(true);
    });
    await act(() => result.current.runUpdatePassword("perso"));
    expect(save).toHaveBeenCalledWith("perso", " essai ");
    expect(result.current.passwordError).toContain("Refus IMAP");
    act(() => result.current.togglePasswordEdit("pro"));
    expect(result.current).toMatchObject({
      passwordAccount: "pro", passwordValue: "", passwordVisible: false, passwordError: null, savingPassword: false,
    });
  });
});
