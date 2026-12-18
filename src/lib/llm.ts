import { useEffect, useSyncExternalStore } from "react";
import { isTauriShell } from "@/lib/open-external";
import { READ_ONLY_NOTICE, demoReadOnly } from "@/lib/mail-backend";
import { ApiError, mailApi, type AiChatReply, type AiToolCall, type AiToolDefinition } from "@/lib/api";
import { aiServerMode } from "@/lib/ai-server";
import { endpointHost } from "@/lib/ai-stats";
import {
  NOT_CONNECTED,
  copilotConnected,
  copilotModels,
  refreshCopilotSession,
  subscribeCopilot,
} from "@/lib/copilot";

/** `copilot` et `vertex` passent par le démon (jetons/OAuth2 côté Rust) ; les autres parlent REST en direct. */
export type LlmProvider = "custom" | "openai" | "copilot" | "vertex";

export type LlmConfig = {
  endpoint: string;
  apiKey: string;
  model: string;
  provider?: LlmProvider;
  /** Client ID GitHub Copilot propre à l'utilisateur ; vide = celui du démon. */
  copilotClientId?: string;
  /** Projet Google Cloud Vertex AI (vide = Express Mode global). */
  vertexProject?: string;
  /** Région Vertex AI (défaut `global`, ex. `europe-west1`, `us-central1`). */
  vertexLocation?: string;
};

export type LlmUsage = { prompt: number; completion: number };

export const EMPTY_LLM: LlmConfig = {
  endpoint: "",
  apiKey: "",
  model: "",
  provider: "custom",
  copilotClientId: "",
  vertexProject: "",
  vertexLocation: "",
};

export const OPENAI_ENDPOINT = "https://api.openai.com/v1";

export const VERTEX_MODELS = [
  "gemini-2.5-flash",
  "gemini-2.5-pro",
  "gemini-2.5-flash-lite",
  "gemini-2.0-flash",
] as const;

export const VERTEX_LOCATIONS = [
  "global",
  "europe-west1",
  "europe-west4",
  "us-central1",
  "us-east4",
] as const;

/** Extrait `project_id` d'un compte de service JSON Google Cloud collé ou importé. */
export function extractVertexProjectFromJson(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as { project_id?: unknown };
    return typeof parsed.project_id === "string" && parsed.project_id.trim()
      ? parsed.project_id.trim()
      : null;
  } catch {
    return null;
  }
}

/** Fournisseurs proposés dans les réglages, dans l'ordre d'affichage. */
export const LLM_PROVIDERS: { id: LlmProvider; label: string }[] = [
  { id: "custom", label: "Custom" },
  { id: "openai", label: "OpenAI" },
  { id: "copilot", label: "GitHub Copilot" },
  { id: "vertex", label: "Vertex AI" },
];

export const providerOf = (config: { provider?: LlmProvider }): LlmProvider =>
  config.provider ?? "custom";

const PROBE_TIMEOUT = 20_000;

let usageSink: ((usage: LlmUsage) => void) | null = null;

/** Branche la consommation de tokens sur un agrégat (stats locales + synchro). */
export function setUsageSink(sink: ((usage: LlmUsage) => void) | null): void {
  usageSink = sink;
}

function publishUsage(usage: unknown): void {
  if (usageSink === null || typeof usage !== "object" || usage === null) return;
  const raw = usage as { prompt_tokens?: unknown; completion_tokens?: unknown };
  const prompt = typeof raw.prompt_tokens === "number" && raw.prompt_tokens >= 0 ? raw.prompt_tokens : 0;
  const completion =
    typeof raw.completion_tokens === "number" && raw.completion_tokens >= 0 ? raw.completion_tokens : 0;
  if (prompt === 0 && completion === 0) return;
  usageSink({ prompt, completion });
}

/**
 * L'endpoint opencode.ai (`https://opencode.ai/inference/go/openai/v1`) refuse
 * les requêtes sans `x-opencode-session` (MissingSessionID). Les autres
 * endpoints compatibles OpenAI ignorent cet en-tête.
 */
let session: string | null = null;
function opencodeSession(): string {
  session ??= `lavande-${Math.random().toString(36).slice(2, 10)}`;
  return session;
}

/**
 * `llmReady` reste synchrone et sans effet de bord (appelé pendant le rendu). En
 * mode serveur/webmail, la disponibilité est mémorisée paresseusement et relue
 * par `refreshServerLlmReady()` (abonnement des réglages, écrans via `useLlmReady`).
 */
