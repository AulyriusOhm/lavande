import { useCallback, useEffect, useState } from "react";
import type { AiSettingsSource } from "@/components/ai-settings-source";
import { lastDays, topModels } from "@/lib/ai-stats";
import { useAiUsage } from "@/lib/ai-sync";
import { mailApi } from "@/lib/api";
import { useCopilotSession } from "@/lib/copilot";
import {
  THRESHOLD_PRESETS,
  applyDecisionProvider,
  decisionProbeDirect,
  decisionProviderPreset,
  detectThresholdPreset,
  type DecisionConfig,
  type DecisionProvider,
  type ThresholdPresetId,
} from "@/lib/decision";
import {
  OPENAI_ENDPOINT,
  VERTEX_MODELS,
  extractVertexProjectFromJson,
  llmModels,
  llmProbe,
  providerOf,
  useLlmReady,
  type LlmConfig,
  type LlmProvider,
} from "@/lib/llm";

const failureText = (failure: unknown) => failure instanceof Error ? failure.message : "échec inconnu";

function useProbe(request: () => Promise<string>) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const reset = () => setResult(null);
  const run = async () => {
    setBusy(true);
    reset();
    try {
      setResult({ ok: true, text: await request() });
    } catch (failure) {
      setResult({ ok: false, text: failureText(failure) });
    } finally {
      setBusy(false);
    }
  };
  return { busy, result, reset, run };
}

function inferredProject(config: LlmConfig | DecisionConfig, apiKey?: string) {
  if (config.provider !== "vertex" || !apiKey || config.vertexProject?.trim()) return {};
  const project = extractVertexProjectFromJson(apiKey);
  return project ? { vertexProject: project } : {};
}

export function useLlmSettings(
  { llm, patchLlm }: Pick<AiSettingsSource, "llm" | "patchLlm">,
  platform: "desktop" | "mobile",
) {
  const copilot = useCopilotSession(llm.copilotClientId);
  const copilotProvider = providerOf(llm) === "copilot";
  const vertexProvider = providerOf(llm) === "vertex";
  const isLlmReady = useLlmReady(llm);
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const probe = useProbe(() => llmProbe(llm));

  const resetModels = () => {
    setModels([]);
    setModelsError(null);
  };

  const updateLlm = (key: Exclude<keyof LlmConfig, "provider">, value: string) => {
    probe.reset();
    if (key === "endpoint" || key === "apiKey" || (platform === "mobile" && key !== "model")) {
      resetModels();
    }
    const patch: Partial<LlmConfig> = { [key]: value };
    patchLlm({ ...patch, ...inferredProject(llm, patch.apiKey) });
  };

  const pickProvider = (provider: LlmProvider) => {
    probe.reset();
    resetModels();
    if (provider === "openai" && !llm.endpoint.trim()) {
      patchLlm({ provider, endpoint: OPENAI_ENDPOINT });
    } else if (provider === "vertex") {
      patchLlm({
        provider,
        ...(llm.endpoint.trim() === OPENAI_ENDPOINT ? { endpoint: "" } : {}),
        ...(!llm.model.trim() ? { model: VERTEX_MODELS[0] } : {}),
      });
    } else {
      patchLlm({ provider });
    }
  };

  const loadModels = useCallback(async () => {
    setLoadingModels(true);
    setModelsError(null);
    try {
      setModels(await llmModels(llm));
    } catch (failure) {
      setModels([]);
      setModelsError(failureText(failure));
    } finally {
      setLoadingModels(false);
    }
  }, [llm]);

  useEffect(() => {
    if (copilotProvider && copilot.connected) void loadModels();
  }, [copilot.connected, copilotProvider, loadModels]);

  return {
    copilot, copilotProvider, vertexProvider, isLlmReady,
    models, loadingModels, modelsError, loadModels, updateLlm, pickProvider,
    probing: probe.busy, probe: probe.result, runProbe: probe.run,
  };
}

async function probeDecision(decision: DecisionConfig, daemon: boolean): Promise<string> {
  const reply = daemon
    ? await mailApi.decisionProbe({
        provider: decision.provider,
        protocol: decision.protocol,
        endpoint: decision.endpoint,
        model: decision.model,
        auth_header: decision.authHeader,
        ...(decision.vertexProject?.trim() ? { vertex_project: decision.vertexProject.trim() } : {}),
        ...(decision.vertexLocation?.trim() ? { vertex_location: decision.vertexLocation.trim() } : {}),
        ...(decision.apiKey.trim() ? { api_key: decision.apiKey.trim() } : {}),
      })
    : await decisionProbeDirect(decision);
  const latency = "latency_ms" in reply ? reply.latency_ms : reply.latencyMs;
  const energy = reply.energy &&
    ("energy_joules" in reply.energy ? reply.energy.energy_joules : reply.energy.energyJoules);
  const suffix = typeof energy === "number" && energy > 0 ? ` · ${energy.toFixed(1)} J` : "";
  return `${reply.model} · ${latency} ms${suffix}`;
}

export function useDecisionSettings(
  { decision, patchDecision }: Pick<AiSettingsSource, "decision" | "patchDecision">,
  daemon: boolean,
) {
  const probe = useProbe(() => probeDecision(decision, daemon));
  const updateDecision = (patch: Partial<DecisionConfig>) => {
    probe.reset();
    patchDecision({ ...patch, ...inferredProject(decision, patch.apiKey) });
  };
  const pickDecisionProvider = (provider: DecisionProvider) => {
    probe.reset();
    patchDecision(applyDecisionProvider(decision, provider));
  };
  const applyThresholdPreset = (preset: ThresholdPresetId) => {
    patchDecision({ thresholds: { ...THRESHOLD_PRESETS[preset].values } });
  };
  return {
    updateDecision, pickDecisionProvider, applyThresholdPreset,
    decisionPreset: decisionProviderPreset(decision.provider),
    activeThresholdPreset: detectThresholdPreset(decision.thresholds),
    decisionProbing: probe.busy, decisionProbeState: probe.result, runDecisionProbe: probe.run,
  };
}

export function useAiUsageSummary() {
  const aiUsage = useAiUsage();
  const { decision } = aiUsage.combined;
  const aiDays = lastDays(aiUsage.combined);
  const aiPeak = Math.max(...aiDays.map((day) => day.usage.calls), 1);
  const aiModels = topModels(aiUsage.combined);
  const decisionAvgLatency = decision.calls > 0 ? Math.round(decision.totalLatencyMs / decision.calls) : 0;
  return { aiUsage, aiDays, aiPeak, aiModels, decisionAvgLatency };
}
