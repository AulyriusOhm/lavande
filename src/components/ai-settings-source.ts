import { useEffect, useRef, useState } from "react";
import { errorText, mailApi } from "@/lib/api";
import type { ApiLlmConfig } from "@/lib/api";
import { aiServerMode } from "@/lib/ai-server";
import { refreshCopilotSession } from "@/lib/copilot";
import { refreshServerLlmReady, setServerLlmReady, providerOf, type LlmConfig } from "@/lib/llm";
import { type DecisionConfig } from "@/lib/decision";
import { connectionReady } from "@/lib/connection";
import { subscribeEvents } from "@/lib/sse";
import { fromApiDecisionConfig, toApiDecisionConfig } from "@/lib/triage";

/**
 * Source des réglages IA partagée (PC/mobile) : préférences locales en mode classique/démo,
 * serveur (`/api/ai/*`) en webmail ou poste appairé (clé API jamais renvoyée au front).
 */

const SERVER_AI_DELAY = 350;

export type AiSettingsSource = {
  webmail: boolean;
  llm: LlmConfig;
  llmHasKey: boolean;
  patchLlm: (patch: Partial<LlmConfig>) => void;
  clearLlmKey: () => void;
  decision: DecisionConfig;
  patchDecision: (patch: Partial<DecisionConfig>) => void;
  llmSaveError: string | null;
  decisionSaveError: string | null;
};

type Options = {
  llm: LlmConfig;
  setLlm: (patch: Partial<LlmConfig>) => void;
  decision: DecisionConfig;
  setDecision: (patch: Partial<DecisionConfig>) => void;
  daemon: boolean;
};

const llmFromServer = (config: ApiLlmConfig): LlmConfig => ({
  endpoint: config.endpoint,
  model: config.model,
  provider: config.provider,
  apiKey: "",
  copilotClientId: config.copilotClientId ?? "",
  ...(config.vertexProject?.trim() ? { vertexProject: config.vertexProject.trim() } : {}),
  ...(config.vertexLocation?.trim() ? { vertexLocation: config.vertexLocation.trim() } : {}),
});

const llmToServer = (config: LlmConfig): ApiLlmConfig => ({
  endpoint: config.endpoint,
  model: config.model,
  provider: providerOf(config),
  copilotClientId: config.copilotClientId ?? "",
  ...(config.vertexProject?.trim() ? { vertexProject: config.vertexProject.trim() } : {}),
  ...(config.vertexLocation?.trim() ? { vertexLocation: config.vertexLocation.trim() } : {}),
});

const llmPutPayload = (config: LlmConfig, clearKey: boolean) => ({
  config: llmToServer(config),
  ...(config.apiKey.trim() ? { api_key: config.apiKey.trim() } : {}),
  ...(clearKey ? { clear_api_key: true } : {}),
});

