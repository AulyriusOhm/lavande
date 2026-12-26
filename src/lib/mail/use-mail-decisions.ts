import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Mail } from "@/lib/mail";
import { usePrefs } from "@/lib/prefs";
import { usePlanning } from "@/lib/planning-store";
import { allTeamMembers } from "@/lib/team";
import { decisionMailDocId, syncedDecisionDocs } from "@/lib/ai-sync";
import { decisionDomain, decisionReady, withoutSpamCategory, type MailDecision } from "@/lib/decision";
import { decisionDb, decisionMailKey } from "@/lib/decision-db";
import { DEMO_DECISIONS_ON, buildDemoDecisions } from "@/lib/demo-decisions";
import {
  fromApiDecision,
  indexDecisions,
  normalizeTrustedDomain,
  normalizeTrustedSender,
  senderDomain,
  stableDecisionKey,
  toApiDecision,
  fromApiDecisionConfig,
  toApiDecisionConfig,
  triageRecentMails,
} from "@/lib/triage";
import { mailApi, errorText } from "@/lib/api";
import { subscribeEvents } from "@/lib/sse";
import { demoReadOnly } from "@/lib/mail-backend";
import { isComposeWindow } from "@/lib/compose-bus";
import type { Notify } from "@/lib/mail/use-mail-notices";
import type { MailStoreValue } from "@/lib/store";

type Options = Pick<MailStoreValue, "mode" | "phase"> & {
  notify: Notify;
  readOnlyBlocked: () => boolean;
};

