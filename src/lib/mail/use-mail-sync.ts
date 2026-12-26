import { useCallback, useEffect, useRef, useState } from "react";
import { ALL_ACCOUNTS } from "@/lib/accounts";
import type { FolderId } from "@/lib/mail";
import { poolMap } from "@/lib/utils";
import { usePrefs } from "@/lib/prefs";
import { mailApi, errorText } from "@/lib/api";
import { folderTargets, syncNotice } from "@/lib/mail-backend";
import { isComposeWindow } from "@/lib/compose-bus";
import type { Notify } from "@/lib/mail/use-mail-notices";
import type { MailStoreValue } from "@/lib/store";

type Options = Pick<MailStoreValue,
  "mode" | "phase" | "account" | "accounts" | "mailAccounts" | "folder" | "folderRecords"
> & {
  targets: { accountId: string; path: string }[];
  mailSyncOn: boolean;
  mailsInPerimeter: (accountId: string | undefined) => boolean;
  setRevision: React.Dispatch<React.SetStateAction<number>>;
  notify: Notify;
  readOnlyBlocked: () => boolean;
};

export function useMailSync({
  mode, phase, account, accounts, mailAccounts, folder, folderRecords, targets, mailSyncOn,
  mailsInPerimeter, setRevision, notify, readOnlyBlocked,
}: Options) {
  const prefs = usePrefs();
  const [pendingSyncs, setPendingSyncs] = useState(0);
  const syncing = pendingSyncs > 0;

  // Auto-sync à la première visite d'un dossier (uniquement réception en boîte unifiée).
  const autoSyncedRef = useRef<Set<string>>(new Set());
  const markAutoSynced = useCallback((accountId: string, path: string) => {
    autoSyncedRef.current.add(`${accountId}:${path}`);
  }, []);

  useEffect(() => {
    if (mode !== "api" || !mailSyncOn || phase !== "ready" || isComposeWindow()) return;
    const scoped =
      folder === "unified"
        ? targets.filter(
            (target) =>
              folderRecords.find(
                (record) => record.accountId === target.accountId && record.path === target.path,
              )?.role === "inbox",
          )
        : targets;
    const due = scoped.filter((target) => mailsInPerimeter(target.accountId));
    if (due.length === 0) return;
    const key = due.map((t) => `${t.accountId}:${t.path}`).sort().join("|");
    if (autoSyncedRef.current.has(key)) return;
    autoSyncedRef.current.add(key);
    setPendingSyncs((count) => count + 1);
    poolMap(due, 2, (t) => mailApi.sync(t.accountId, t.path))
      .then(() => setRevision((value) => value + 1))
      .catch(() => {
        // Synchro de confort en arrière-plan : muette en cas d'échec pour ne pas
        // dupliquer la notice du chargement des fils. L'état vide propose « Synchroniser ».
      })
      .finally(() => setPendingSyncs((count) => count - 1));
  }, [mailsInPerimeter, mailSyncOn, mode, phase, targets, folder, folderRecords, setRevision]);

  const runSync = useCallback(
    (due: { accountId: string; path: string }[]) => {
      setPendingSyncs((count) => count + 1);
      poolMap(due, 2, (target) => mailApi.sync(target.accountId, target.path))
        .then((results) => {
          const reports = results.flatMap((result) => result.reports);
          notify(syncNotice(reports));
          setRevision((value) => value + 1);
        })
        .catch((error: unknown) => notify(`Synchro impossible · ${errorText(error)}`))
        .finally(() => setPendingSyncs((count) => count - 1));
    },
    [notify, setRevision],
  );

  const syncFolder = useCallback(() => {
    if (readOnlyBlocked()) return;
    if (mode !== "api") {
      notify("Mode démo : la synchronisation est simulée.");
      return;
    }
    if (targets.length === 0) {
      notify(
        accounts.length > 0 && mailAccounts.length === 0
          ? "Mails hors périmètre de ce compte · synchronisation ignorée"
          : "Choisis un dossier à synchroniser.",
      );
      return;
    }
    const due = targets.filter((target) => mailsInPerimeter(target.accountId));
    if (due.length === 0) {
      notify("Mails hors périmètre de ce compte · synchronisation ignorée");
      return;
    }
    runSync(due);
  }, [
    accounts,
    mailAccounts,
    mailsInPerimeter,
    mode,
    notify,
    readOnlyBlocked,
    runSync,
    targets,
  ]);

  const syncFolderAt = useCallback(
    (role: FolderId, path: string | null) => {
      if (readOnlyBlocked()) return;
      if (mode !== "api") {
        notify("Mode démo : la synchronisation est simulée.");
        return;
      }
      const scoped = folderTargets(
        folderRecords,
        account === ALL_ACCOUNTS ? mailAccounts.map((entry) => entry.id) : account ? [account] : [],
        role,
        path ?? undefined,
        prefs.mergedFolders,
      );
      const due = scoped.filter((target) => mailsInPerimeter(target.accountId));
      if (due.length === 0) {
        notify("Mails hors périmètre de ce compte · synchronisation ignorée");
        return;
      }
      runSync(due);
    },
    [
      account,
      folderRecords,
      mailAccounts,
      mailsInPerimeter,
      mode,
      notify,
      prefs.mergedFolders,
      readOnlyBlocked,
      runSync,
    ],
  );

  return { markAutoSynced, syncing, syncFolder, syncFolderAt };
}
