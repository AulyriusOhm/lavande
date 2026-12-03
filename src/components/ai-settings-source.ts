import { useEffect, useRef, useState } from "react";
import { errorText, mailApi } from "@/lib/api";
import type { ApiDecisionPublicConfig, ApiLlmConfig } from "@/lib/api";
import { aiServerMode } from "@/lib/ai-server";
import { refreshServerLlmReady, providerOf, type LlmConfig } from "@/lib/llm";
import { DEFAULT_DECISION, type DecisionConfig } from "@/lib/decision";
import { connectionReady } from "@/lib/connection";
import { subscribeEvents } from "@/lib/sse";
import { toApiDecisionConfig } from "@/lib/triage";

/**
 * Source des réglages IA pour les deux écrans Réglages (PC et mobile) : mêmes
 * champs et même rendu, seule l'origine des valeurs change.
 *
 * Mode classique et démo : rien ne bouge, les réglages vivent dans les
 * préférences de l'appareil (`prefs.llm`, `prefs.decision`) et le démon local
 * garde sa propre copie de la config décision.
 *
 * Webmail et poste appairé (mode remote) : le serveur fait foi
 * (`/api/ai/llm/config`, `/api/ai/decision/config`) — c'est lui qui appelle le
 * modèle. Il garde la clé API au coffre et ne la renvoie jamais : l'écran
 * n'affiche qu'un drapeau, la saisie reste un brouillon qui part au prochain
 * enregistrement.
 */

/** Le PUT attend la fin d'une rafale de frappe : une requête par caractère serait du bruit. */
const SERVER_AI_DELAY = 350;

export type AiSettingsSource = {
  /** Webmail : les valeurs viennent du serveur et les écritures y retournent. */
  webmail: boolean;
  llm: LlmConfig;
  /** Une clé est enregistrée côté serveur ; sa valeur n'est jamais connue du front. */
  llmHasKey: boolean;
  patchLlm: (patch: Partial<LlmConfig>) => void;
  clearLlmKey: () => void;
  decision: DecisionConfig;
  patchDecision: (patch: Partial<DecisionConfig>) => void;
};

type Options = {
  /** Réglages de l'appareil, seuls utilisés hors webmail. */
  llm: LlmConfig;
  setLlm: (patch: Partial<LlmConfig>) => void;
  decision: DecisionConfig;
  setDecision: (patch: Partial<DecisionConfig>) => void;
  /** Le démon local tient sa copie de la config décision (mode API hors webmail). */
  daemon: boolean;
};

/** Réglages publics du serveur : la clé API n'en fait pas partie. */
const llmFromServer = (config: ApiLlmConfig): LlmConfig => ({
  endpoint: config.endpoint,
  model: config.model,
  provider: config.provider,
  apiKey: "",
  copilotClientId: config.copilotClientId ?? "",
});

const llmToServer = (config: LlmConfig): ApiLlmConfig => ({
  endpoint: config.endpoint,
  model: config.model,
  provider: providerOf(config),
  copilotClientId: config.copilotClientId ?? "",
});

const decisionFromServer = (remote: ApiDecisionPublicConfig): DecisionConfig => ({
  enabled: remote.enabled,
  provider: remote.provider,
  protocol: remote.protocol,
  endpoint: remote.endpoint,
  model: remote.model,
  authHeader: remote.auth_header,
  apiKey: "",
  daemonHasKey: remote.has_api_key,
  thresholds: {
    llmEscalate: remote.thresholds.llm_escalate,
    category: remote.thresholds.category,
    security: remote.thresholds.security,
    folder: remote.thresholds.folder,
  },
  customCategories: remote.custom_categories.map((category) => ({
    id: category.id,
    name: category.name,
    description: category.description,
    color: category.color,
    excludeFromPriority: category.exclude_from_priority,
    allowNotifications: category.allow_notifications,
    cleanupEligible: category.cleanup_eligible,
  })),
  defaultInboxFilter: remote.default_inbox_filter,
  notifMode: remote.notif_mode,
  preSendGuard: remote.pre_send_guard,
  totpPopup: remote.totp_popup,
  spamEnabled: remote.spam_enabled,
  trustedSenders: remote.trusted_senders,
  trustedDomains: remote.trusted_domains,
  recentMailCount: remote.recent_mail_count,
  preloadBodyCount: remote.preload_body_count ?? DEFAULT_DECISION.preloadBodyCount,
  notifTags: remote.notif_tags ?? {},
  rspamdEnabled: remote.rspamd_enabled ?? false,
  rspamdUrl: remote.rspamd_url ?? "http://127.0.0.1:11333",
  rspamdThreshold: remote.rspamd_threshold ?? 6,
  rspamdMoveToSpam: remote.rspamd_move_to_spam ?? true,
  rspamdPhishingAlerts: remote.rspamd_phishing_alerts ?? true,
  rspamdLearnOnMove: remote.rspamd_learn_on_move ?? true,
});

