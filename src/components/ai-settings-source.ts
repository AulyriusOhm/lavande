import { useEffect, useState } from "react";
import { errorText, mailApi } from "@/lib/api";
import type { ApiDecisionPublicConfig, ApiLlmConfig } from "@/lib/api";
import { refreshServerLlmReady, providerOf, type LlmConfig } from "@/lib/llm";
import type { DecisionConfig } from "@/lib/decision";
import { toApiDecisionConfig } from "@/lib/triage";

/**
 * Source des réglages IA pour les deux écrans Réglages (PC et mobile) : mêmes
 * champs et même rendu, seule l'origine des valeurs change.
 *
 * Mode classique et démo : rien ne bouge, les réglages vivent dans les
 * préférences de l'appareil (`prefs.llm`, `prefs.decision`) et le démon local
 * garde sa propre copie de la config décision.
 *
 * Webmail : le serveur fait foi (`/api/ai/llm/config`, `/api/ai/decision/config`)
 * — c'est lui qui appelle le modèle. Il garde la clé API au coffre et ne la
 * renvoie jamais : l'écran n'affiche qu'un drapeau, la saisie reste un
 * brouillon qui part au prochain enregistrement.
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
  const webmail = mailApi.webmail;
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