let serverReady: boolean | null = null;
let serverReadySeq = 0;
let inFlightReady: Promise<boolean> | null = null;
const serverReadyListeners = new Set<() => void>();
const SERVER_READY_RETRY = 30_000;

function publishServerReady(next: boolean | null): void {
  if (next === serverReady) return;
  serverReady = next;
  for (const listener of serverReadyListeners) listener();
}

/** Aligne le drapeau mémorisé sur une réponse serveur déjà lue (ex. réglages). */
export function setServerLlmReady(ready: boolean | null): void {
  serverReadySeq += 1;
  publishServerReady(ready);
}

export function subscribeServerLlmReady(listener: () => void): () => void {
  serverReadyListeners.add(listener);
  return () => {
    serverReadyListeners.delete(listener);
  };
}

/** Relit la disponibilité du modèle côté serveur et rend le drapeau connu. */
export async function refreshServerLlmReady(): Promise<boolean> {
  const seq = ++serverReadySeq;
  const promise = mailApi
    .serverLlmConfig()
    .then((remote) => {
      if (seq === serverReadySeq) publishServerReady(remote.ready);
      return remote.ready === true;
    })
    .catch(() => {
      if (seq === serverReadySeq) publishServerReady(null);
      return false;
    })
    .finally(() => {
      if (inFlightReady === promise) inFlightReady = null;
    });
  inFlightReady = promise;
  return promise;
}

/**
 * Disponibilité côté serveur résolue avant un appel asynchrone (ex. suggestion
 * de réponse) : évite de retomber sur le repli local tant que le drapeau
 * synchrone est encore `null` au démarrage.
 */
export async function ensureServerLlmReady(): Promise<boolean> {
  if (!aiServerMode()) return false;
  if (serverReady !== null) return serverReady;
  if (inFlightReady) return inFlightReady;
  return refreshServerLlmReady();
}

subscribeCopilot(() => {
  if (aiServerMode()) void refreshServerLlmReady();
});

export function llmReady(config: LlmConfig | null | undefined): boolean {
  if (aiServerMode()) return serverReady ?? Boolean(config?.model?.trim());
  if (!config?.model?.trim()) return false;
  if (providerOf(config) === "copilot") return copilotConnected();
  if (providerOf(config) === "vertex") return Boolean(config.apiKey?.trim()) || serverReady === true;
  return Boolean(config.endpoint?.trim() && config.apiKey?.trim());
}

function subscribeLlmReady(listener: () => void): () => void {
  const offServer = subscribeServerLlmReady(listener);
  const offCopilot = subscribeCopilot(listener);
  return () => {
    offServer();
    offCopilot();
  };
}

/** Version réactive de `llmReady` pour les écrans (Réglages, Réécriture). */
export function useLlmReady(config: LlmConfig | null | undefined): boolean {
  const ready = useSyncExternalStore(
    subscribeLlmReady,
    () => llmReady(config),
    () => llmReady(config),
  );

  // Tant que le serveur/démon n'a pas répondu, la relecture se retente hors du rendu.
  const needsDaemonReady = aiServerMode() || Boolean(config && providerOf(config) === "vertex");
  useEffect(() => {
    if (!needsDaemonReady || serverReady !== null) return;
    const attempt = () => {
      if (serverReady === null && !inFlightReady) void refreshServerLlmReady();
    };
    attempt();
    const timer = window.setInterval(attempt, SERVER_READY_RETRY);
    return () => window.clearInterval(timer);
  }, [ready, needsDaemonReady]);

  return ready;
}

/** Domaine compté dans les stats : Copilot et Vertex passent par le démon. */
export function llmDomain(config: LlmConfig): string {
  const provider = providerOf(config);
  if (provider === "copilot") return "api.githubcopilot.com";
  if (provider === "vertex") {
    if (config.endpoint.trim()) return endpointHost(config.endpoint);
    const loc = config.vertexLocation?.trim();
    return loc && loc !== "global" ? `${loc}-aiplatform.googleapis.com` : "aiplatform.googleapis.com";
  }
  return endpointHost(config.endpoint);
}

/**
 * En coquille Tauri, la requête passe par le plugin HTTP (côté Rust) : l'endpoint
 * opencode.ai ne renvoie pas d'en-tête CORS, le fetch du webview échouerait
 * (« Load failed »). Hors Tauri, fetch normal.
 */
async function llmFetch(url: string, init: RequestInit): Promise<Response> {
  if (isTauriShell()) {
    const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
    return tauriFetch(url, init);
  }
  return fetch(url, init);
}