export function useMailDecisions({ mode, phase, notify, readOnlyBlocked }: Options) {
  const prefs = usePrefs();
  const planning = usePlanning();
  const [cachedDecisions, setDecisions] = useState<Record<string, MailDecision>>(() =>
    mode === "demo" && DEMO_DECISIONS_ON ? buildDemoDecisions() : {},
  );
  const [rspamdEnabled, setRspamdEnabled] = useState(false);
  const [serverConfig, setServerConfig] = useState<typeof prefs.decision | null>(null);
  // Garder les décisions brutes : la configuration peut arriver après le cache local.
  const decisions = useMemo(() => {
    const active = mode === "api" && rspamdEnabled;
    let visible = cachedDecisions;
    for (const [key, item] of Object.entries(cachedDecisions)) {
      const normalized = withoutSpamCategory(item, prefs.decision.spamEnabled, active);
      if (normalized === item) continue;
      if (visible === cachedDecisions) visible = { ...cachedDecisions };
      visible[key] = normalized;
    }
    return visible;
  }, [cachedDecisions, mode, prefs.decision.spamEnabled, rspamdEnabled]);
  const decisionsRef = useRef(decisions);
  decisionsRef.current = decisions;
  const [daemonDecisionReady, setDaemonDecisionReady] = useState(false);

  const decisionIndex = useMemo(() => indexDecisions(decisions), [decisions]);
  const decisionPrefsRef = useRef(prefs.decision);
  decisionPrefsRef.current = prefs.decision;

  const importedSyncKeys = useRef(new Set<string>());
  const [triagePendingKeys, setTriagePendingKeys] = useState<ReadonlySet<string>>(() => new Set());

  const trustSender = useCallback(
    (email: string) => {
      if (readOnlyBlocked()) return;
      const normalized = normalizeTrustedSender(email);
      if (!normalized) return;
      if (mode !== "api") {
        const current = decisionPrefsRef.current;
        if (!current.trustedSenders.includes(normalized)) {
          prefs.setDecision({ trustedSenders: [...current.trustedSenders, normalized] });
        }
        notify(`Expéditeur approuvé · ${normalized}`);
        return;
      }
      void (async () => {
        // En mode API/webmail la config locale n'est pas hydratée du serveur :
        // relire la config serveur avant d'ajouter, sinon le PUT écrase la liste
        // (et le reste de la config) avec une copie locale périmée.
        const base = fromApiDecisionConfig(await mailApi.decisionConfig());
        if (!base.trustedSenders.includes(normalized)) {
          const nextList = [...base.trustedSenders, normalized];
          prefs.setDecision({ trustedSenders: nextList });
          await mailApi.saveDecisionConfig(
            toApiDecisionConfig({ ...base, trustedSenders: nextList }),
          );
        }
        notify(`Expéditeur approuvé · ${normalized}`);
      })().catch((error) => notify(`Approbation impossible · ${errorText(error)}`));
    },
    [mode, notify, prefs, readOnlyBlocked],
  );

  const trustDomain = useCallback(
    (emailOrDomain: string) => {
      if (readOnlyBlocked()) return;
      const domain =
        emailOrDomain.includes("@") && !emailOrDomain.trim().startsWith("@")
          ? senderDomain(emailOrDomain)
          : normalizeTrustedDomain(emailOrDomain);
      if (!domain) return;
      if (mode !== "api") {
        const current = decisionPrefsRef.current;
        if (!current.trustedDomains.includes(domain)) {
          prefs.setDecision({ trustedDomains: [...current.trustedDomains, domain] });
        }
        notify(`Domaine approuvé · ${domain}`);
        return;
      }
      void (async () => {
        const base = fromApiDecisionConfig(await mailApi.decisionConfig());
        if (!base.trustedDomains.includes(domain)) {
          const nextList = [...base.trustedDomains, domain];
          prefs.setDecision({ trustedDomains: nextList });
          await mailApi.saveDecisionConfig(
            toApiDecisionConfig({ ...base, trustedDomains: nextList }),
          );
        }
        notify(`Domaine approuvé · ${domain}`);
      })().catch((error) => notify(`Approbation impossible · ${errorText(error)}`));
    },
    [mode, notify, prefs, readOnlyBlocked],
  );

  const mergeDecisions = useCallback((items: MailDecision[]) => {
    if (items.length === 0) return;
    setDecisions((current) => {
      let changed = false;
      const next = { ...current };
      for (const item of items) {
        const key = decisionMailKey(item.accountId, item.folderPath, item.uid);
        const existing = next[key];
        if (!existing || item.decidedAt >= existing.decidedAt) {
          if (existing !== item) {
            next[key] = item;
            changed = true;
          }
        }
      }
      return changed ? next : current;
    });
  }, []);

  useEffect(() => {
    if (isComposeWindow()) return;
    let cancelled = false;
    void decisionDb()
      .listDecisions()
      .then((cached) => {
        if (!cancelled && cached.length > 0) mergeDecisions(cached);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mergeDecisions]);

  useEffect(() => {
    if (mode !== "api" || phase !== "ready" || isComposeWindow()) return;
    let revision = 0;
    const reload = () => {
      setServerConfig(null);
      const request = ++revision;
      void mailApi
        .decisionConfig()
        .then((cfg) => {
          if (request !== revision || typeof cfg?.ready !== "boolean") return;
          setDaemonDecisionReady(cfg.ready);
          setRspamdEnabled(cfg.rspamd_enabled === true);
          if (cfg.thresholds) setServerConfig(fromApiDecisionConfig(cfg));
        })
        .catch(() => {});
    };
    reload();
    const stream = subscribeEvents({ handlers: { "decision-config-updated": reload } });
    return () => {
      revision++;
      stream.close();
    };
  }, [mode, phase]);

  useEffect(() => {
    if (mode !== "api" || phase !== "ready" || isComposeWindow()) return;
    let cancelled = false;
    void mailApi
      .listDecisions({ limit: 500 })
      .then((items) => {
        if (cancelled || !Array.isArray(items) || items.length === 0) return;
        const converted = items.map(fromApiDecision);
        void decisionDb().putDecisions(converted).catch(() => {});
        mergeDecisions(converted);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mergeDecisions, mode, phase]);

  const [syncRev, setSyncRev] = useState(0);
  useEffect(
    () => planning.engine.subscribe(() => setSyncRev((value) => value + 1)),
    [planning.engine],
  );
  const syncDocs = useMemo(
    () => planning.engine.getState().docs,
    [planning.engine, syncRev],
  );

  useEffect(() => {
    if (isComposeWindow()) return;
    const synced = syncedDecisionDocs(syncDocs);
    if (synced.length === 0) return;
    const unseen = synced.filter((item) => {
      const token = `${stableDecisionKey(item)}:${item.decidedAt}`;
      return !importedSyncKeys.current.has(token);
    });
    if (unseen.length === 0) return;
    for (const item of unseen) {
      importedSyncKeys.current.add(`${stableDecisionKey(item)}:${item.decidedAt}`);
    }
    void decisionDb().putDecisions(unseen).catch(() => {});
    mergeDecisions(unseen);
    if (mode === "api") {
      void mailApi.importDecisions(unseen.map(toApiDecision)).catch(() => {});
    }
  }, [mergeDecisions, mode, syncDocs]);

  const publishDecisionSync = useCallback(
    (dec: MailDecision) => {
      if (!prefs.sync.enabled || demoReadOnly || !planning.engine.canEmit()) return;
      const id = decisionMailDocId(stableDecisionKey(dec));
      if (planning.engine.readOnly("ai", id)) return;
      planning.engine.emitLocal("ai", id, {
        accountId: dec.accountId,
        folderPath: dec.folderPath,
        uid: dec.uid,
        ...(dec.messageId ? { messageId: dec.messageId } : {}),
        contentHash: dec.contentHash,
        schemaVersion: dec.schemaVersion,
        model: dec.model,
        ...(dec.description ? { description: dec.description } : {}),
        category: dec.category,
        categoryConf: dec.categoryConf,
        categoryProbs: dec.categoryProbs,
        urgency: dec.urgency,
        needsReply: dec.needsReply,
        hasTask: dec.hasTask,
        hasEvent: dec.hasEvent,
        security: dec.security,
        securityConf: dec.securityConf,
        cleanupScore: dec.cleanupScore,
        ...(dec.assignee ? { assignee: dec.assignee } : {}),
        ...(typeof dec.assigneeConf === "number" ? { assigneeConf: dec.assigneeConf } : {}),
        ...(dec.totpCode ? { totpCode: dec.totpCode } : {}),
        ...(dec.totpService ? { totpService: dec.totpService } : {}),
        ...(dec.suggestedFolder ? { suggestedFolder: dec.suggestedFolder } : {}),
        ...(typeof dec.suggestedFolderConf === "number"
          ? { suggestedFolderConf: dec.suggestedFolderConf }
          : {}),
        decidedAt: dec.decidedAt,
      });
    },
    [planning.engine, prefs.sync.enabled],
  );

  const isDecisionReady = decisionReady(prefs.decision) || daemonDecisionReady;
  const hasDecisionLayer = isDecisionReady || Object.keys(decisions).length > 0;

  const triageMails = useCallback(
    async (targetMails: Mail[], force = false, limit?: number) => {
      if (mode !== "api" || !isDecisionReady || targetMails.length === 0) return;
      const teamMembers = allTeamMembers(prefs).map((member) => member.name);
      const pending = new Set<string>();
      const releasePending = () => {
        if (pending.size === 0) return;
        const done = new Set(pending);
        pending.clear();
        setTriagePendingKeys((current) => {
          const next = new Set(current);
          for (const key of done) next.delete(key);
          return next;
        });
      };
      try {
        const triaged = await triageRecentMails({
          mails: targetMails,
          existingDecisions: decisionsRef.current,
          teamMembers,
          force,
          limit: limit ?? prefs.decision.recentMailCount,
          db: decisionDb(),
          domain: decisionDomain(prefs.decision),
          publishSynced: publishDecisionSync,
          onPendingKeys: (keys) => {
            for (const key of keys) pending.add(key);
            setTriagePendingKeys((current) => new Set([...current, ...keys]));
          },
        });
        if (triaged.length > 0) mergeDecisions(triaged);
      } catch {
        // Un échec réseau du modèle de décision ne bloque jamais la boîte mail.
      } finally {
        releasePending();
      }
    },
    [isDecisionReady, mergeDecisions, mode, prefs, publishDecisionSync],
  );

  return {
    decisionPrefsRef, mergeDecisions, decisions, isDecisionReady, triagePendingKeys, trustSender,
    trustDomain, triageMails, decisionIndex, hasDecisionLayer, publishDecisionSync,
    serverConfig: mode === "api" && phase === "ready" ? serverConfig : null,
  };
}
