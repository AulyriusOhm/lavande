import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ALL_ACCOUNTS } from "@/lib/accounts";
import type { Mail } from "@/lib/mail";
import { activeMergedFolder, isFolderHidden, usePrefs } from "@/lib/prefs";
import { ApiError, mailApi, errorText } from "@/lib/api";
import { hydrateBodies, listCacheKey, readListCache, scheduleWriteListCache } from "@/lib/offline-cache";
import { isTransientBackendFailure } from "@/lib/use-mailbox-recovery";
import { outboxGeneration, replayRevision } from "@/lib/outbox";
import { folderTargets, PREVIEW_PENDING, RECEPTION_ROLES, threadToMails } from "@/lib/mail-backend";
import type { FolderRecord } from "@/lib/mail-backend";
import { isComposeWindow } from "@/lib/compose-bus";
import { usePendingMutations } from "@/lib/mail/use-pending-mutations";
import type { Notify } from "@/lib/mail/use-mail-notices";
import type { MailStoreValue } from "@/lib/store";

const PAGE_SIZE = 50;

/** La borne de la route des aperçus, par dossier et par requête. */
const PREVIEW_BATCH = 50;

function previewKeyOf(accountId: string, folderPath: string, uid: number): string {
  return `${accountId}\u0000${folderPath}\u0000${uid}`;
}

type PreviewGroup = { accountId: string; folderPath: string; uids: number[] };

/** Mails sans aperçu groupés par dossier (max 50), en ignorant les UIDs déjà demandés. */
function pendingPreviews(mails: Mail[], attempted: Set<string>): PreviewGroup[] {
  const groups = new Map<string, PreviewGroup>();
  const newestFirst = [...mails].sort((left, right) => (right.timestamp ?? 0) - (left.timestamp ?? 0));
  for (const mail of newestFirst) {
    const source = mail.source;
    if (!source || mail.bodyFetched || mail.pgp === "encrypted") continue;
    if (mail.preview !== PREVIEW_PENDING) continue;
    if (attempted.has(previewKeyOf(source.accountId, source.folderPath, source.uid))) continue;
    const path = `${source.accountId}\u0000${source.folderPath}`;
    const group = groups.get(path) ?? {
      accountId: source.accountId,
      folderPath: source.folderPath,
      uids: [],
    };
    if (group.uids.length >= PREVIEW_BATCH) continue;
    group.uids.push(source.uid);
    groups.set(path, group);
  }
  return [...groups.values()];
}

type Options = Pick<MailStoreValue,
  "mode" | "phase" | "account" | "mailAccounts" | "folder" | "folderPath" | "folderStructure" | "folderRecords"
> & {
  folderRecordIndex: Map<string, FolderRecord>;
  liveMails: React.RefObject<Mail[]>;
  setMails: React.Dispatch<React.SetStateAction<Mail[]>>;
  revision: number;
  finishListRefresh: (success: boolean) => void;
  notify: Notify;
};