export async function llmChat(
  config: LlmConfig,
  system: string,
  user: string,
  signal?: AbortSignal,
): Promise<string> {
  if (demoReadOnly) throw new Error(READ_ONLY_NOTICE);
  if (aiServerMode()) {
    // Tous les fournisseurs passent par le serveur : c'est lui qui détient la
    // configuration (`llm.json` : fournisseur, modèle, endpoint) et les jetons.
    // Ne pas relayer `prefs.llm` (souvent vide = provider "custom" en webmail),
    // sinon le serveur ignore son propre fournisseur (ex. GitHub Copilot).
    const reply = await mailApi
      .aiChat(
        {
          system,
          user,
          temperature: 0.6,
        },
        signal,
      )
      .catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.status === 409) throw new Error(NOT_CONNECTED);
        throw failure;
      });
    publishUsage(reply.usage);
    const content = reply.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new Error("Réponse du modèle vide");
    return content.trim();
  }
  if (providerOf(config) === "copilot" || providerOf(config) === "vertex") {
    const reply = await mailApi
      .aiChat(
        {
          model: config.model.trim(),
          provider: providerOf(config),
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          temperature: 0.6,
        },
        signal,
      )
      .catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.status === 409) throw new Error(NOT_CONNECTED);
        throw failure;
      });
    publishUsage(reply.usage);
    const content = reply.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new Error("Réponse du modèle vide");
    return content.trim();
  }
  const base = config.endpoint.trim().replace(/\/+$/, "");
  const response = await llmFetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.apiKey.trim()}`,
      "x-opencode-session": opencodeSession(),
    },
    body: JSON.stringify({
      model: config.model.trim(),
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: 0.6,
    }),
    signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Le modèle a répondu ${response.status}${detail.trim() ? ` · ${detail.trim().slice(0, 200)}` : ""}`,
    );
  }
  const data = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: unknown;
  };
  publishUsage(data.usage);
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("Réponse du modèle vide");
  return content.trim();
}

export type LlmToolDefinition = AiToolDefinition;

export type LlmToolCall = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

export type LlmToolChatResult = {
  content: string;
  toolCalls: LlmToolCall[];
};

export type LlmToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "function"; function: { name: string } };

/** Extrait et valide les appels d'outils d'une réponse OpenAI (`tool_calls`). */
export function parseToolCalls(raw: AiToolCall[] | undefined): LlmToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: LlmToolCall[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const entry = raw[index];
    const name = entry?.function?.name?.trim();
    if (!name) continue;
    let args: Record<string, unknown> = {};
    const rawArgs = entry.function?.arguments;
    if (typeof rawArgs === "string") {
      try {
        const parsed: unknown = JSON.parse(rawArgs);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        }
      } catch {
        continue;
      }
    } else if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
      args = rawArgs;
    }
    calls.push({
      id: entry.id?.trim() || `call-${index + 1}`,
      name,
      arguments: args,
    });
  }
  return calls;
}

function extractToolReply(reply: AiChatReply): LlmToolChatResult {
  publishUsage(reply.usage);
  const message = reply.choices?.[0]?.message;
  const content = typeof message?.content === "string" ? message.content.trim() : "";
  const toolCalls = parseToolCalls(message?.tool_calls);
  if (!content && toolCalls.length === 0) throw new Error("Réponse du modèle vide");
  return { content, toolCalls };
}

/**
 * Chat OpenAI avec appels d'outils (`tools` / `tool_calls`), compatible mode
 * serveur/webmail, proxy Copilot et endpoints OpenAI/custom directs.
 */