export function useAiSettingsSource({
  llm,
  setLlm,
  decision,
  setDecision,
  daemon,
}: Options): AiSettingsSource {
  const webmail = aiServerMode();
  const [remoteLlm, setRemoteLlm] = useState<LlmConfig | null>(null);
  const [llmHasKey, setLlmHasKey] = useState(false);
  const [llmClear, setLlmClear] = useState(false);
  const [llmVersion, setLlmVersion] = useState(0);
  const [llmSavedVersion, setLlmSavedVersion] = useState(0);
  const [llmSaveError, setLlmSaveError] = useState<string | null>(null);
  const [remoteDecision, setRemoteDecision] = useState<DecisionConfig | null>(null);
  const [decisionVersion, setDecisionVersion] = useState(0);
  const [decisionSavedVersion, setDecisionSavedVersion] = useState(0);
  const [decisionSaveError, setDecisionSaveError] = useState<string | null>(null);
  // Évite qu'un événement SSE écrase une saisie locale non encore envoyée.
  const pending = useRef({ llm: false, decision: false });
  pending.current = {
    llm: llmVersion !== llmSavedVersion,
    decision: decisionVersion !== decisionSavedVersion,
  };

  useEffect(() => {
    if (!webmail) return;
    let alive = true;
    void mailApi
      .serverLlmConfig()
      .then((remote) => {
        if (!alive) return;
        setLlmHasKey(remote.has_api_key);
        setRemoteLlm((current) => current ?? llmFromServer(remote.config));
        setServerLlmReady(remote.ready);
        if (remote.config.provider === "copilot") {
          void refreshCopilotSession().catch(() => undefined);
        }
      })
      .catch((error: unknown) => {
        console.warn(`réglages IA illisibles sur le serveur : ${errorText(error)}`);
      });
    void mailApi
      .decisionConfig()
      .then((remote) => {
        if (!alive) return;
        setRemoteDecision((current) => current ?? fromApiDecisionConfig(remote));
      })
      .catch((error: unknown) => {
        console.warn(`config décision illisible sur le serveur : ${errorText(error)}`);
      });
    return () => {
      alive = false;
    };
  }, [webmail]);

  useEffect(() => {
    if (!webmail) return;
    let stream: { close: () => void } | null = null;
    let closed = false;

    const reloadLlm = () => {
      if (closed || pending.current.llm) return;
      void mailApi
        .serverLlmConfig()
        .then((remote) => {
          if (closed || pending.current.llm) return;
          setLlmHasKey(remote.has_api_key);
          setRemoteLlm(llmFromServer(remote.config));
          setServerLlmReady(remote.ready);
          if (remote.config.provider === "copilot") {
            void refreshCopilotSession().catch(() => undefined);
          }
          void refreshServerLlmReady();
        })
        .catch((error: unknown) => {
          console.warn(`réglages IA illisibles sur le serveur : ${errorText(error)}`);
        });
    };

    const reloadDecision = () => {
      if (closed || pending.current.decision) return;
      void mailApi
        .decisionConfig()
        .then((remote) => {
          if (closed || pending.current.decision) return;
          setRemoteDecision(fromApiDecisionConfig(remote));
        })
        .catch((error: unknown) => {
          console.warn(`config décision illisible sur le serveur : ${errorText(error)}`);
        });
    };

    void connectionReady.then(() => {
      if (closed) return;
      stream = subscribeEvents({
        handlers: {
          "llm-config-updated": reloadLlm,
          "decision-config-updated": reloadDecision,
        },
      });
    });
    return () => {
      closed = true;
      stream?.close();
    };
  }, [webmail]);

  useEffect(() => {
    if (webmail || !daemon) return;
    let alive = true;
    void mailApi
      .decisionConfig()
      .then((remote) => {
        if (alive) setDecision({ daemonHasKey: remote.has_api_key });
      })
      .catch(() => undefined);
    if (providerOf(llm) === "vertex") {
      void mailApi
        .serverLlmConfig()
        .then((remote) => {
          if (!alive) return;
          setLlmHasKey(remote.has_api_key);
          setServerLlmReady(remote.ready);
        })
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, [webmail, daemon, setDecision, llm.provider]);

  useEffect(() => {
    if (!webmail || remoteLlm === null || llmVersion === llmSavedVersion) return;
    const version = llmVersion;
    const config = remoteLlm;
    const clear = llmClear;
    const timer = window.setTimeout(() => {
      void mailApi
        .serverLlmPutConfig(llmPutPayload(config, clear))
        .then((saved) => {
          setLlmHasKey(saved.has_api_key);
          setRemoteLlm((current) =>
            current === null || current.apiKey === "" || current.apiKey !== config.apiKey
              ? current
              : { ...current, apiKey: "" },
          );
          if (clear) setLlmClear(false);
          setLlmSaveError(null);
          setLlmSavedVersion(version);
          void refreshServerLlmReady();
        })
        .catch((error: unknown) => {
          const message = errorText(error);
          setLlmSaveError(`Réglages IA non enregistrés · ${message}`);
          console.warn(`réglages IA non enregistrés sur le serveur : ${message}`);
        });
    }, SERVER_AI_DELAY);
    return () => window.clearTimeout(timer);
  }, [webmail, llmVersion, llmSavedVersion, llmClear, remoteLlm]);

  useEffect(() => {
    if (!webmail || remoteDecision === null || decisionVersion === decisionSavedVersion) return;
    const version = decisionVersion;
    const config = remoteDecision;
    const timer = window.setTimeout(() => {
      void mailApi
        .saveDecisionConfig(
          toApiDecisionConfig(config, config.apiKey.trim() ? { apiKey: config.apiKey.trim() } : undefined),
        )
        .then((saved) => {
          setRemoteDecision((current) =>
            current === null || current.apiKey !== config.apiKey
              ? current
              : { ...current, apiKey: "", daemonHasKey: saved.has_api_key },
          );
          setDecisionSavedVersion(version);
          setDecisionSaveError(null);
        })
        .catch((error: unknown) => {
          const message = errorText(error);
          setDecisionSaveError(`Config décision non enregistrée · ${message}`);
          console.warn(`config décision non enregistrée sur le serveur : ${message}`);
        });
    }, SERVER_AI_DELAY);
    return () => window.clearTimeout(timer);
  }, [webmail, decisionVersion, decisionSavedVersion, remoteDecision]);

  const localLlmTimerRef = useRef<number | null>(null);
  const localDecisionTimerRef = useRef<number | null>(null);
  const localLlmKeyRef = useRef(llm.apiKey);
  localLlmKeyRef.current = llm.apiKey;
  const localDecisionKeyRef = useRef(decision.apiKey);
  localDecisionKeyRef.current = decision.apiKey;

  useEffect(
    () => () => {
      if (localLlmTimerRef.current !== null) window.clearTimeout(localLlmTimerRef.current);
      if (localDecisionTimerRef.current !== null) window.clearTimeout(localDecisionTimerRef.current);
    },
    [],
  );

  const patchLlm = (patch: Partial<LlmConfig>) => {
    if (!webmail) {
      const next = { ...llm, ...patch };
      if (patch.apiKey !== undefined) localLlmKeyRef.current = patch.apiKey;
      setLlm(patch);
      if (daemon && providerOf(next) === "vertex") {
        if (localLlmTimerRef.current !== null) window.clearTimeout(localLlmTimerRef.current);
        const sentKey = next.apiKey;
        localLlmTimerRef.current = window.setTimeout(() => {
          localLlmTimerRef.current = null;
          void mailApi
            .serverLlmPutConfig(llmPutPayload(next, false))
            .then((saved) => {
              setLlmHasKey(saved.has_api_key);
              setServerLlmReady(saved.ready);
              setLlmSaveError(null);
              if (saved.has_api_key && sentKey.trim() && localLlmKeyRef.current === sentKey) {
                setLlm({ apiKey: "" });
              }
            })
            .catch((error: unknown) => {
              setLlmSaveError(`Config IA non enregistrée · ${errorText(error)}`);
            });
        }, SERVER_AI_DELAY);
      }
      return;
    }
    setRemoteLlm((current) => ({ ...(current ?? llm), ...patch }));
    if (patch.apiKey !== undefined && patch.apiKey.trim() !== "") setLlmClear(false);
    setLlmVersion((version) => version + 1);
  };

  const clearLlmKey = () => {
    if (!webmail) {
      if (localLlmTimerRef.current !== null) window.clearTimeout(localLlmTimerRef.current);
      localLlmKeyRef.current = "";
      setLlm({ apiKey: "" });
      if (daemon && providerOf(llm) === "vertex") {
        void mailApi
          .serverLlmPutConfig(llmPutPayload({ ...llm, apiKey: "" }, true))
          .then((saved) => {
            setLlmHasKey(saved.has_api_key);
            setServerLlmReady(saved.ready);
            setLlmSaveError(null);
          })
          .catch((error: unknown) => {
            setLlmSaveError(`Config IA non enregistrée · ${errorText(error)}`);
          });
      }
      return;
    }
    setRemoteLlm((current) => (current === null ? current : { ...current, apiKey: "" }));
    setLlmClear(true);
    setLlmVersion((version) => version + 1);
  };

  const patchDecision = (patch: Partial<DecisionConfig>) => {
    if (!webmail) {
      const next = { ...decision, ...patch };
      if (patch.apiKey !== undefined) localDecisionKeyRef.current = patch.apiKey;
      setDecision(patch);
      if (!daemon) return;
      if (localDecisionTimerRef.current !== null) window.clearTimeout(localDecisionTimerRef.current);
      const sentKey = next.apiKey;
      localDecisionTimerRef.current = window.setTimeout(() => {
        localDecisionTimerRef.current = null;
        void mailApi
          .saveDecisionConfig(toApiDecisionConfig(next, { apiKey: sentKey.trim() || undefined }))
          .then((saved) => {
            setDecisionSaveError(null);
            setDecision({
              daemonHasKey: saved.has_api_key,
              ...(saved.has_api_key && sentKey.trim() && localDecisionKeyRef.current === sentKey
                ? { apiKey: "" }
                : {}),
            });
          })
          .catch((error: unknown) => {
            setDecisionSaveError(`Config décision non enregistrée · ${errorText(error)}`);
          });
      }, SERVER_AI_DELAY);
      return;
    }
    setRemoteDecision((current) => ({ ...(current ?? decision), ...patch }));
    setDecisionVersion((version) => version + 1);
  };

  return {
    webmail,
    llm: webmail ? (remoteLlm ?? llm) : llm,
    llmHasKey,
    patchLlm,
    clearLlmKey,
    decision: webmail ? (remoteDecision ?? decision) : decision,
    patchDecision,
    llmSaveError,
    decisionSaveError,
  };
}