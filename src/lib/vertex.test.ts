import { describe, expect, it } from "vitest";
import {
  EMPTY_LLM,
  VERTEX_MODELS,
  extractVertexProjectFromJson,
  llmDomain,
  llmModels,
  llmReady,
  type LlmConfig,
} from "@/lib/llm";
import {
  DEFAULT_DECISION,
  applyDecisionProvider,
  decisionReady,
} from "@/lib/decision";
import { asDecision, asLlm } from "@/lib/prefs";

describe("Vertex AI — LLM & Décision", () => {
  it("extrait project_id depuis un JSON de compte de service et ignore une clé API brute", () => {
    const sa = JSON.stringify({
      type: "service_account",
      project_id: "lavande-prod-42",
      client_email: "bot@lavande-prod-42.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n",
    });
    expect(extractVertexProjectFromJson(sa)).toBe("lavande-prod-42");
    expect(extractVertexProjectFromJson("AQ.Ab8RN6-api-key")).toBeNull();
    expect(extractVertexProjectFromJson("{invalide")).toBeNull();
  });

  it("considère un LLM Vertex prêt dès qu'il a un modèle et une clé/JSON (sans endpoint)", () => {
    const cfg: LlmConfig = {
      ...EMPTY_LLM,
      provider: "vertex",
      model: "gemini-2.5-flash",
      apiKey: "AQ.Ab8RN6-test",
    };
    expect(llmReady(cfg)).toBe(true);
    expect(llmReady({ ...cfg, apiKey: "" })).toBe(false);
    expect(llmReady({ ...cfg, model: "" })).toBe(false);
  });

  it("calcule le domaine Vertex (Express global, régional ou endpoint personnalisé)", () => {
    expect(llmDomain({ ...EMPTY_LLM, provider: "vertex" })).toBe("aiplatform.googleapis.com");
    expect(
      llmDomain({ ...EMPTY_LLM, provider: "vertex", vertexLocation: "europe-west1" }),
    ).toBe("europe-west1-aiplatform.googleapis.com");
    expect(
      llmDomain({
        ...EMPTY_LLM,
        provider: "vertex",
        endpoint: "https://proxy.exemple.fr/vertex",
      }),
    ).toBe("proxy.exemple.fr");
  });

  it("renvoie la liste des modèles Gemini Vertex en local", async () => {
    const models = await llmModels({ endpoint: "", apiKey: "", provider: "vertex" });
    expect(models).toEqual([...VERTEX_MODELS]);
  });

  it("configure et valide le fournisseur Vertex pour le modèle de décision", () => {
    const vertex = applyDecisionProvider(DEFAULT_DECISION, "vertex");
    expect(vertex.provider).toBe("vertex");
    expect(vertex.protocol).toBe("google");
    expect(vertex.endpoint).toBe("");
    expect(vertex.model).toBe("gemini-decision-2");

    expect(
      decisionReady({ ...vertex, enabled: true, apiKey: "AQ.Ab8RN6-test" }),
    ).toBe(true);
    expect(
      decisionReady({ ...vertex, enabled: true, daemonHasKey: true }),
    ).toBe(true);
    expect(
      decisionReady({ ...vertex, enabled: true, apiKey: "", daemonHasKey: false }),
    ).toBe(false);
  });

  it("préserve les champs Vertex dans asLlm et asDecision", () => {
    const llm = asLlm({
      provider: "vertex",
      model: "gemini-2.5-pro",
      vertexProject: "mon-projet",
      vertexLocation: "europe-west1",
    });
    expect(llm.provider).toBe("vertex");
    expect(llm.vertexProject).toBe("mon-projet");
    expect(llm.vertexLocation).toBe("europe-west1");

    const dec = asDecision({
      enabled: true,
      provider: "vertex",
      protocol: "google",
      model: "gemini-decision-2",
      vertexProject: "mon-projet",
      vertexLocation: "us-central1",
    });
    expect(dec.provider).toBe("vertex");
    expect(dec.vertexProject).toBe("mon-projet");
    expect(dec.vertexLocation).toBe("us-central1");
  });
});