/** Ce que le serveur attend pour un PUT : la config entière, la clé à part. */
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
  /** Copie serveur en cours d'édition : `null` tant que le serveur n'a pas répondu. */
  const [remoteLlm, setRemoteLlm] = useState<LlmConfig | null>(null);
  const [llmHasKey, setLlmHasKey] = useState(false);
  const [llmClear, setLlmClear] = useState(false);
  /** Éditions et dernières écritures confirmées : un écart vaut « à envoyer ». */
  const [llmVersion, setLlmVersion] = useState(0);
  const [llmSavedVersion, setLlmSavedVersion] = useState(0);
  const [remoteDecision, setRemoteDecision] = useState<DecisionConfig | null>(null);
  const [decisionVersion, setDecisionVersion] = useState(0);
  const [decisionSavedVersion, setDecisionSavedVersion] = useState(0);
  /** Saisie non encore partie : un document reçu par SSE ne l'écrase pas. */
  const pending = useRef({ llm: false, decision: false });
  pending.current = {
    llm: llmVersion !== llmSavedVersion,
    decision: decisionVersion !== decisionSavedVersion,
  };

  // Le serveur fait foi : ses réglages remplacent ceux de l'appareil au montage.
  useEffect(() => {
    if (!webmail) return;
    let alive = true;
    void mailApi
      .serverLlmConfig()
      .then((remote) => {
        if (!alive) return;
        setLlmHasKey(remote.has_api_key);
        setRemoteLlm((current) => current ?? llmFromServer(remote.config));
      })
      .catch((error: unknown) => {
        console.warn(`réglages IA illisibles sur le serveur : ${errorText(error)}`);
      });
    void mailApi
      .decisionConfig()
      .then((remote) => {
        if (!alive) return;
        setRemoteDecision((current) => current ?? decisionFromServer(remote));
      })
      .catch((error: unknown) => {
        console.warn(`config décision illisible sur le serveur : ${errorText(error)}`);
      });
    return () => {
      alive = false;
    };
  }, [webmail]);

  // Le serveur peut réécrire sa config (autre appareil, route serveur) : les deux
  // routes préviennent par SSE et l'écran relit. Une saisie en cours garde la main,
  // elle repart par le PUT et le prochain événement la remplacera.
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
          setRemoteDecision(decisionFromServer(remote));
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

  // Hors webmail, seul le drapeau de clé du démon local se relit.
  useEffect(() => {
    if (webmail || !daemon) return;
    let alive = true;
    void mailApi
      .decisionConfig()
      .then((remote) => {
        if (alive) setDecision({ daemonHasKey: remote.has_api_key });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [webmail, daemon, setDecision]);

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
          // Seule la clé réellement envoyée disparaît du brouillon.
          setRemoteLlm((current) =>
            current === null || current.apiKey === "" || current.apiKey !== config.apiKey
              ? current
              : { ...current, apiKey: "" },
          );
          if (clear) setLlmClear(false);
          setLlmSavedVersion(version);
          // `llmReady` est un drapeau mémorisé : il se relit après chaque écriture.
          void refreshServerLlmReady();
        })
        .catch((error: unknown) => {
          setLlmSavedVersion(version);
          console.warn(`réglages IA non enregistrés sur le serveur : ${errorText(error)}`);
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
        })
        .catch((error: unknown) => {
          setDecisionSavedVersion(version);
          console.warn(`config décision non enregistrée sur le serveur : ${errorText(error)}`);
        });
    }, SERVER_AI_DELAY);
    return () => window.clearTimeout(timer);
  }, [webmail, decisionVersion, decisionSavedVersion, remoteDecision]);

  const patchLlm = (patch: Partial<LlmConfig>) => {
    if (!webmail) {
      setLlm(patch);
      return;
    }
    setRemoteLlm((current) => ({ ...(current ?? llm), ...patch }));
    if (patch.apiKey !== undefined && patch.apiKey.trim() !== "") setLlmClear(false);
    setLlmVersion((version) => version + 1);
  };

  const clearLlmKey = () => {
    if (!webmail) {
      setLlm({ apiKey: "" });
      return;
    }
    setRemoteLlm((current) => (current === null ? current : { ...current, apiKey: "" }));
    setLlmClear(true);
    setLlmVersion((version) => version + 1);
  };

  const patchDecision = (patch: Partial<DecisionConfig>) => {
    if (!webmail) {
      const next = { ...decision, ...patch };
      setDecision(patch);
      if (!daemon) return;
      void mailApi
        .saveDecisionConfig(toApiDecisionConfig(next, { apiKey: patch.apiKey?.trim() || undefined }))
        .then((saved) => {
          setDecision({
            daemonHasKey: saved.has_api_key,
            ...(saved.has_api_key && patch.apiKey?.trim() ? { apiKey: "" } : {}),
          });
        })
        .catch(() => undefined);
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
  };
}