export function useMailList({
  mode, phase, account, mailAccounts, folder, folderPath, folderStructure, folderRecords,
  folderRecordIndex, liveMails, setMails, revision, finishListRefresh, notify,
}: Options) {
  const prefs = usePrefs();
  const activeEnvId = prefs.resolvedEnvironment.id;
  const {
    mutationEpochRef, filterPendingRemovals, clearSettled, beginFlag, endFlag, beginRemoval, endRemoval,
  } = usePendingMutations();
  /** Mails des dossiers analysés par l'IA : lus pour eux-mêmes, hors du dossier consulté. */
  const [aiSourceMails, setAiSourceMails] = useState<Mail[]>([]);

  const [threadsLoading, setThreadsLoading] = useState(false);
  /** Dernière synchro servie depuis le cache de lecture (`null` : liste venue du serveur). */
  const [offlineAt, setOfflineAt] = useState<number | null>(null);
  /** UIDs d'aperçu déjà demandés au démon : jamais deux fois le même. */
  const previewAttempts = useRef(new Set<string>());
  const [pages, setPages] = useState(1);
  const loadedPage = useRef<{ key: string; pages: number } | null>(null);
  const lastCacheKeyRef = useRef<string | null>(null);

  const [hasMore, setHasMore] = useState(false);

  // Une sonde de compte (Zimbra, par exemple) ne doit pas relancer la pagination du dossier ouvert.
  const unifiedAccounts = account === ALL_ACCOUNTS ? mailAccounts : null;
  const accountAllowed = unifiedAccounts !== null || mailAccounts.some((entry) => entry.id === account);
  const targets = useMemo(() => {
    if (mode !== "api" || !account || !accountAllowed) return [];
    const loaded = folderTargets(
      folderRecords,
      unifiedAccounts ? unifiedAccounts.map((entry) => entry.id) : [account],
      folder,
      folderPath ?? undefined,
      prefs.mergedFolders,
    );
    return folder === "unified"
      ? loaded.filter((target) => !isFolderHidden(prefs.hiddenFolders, target.accountId, target.path))
      : loaded;
  }, [mode, folderRecords, account, accountAllowed, unifiedAccounts, folder, folderPath, prefs.hiddenFolders, prefs.mergedFolders]);

  /** Priorité : `aiFolders` explicite, sinon dossier fusionné activé, sinon réception par défaut. */
  const aiTargets = useMemo(() => {
    if (mode !== "api") return [];
    const next: { accountId: string; path: string }[] = [];
    const seen = new Set<string>();
    for (const entry of mailAccounts) {
      const wanted = entry.aiFolders;
      const merged = activeMergedFolder(prefs.mergedFolders, entry.id);
      const records = folderStructure.filter((record) => record.accountId === entry.id);
      const selected =
        wanted !== null && wanted !== undefined
          ? records.filter((record) => wanted.includes(record.path))
          : merged
            ? records.filter((record) => merged.folders.includes(record.path))
            : records.filter((record) => RECEPTION_ROLES.includes(record.role));
      for (const record of selected) {
        const key = `${entry.id}:${record.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ accountId: entry.id, path: record.path });
      }
    }
    return next;
  }, [mode, mailAccounts, folderStructure, prefs.mergedFolders]);

  // La portée IA se lit à part de la liste affichée : elle couvre les dossiers
  // choisis par le compte, quel que soit le dossier consulté.
  useEffect(() => {
    if (mode !== "api" || phase !== "ready" || isComposeWindow()) return;
    if (aiTargets.length === 0) {
      setAiSourceMails([]);
      return;
    }
    let cancelled = false;
    Promise.allSettled(
      aiTargets.map((target) => mailApi.threads(target.accountId, target.path, PAGE_SIZE, 0)),
    ).then((results) => {
      if (cancelled) return;
      const loaded = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      setAiSourceMails(
        loaded.flatMap((threads) =>
          threads.flatMap((thread) => threadToMails(thread, folderStructure, folderRecordIndex)),
        ),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [mode, phase, aiTargets, folderStructure, folderRecordIndex, revision]);

  useEffect(() => {
    if (mode !== "api" || (phase !== "ready" && phase !== "offline") || isComposeWindow()) {
      finishListRefresh(false);
      return;
    }
    if (targets.length === 0) {
      setOfflineAt(null);
      setThreadsLoading(false);
      setMails([]);
      setHasMore(false);
      finishListRefresh(true);
      return;
    }
    let cancelled = false;
    let succeeded = false;
    const fetchEpoch = mutationEpochRef.current;
    const generation = outboxGeneration();
    const replay = replayRevision();
    const previewRuns: { keys: string[]; done: boolean }[] = [];
    setThreadsLoading(true);
    const scopeFor = (id: string) => JSON.stringify([prefs.environments.enabled ? activeEnvId : null, id]);
    const cacheKey = listCacheKey(scopeFor(account), folder, folderPath);
    // La clé « tous les comptes » reste la même quand un compte est désactivé.
    const readScopedCache = () => {
      const cached = readListCache(cacheKey) ?? (folder === "inbox" && account !== ALL_ACCOUNTS
        ? readListCache(listCacheKey(scopeFor(ALL_ACCOUNTS), "unified", null)) : null);
      if (!cached) return null;
      const allowed = new Set(targets.map(({ accountId, path }) => `${accountId}\u0000${path}`));
      const mails = cached.mails.filter(({ account, source }) => {
        if (!source || account !== source.accountId) return false;
        const path = `${source.accountId}\u0000${source.folderPath}`;
        const generation = folderRecordIndex.get(path)?.uidValidity;
        return allowed.has(path) && (!generation || source.uidValidity === generation);
      });
      if (mails.length === 0) return null;
      return { at: cached.at, mails: hydrateBodies(filterPendingRemovals(mails, fetchEpoch)) };
    };
    const listKey = JSON.stringify([cacheKey, targets]);
    if (phase === "offline") {
      lastCacheKeyRef.current = listKey;
      const cached = readScopedCache();
      setMails(cached?.mails ?? []);
      setOfflineAt(cached?.at ?? null);
      setHasMore(false);
      setThreadsLoading(false);
      finishListRefresh(false);
      return;
    }
    const key = `${revision}:${listKey}`;
    const previous = loadedPage.current;
    const append = previous?.key === key && previous.pages + 1 === pages;
    if (!append && lastCacheKeyRef.current !== listKey) {
      lastCacheKeyRef.current = listKey;
      setOfflineAt(null);
      setMails(readScopedCache()?.mails ?? []);
    }
    const start = append ? pages - 1 : 0;
    const count = pages - start;
    const requests = targets.flatMap((target) =>
      Array.from({ length: count }, (_, page) =>
        mailApi.threads(target.accountId, target.path, PAGE_SIZE, (start + page) * PAGE_SIZE),
      ),
    );
    Promise.allSettled(requests)
      .then((results) => {
        // Une écriture rejouée a retiré ses drapeaux optimistes et déclenché une nouvelle lecture.
        if (cancelled || generation !== outboxGeneration() || replay !== replayRevision()) return;
        const loaded = results.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
        const failed = results.find(
          (result): result is PromiseRejectedResult => result.status === "rejected",
        );
        if (append && failed) {
          notify(errorText(failed.reason));
          setPages(start);
          return;
        }
        if (loaded.length === 0 && failed) {
          const cached = results.every((r) => r.status === "rejected" && isTransientBackendFailure(r.reason))
            ? readScopedCache() : null;
          setMails(cached?.mails ?? []);
          setHasMore(false);
          setOfflineAt(cached?.at ?? null);
          if (!cached) notify(errorText(failed.reason));
          return;
        }
        loadedPage.current = failed ? null : { key, pages };
        const incoming = loaded.flatMap((threads) =>
          threads.flatMap((thread) => threadToMails(thread, folderRecords, folderRecordIndex)),
        );
        const merged = new Map((append ? liveMails.current : []).map((mail) => [mail.id, mail]));
        for (const mail of incoming) {
          if (!merged.has(mail.id)) merged.set(mail.id, mail);
        }
        const loadedMails = filterPendingRemovals([...merged.values()], fetchEpoch);

        clearSettled(fetchEpoch);
        setMails(loadedMails);
        setOfflineAt(null);
        if (!failed) scheduleWriteListCache(cacheKey, loadedMails);
        succeeded = true;
        const previewGroups = pendingPreviews(loadedMails, previewAttempts.current);
        if (previewGroups.length > 0) {
          const previewJobs = previewGroups.map((group) => {
            const keys = group.uids.map((uid) =>
              previewKeyOf(group.accountId, group.folderPath, uid),
            );
            for (const key of keys) previewAttempts.current.add(key);
            const run = { keys, done: false };
            previewRuns.push(run);
            return mailApi
              .previews(group.accountId, group.folderPath, group.uids)
              .then((entries) => {
                run.done = true;
                return { group, entries };
              })
              .catch(() => {
                run.done = true;
                return { group, entries: [] as { uid: number; preview: string }[] };
              });
          });
          void Promise.all(previewJobs).then((settled) => {
            if (cancelled) {
              for (const run of previewRuns) {
                for (const key of run.keys) previewAttempts.current.delete(key);
              }
              return;
            }
            const filled = new Map<string, string>();
            for (const { group, entries } of settled) {
              for (const entry of entries) {
                filled.set(
                  previewKeyOf(group.accountId, group.folderPath, entry.uid),
                  entry.preview,
                );
              }
            }
            if (filled.size === 0) return;
            setMails((current) =>
              current.map((mail) => {
                if (mail.preview !== PREVIEW_PENDING || !mail.source) return mail;
                const preview = filled.get(
                  previewKeyOf(mail.source.accountId, mail.source.folderPath, mail.source.uid),
                );
                return preview === undefined ? mail : { ...mail, preview };
              }),
            );
          });
        }
        setHasMore(
          targets.some((_, index) => {
            const last = results[index * count + count - 1];
            return last !== undefined && last.status === "fulfilled" && last.value.length === PAGE_SIZE;
          }),
        );
        if (failed) {
          const transient =
            failed.reason instanceof ApiError &&
            (failed.reason.kind === "network" || failed.reason.kind === "timeout");
          if (transient) {
            console.warn("actualisation partielle des dossiers :", errorText(failed.reason));
            notify("Certains dossiers n'ont pas pu être actualisés (connexion instable)");
          } else {
            notify(errorText(failed.reason));
          }
        }
      })
      .finally(() => {
        if (!cancelled) {
          setThreadsLoading(false);
          finishListRefresh(succeeded);
        }
      });
    return () => {
      cancelled = true;
      for (const run of previewRuns) {
        if (run.done) continue;
        for (const key of run.keys) previewAttempts.current.delete(key);
      }
    };
  }, [
    mode, phase, targets, pages, account, folder, folderPath, folderRecords, folderRecordIndex,
    revision, notify, filterPendingRemovals, clearSettled, finishListRefresh, liveMails, setMails,
    mutationEpochRef, activeEnvId, prefs.environments.enabled,
  ]);

  const resetPaging = useCallback(() => {
    setPages(1);
    setHasMore(false);
  }, []);
  const scope = JSON.stringify([account, folder, folderPath]);
  const [scopeKey, setScopeKey] = useState(scope);
  if (scope !== scopeKey) {
    setScopeKey(scope);
    resetPaging();
  }

  const loadMore = useCallback(() => {
    if (!hasMore || threadsLoading) return;
    setPages(pages + 1);
  }, [hasMore, threadsLoading, pages]);

  return {
    resetPaging, threadsLoading, offlineAt, pages, hasMore, loadMore, targets,
    aiSourceMails, beginFlag, endFlag, beginRemoval, endRemoval,
  };
}