export async function llmChatWithTools(
  config: LlmConfig,
  system: string,
  user: string,
  tools: LlmToolDefinition[],
  options?: { toolChoice?: LlmToolChoice; temperature?: number; signal?: AbortSignal },
): Promise<LlmToolChatResult> {
  if (demoReadOnly) throw new Error(READ_ONLY_NOTICE);
  const temperature = options?.temperature ?? 0.2;
  const toolChoice = options?.toolChoice ?? "auto";
  const signal = options?.signal;

  if (aiServerMode()) {
    const reply = await mailApi
      .aiChat(
        {
          system,
          user,
          temperature,
          tools,
          tool_choice: toolChoice,
        },
        signal,
      )
      .catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.status === 409) throw new Error(NOT_CONNECTED);
        throw failure;
      });
    return extractToolReply(reply);
  }
  if (providerOf(config) === "copilot" || providerOf(config) === "vertex") {
    const reply = await mailApi
      .aiChat(
        {
          model: config.model.trim(),
          provider: providerOf(config),
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          temperature,
          tools,
          tool_choice: toolChoice,
        },
        signal,
      )
      .catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.status === 409) throw new Error(NOT_CONNECTED);
        throw failure;
      });
    return extractToolReply(reply);
  }
  const base = config.endpoint.trim().replace(/\/+$/, "");
  const response = await llmFetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.apiKey.trim()}`,
      "x-opencode-session": opencodeSession(),
    },
    body: JSON.stringify({
      model: config.model.trim(),
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature,
      tools,
      tool_choice: toolChoice,
    }),
    signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Le modèle a répondu ${response.status}${detail.trim() ? ` · ${detail.trim().slice(0, 200)}` : ""}`,
    );
  }
  const data = (await response.json()) as AiChatReply;
  return extractToolReply(data);
}

/** Modèles proposés par l'endpoint (`GET {base}/models`), triés ; la saisie libre reste possible. */
export async function llmModels(
  config: Pick<LlmConfig, "endpoint" | "apiKey" | "provider">,
): Promise<string[]> {
  if (demoReadOnly) throw new Error(READ_ONLY_NOTICE);
  if (aiServerMode()) {
    // Le serveur interroge l'endpoint de ses réglages : une liste vide ou une
    // route muette laisse la saisie libre, comme le repli Copilot du classique.
    const listed = await mailApi.serverLlmModels().catch(() => []);
    const ids = [...new Set(listed.map((model) => model.id.trim()))].filter((id) => id !== "").sort();
    if (ids.length > 0) return ids;
    if (providerOf(config) === "copilot") return copilotModels();
    throw new Error("Aucun modèle proposé par le serveur");
  }
  if (providerOf(config) === "copilot") {
    try {
      const listed = await mailApi.copilotModels();
      const ids = [...new Set(listed.map((model) => model.id.trim()))].filter((id) => id !== "").sort();
      if (ids.length > 0) return ids;
    } catch {
      // repli : la liste statique garde la saisie libre utilisable hors ligne
    }
    return copilotModels();
  }
  if (providerOf(config) === "vertex") {
    return [...VERTEX_MODELS];
  }
  const base = config.endpoint.trim().replace(/\/+$/, "");
  if (base === "") throw new Error("Endpoint du modèle requis pour charger la liste");
  const response = await llmFetch(`${base}/models`, {
    method: "GET",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${config.apiKey.trim()}`,
      "x-opencode-session": opencodeSession(),
    },
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Liste des modèles indisponible (${response.status})${detail.trim() ? ` · ${detail.trim().slice(0, 200)}` : ""}`,
    );
  }
  const data = (await response.json().catch(() => null)) as { data?: unknown } | null;
  if (data === null || !Array.isArray(data.data)) {
    throw new Error("Réponse inattendue de l'endpoint : { data: [{ id }] } attendu");
  }
  const ids = data.data
    .map((entry) =>
      typeof entry === "object" && entry !== null && typeof (entry as { id?: unknown }).id === "string"
        ? (entry as { id: string }).id.trim()
        : "",
    )
    .filter((id) => id !== "");
  if (ids.length === 0) throw new Error("Aucun modèle proposé par cet endpoint");
  return [...new Set(ids)].sort();
}

/** Test de connexion depuis les réglages : un aller-retour minimal, borné dans le temps. */
export async function llmProbe(config: LlmConfig): Promise<string> {
  if (providerOf(config) === "copilot") {
    const session = await refreshCopilotSession();
    if (!session.connected) throw new Error(NOT_CONNECTED);
    return session.login ? `Compte GitHub connecté · ${session.login}` : "Compte GitHub connecté";
  }
  if (aiServerMode() || providerOf(config) === "vertex") {
    // L'aller-retour se fait depuis le démon/serveur, avec ses réglages et ses identifiants.
    const reply = await mailApi.serverLlmProbe();
    if (!reply.ok) throw new Error(reply.error?.trim() || "le serveur n'a pas joint le modèle");
    const model = reply.model?.trim();
    return model ? `Modèle joignable · ${model}` : "Modèle joignable";
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT);
  try {
    return await llmChat(
      config,
      "Tu vérifies une configuration. Réponds uniquement « OK ».",
      "Réponds OK",
      controller.signal,
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("Délai dépassé : le modèle n'a pas répondu en 20 s");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
