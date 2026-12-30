import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { categoryColorStyle } from "@/components/category-manager-sheet";
import { resolveDefaultFilter, type InboxFilter } from "@/components/inbox-summary";
import type { Account } from "@/lib/accounts";
import { cleanupScope, countCleanupByFilter } from "@/lib/cleanup";
import {
  decisionReady,
  isExcludedFromPriority,
  isPhishing,
  matchesCustomCategory,
  type CustomCategory,
  type DecisionConfig,
  type DecisionThresholds,
  type MailDecision,
} from "@/lib/decision";
import { decisionDb, decisionMailKey, type CleanupReview } from "@/lib/decision-db";
import { folderLabel, type FolderId, type Mail } from "@/lib/mail";
import type { FolderOption, FolderRecord } from "@/lib/mail-backend";
import type { Prefs } from "@/lib/prefs";
import { threadReplyStatus, type ThreadReplyStatus } from "@/lib/reply-status";
import { teamContextOf } from "@/lib/team";
import { threadsInFolder, type Thread } from "@/lib/threads";
import {
  applyTrustRules,
  inboxGroup,
  inboxGroupForFilter,
  inboxSmartCounts,
  indexDecisions,
  triageDecisionFor,
} from "@/lib/triage";

export function focusMailRow(container: HTMLElement | null, id: string | null, scroll = true) {
  if (!id || !container) return;
  const row = Array.from(container.querySelectorAll<HTMLElement>("[data-mail-row]")).find(
    (element) => element.dataset.mailRow === id,
  );
  if (!row) return;
  row.focus({ preventScroll: true });
  if (scroll) row.scrollIntoView?.({ block: "nearest" });
}

export function resolveSummaryFolderPath(
  folderRecords: readonly FolderRecord[],
  mail: Mail,
  target: string,
): string {
  const accId = mail.source?.accountId ?? mail.account;
  const match = folderRecords.find(
    (record) => record.accountId === accId && (record.path === target || record.name === target),
  );
  return match?.path ?? target;
}

export function buildDecisionBadges(
  decision: MailDecision | null | undefined,
  mail: Mail,
  decisionThresholds: DecisionThresholds,
  customCategories: readonly CustomCategory[],
  replyStatus: ThreadReplyStatus | null,
): { label: string; className: string }[] {
  if (!decision) return [];
  const badges: { label: string; className: string }[] = [];
  if (isPhishing(decision, decisionThresholds)) {
    badges.push({
      label: "Suspect",
      className: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
    });
  }
  if (decision.urgency >= 2.0) {
    badges.push({
      label: "Urgent",
      className: "bg-amber-500/14 text-amber-700 dark:text-amber-300",
    });
  }
  if (decision.needsReply >= decisionThresholds.category && !mail.answered && !replyStatus) {
    badges.push({
      label: "À répondre",
      className: "bg-accent-soft text-accent-ink",
    });
  }
  const customCat = customCategories.find((cat) => matchesCustomCategory(decision.category, cat.id));
  if (customCat) {
    badges.push({
      label: customCat.name,
      className: categoryColorStyle(customCat.color).pill,
    });
  }
  return badges;
}

export function useInboxView({
  mails,
  account,
  folder,
  folderPath,
  folderOptions,
  accountById,
  decisions,
  decisionPrefs,
  teamContext,
  isDecisionReady,
  triagePendingKeys,
  openMail,
  cleanupEnabled = true,
  cleanupRefreshKey,
  onFolderChange,
}: {
  mails: Mail[];
  account: string;
  folder: FolderId;
  folderPath: string | null;
  folderOptions: readonly FolderOption[];
  accountById: (id: string) => Account | undefined;
  decisions: Record<string, MailDecision>;
  decisionPrefs: DecisionConfig;
  teamContext: Prefs["teamContext"];
  isDecisionReady: boolean;
  triagePendingKeys: ReadonlySet<string>;
  openMail: Mail | null;
  cleanupEnabled?: boolean;
  cleanupRefreshKey: unknown;
  onFolderChange?: () => void;
}) {
  const smartActive = decisionReady(decisionPrefs) || Object.keys(decisions).length > 0;
  const reception = folder === "inbox" || folder === "unified" || folder === "merged";

  const defaultFilter = () =>
    reception
      ? resolveDefaultFilter(
          decisionPrefs.defaultInboxFilter,
          smartActive,
          decisionPrefs.customCategories,
        )
      : ("all" as InboxFilter);

  const [filter, setFilter] = useState<InboxFilter>(defaultFilter);
  const userPickedFilter = useRef(false);
  const [cursor, setCursor] = useState<number | null>(null);
  const onFolderChangeRef = useRef(onFolderChange);
  onFolderChangeRef.current = onFolderChange;

  const selectFilter = useCallback((next: InboxFilter) => {
    userPickedFilter.current = true;
    setFilter(next);
  }, []);

  useEffect(() => {
    userPickedFilter.current = false;
    onFolderChangeRef.current?.();
    setFilter(
      reception
        ? resolveDefaultFilter(
            decisionPrefs.defaultInboxFilter,
            smartActive,
            decisionPrefs.customCategories,
          )
        : "all",
    );
  }, [folder, folderPath, account]);

  useEffect(() => {
    if (userPickedFilter.current) return;
    setFilter(
      reception
        ? resolveDefaultFilter(
            decisionPrefs.defaultInboxFilter,
            smartActive,
            decisionPrefs.customCategories,
          )
        : "all",
    );
  }, [reception, smartActive, decisionPrefs.defaultInboxFilter, decisionPrefs.customCategories]);

  useEffect(() => {
    setCursor(null);
  }, [filter, folder, folderPath, account]);

  const threads = useMemo(() => threadsInFolder(mails, folder, account), [mails, folder, account]);
  const heading =
    folderOptions.find(
      (entry) => entry.id === folder && (entry.id !== "other" || entry.path === folderPath),
    )?.label ?? folderLabel(folder);

  const counts = useMemo(() => {
    let unread = 0;
    let starred = 0;
    let attachments = 0;
    let encrypted = 0;
    for (const thread of threads) {
      if (thread.unread > 0) unread += 1;
      if (thread.starred) starred += 1;
      if (thread.attachments > 0) attachments += 1;
      if (thread.encrypted > 0) encrypted += 1;
    }
    return { unread, starred, attachments, encrypted };
  }, [threads]);

  const decisionIndex = useMemo(() => indexDecisions(decisions), [decisions]);
  const decisionForThread = useCallback(
    (thread: Thread): MailDecision | undefined => {
      const primary = triageDecisionFor(
        thread.primary,
        decisionIndex.byKey,
        decisionIndex.byMessageId,
      );
      if (primary) return applyTrustRules(primary, thread.primary.email, decisionPrefs);
      for (const msg of thread.messages) {
        const hit = triageDecisionFor(msg, decisionIndex.byKey, decisionIndex.byMessageId);
        if (hit) return applyTrustRules(hit, msg.email, decisionPrefs);
      }
      return undefined;
    },
    [decisionIndex, decisionPrefs],
  );

  const decisionPendingFor = useCallback(
    (thread: Thread) => {
      const source = thread.primary.source;
      if (!isDecisionReady || !source) return false;
      if (triageDecisionFor(thread.primary, decisionIndex.byKey, decisionIndex.byMessageId)) {
        return false;
      }
      return triagePendingKeys.has(
        decisionMailKey(source.accountId, source.folderPath, source.uid),
      );
    },
    [decisionIndex, isDecisionReady, triagePendingKeys],
  );

  const replyStatusFor = useCallback(
    (thread: Thread): ThreadReplyStatus | null => {
      if (folder === "sent" || folder === "drafts") return null;
      return threadReplyStatus(thread, {
        selfEmail: accountById(thread.primary.account)?.email,
        team: teamContextOf({ teamContext }, thread.primary.account),
      });
    },
    [accountById, folder, teamContext],
  );

  const isThreadAnswered = useCallback(
    (thread: Thread) => Boolean(thread.primary.answered || replyStatusFor(thread)),
    [replyStatusFor],
  );

  const smartCounts = useMemo(
    () =>
      inboxSmartCounts(smartActive ? threads : [], decisionForThread, {
        customCategories: decisionPrefs.customCategories,
        thresholds: decisionPrefs.thresholds,
        answered: isThreadAnswered,
      }),
    [
      smartActive,
      threads,
      decisionForThread,
      decisionPrefs.customCategories,
      decisionPrefs.thresholds,
      isThreadAnswered,
    ],
  );
  const activeGroup = inboxGroupForFilter(filter);

  const [cleanupReviews, setCleanupReviews] = useState<CleanupReview[]>([]);
  const [cleanupProtected, setCleanupProtected] = useState<string[]>([]);

  useEffect(() => {
    if (!smartActive || !cleanupEnabled) return;
    let cancelled = false;
    const db = decisionDb();
    Promise.all([db.listCleanupReviews(), db.listProtectedSenders()])
      .then(([loadedReviews, loadedProtected]) => {
        if (cancelled) return;
        setCleanupReviews(loadedReviews);
        setCleanupProtected(loadedProtected);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [smartActive, cleanupEnabled, cleanupRefreshKey]);

  const cleanupMails = useMemo(() => cleanupScope(mails, account), [mails, account]);
  const cleanupCount = useMemo(
    () =>
      smartActive
        ? countCleanupByFilter(
            cleanupMails,
            decisions,
            cleanupReviews,
            cleanupProtected,
            decisionPrefs.thresholds,
            Date.now(),
            decisionPrefs.customCategories,
          ).all
        : 0,
    [
      smartActive,
      cleanupMails,
      decisions,
      cleanupReviews,
      cleanupProtected,
      decisionPrefs.thresholds,
      decisionPrefs.customCategories,
    ],
  );

  const visible = useMemo(
    () =>
      threads.filter((thread) => {
        if (filter === "unread") return thread.unread > 0;
        if (filter === "starred") return thread.starred;
        if (filter === "encrypted") return thread.encrypted > 0;
        if (filter === "attachments") return thread.attachments > 0;
        if (filter === "all") return true;
        const dec = decisionForThread(thread);
        if (filter === "priority") {
          return !isExcludedFromPriority(dec, decisionPrefs.customCategories);
        }
        if (!dec) return false;
        if (filter === "needs_reply") {
          return dec.needsReply >= decisionPrefs.thresholds.category && !isThreadAnswered(thread);
        }
        if (filter.startsWith("group:")) {
          const group = inboxGroup(filter.slice("group:".length));
          return Boolean(group?.tags.includes(dec.category));
        }
        if (filter.startsWith("tag:")) return dec.category === filter.slice("tag:".length);
        if (filter.startsWith("custom:")) {
          return matchesCustomCategory(dec.category, filter.slice("custom:".length));
        }
        return true;
      }),
    [
      threads,
      filter,
      decisionForThread,
      decisionPrefs.customCategories,
      decisionPrefs.thresholds.category,
      isThreadAnswered,
    ],
  );

  const currentIndex = useMemo(() => {
    if (openMail) {
      const index = visible.findIndex((thread) =>
        thread.messages.some((message) => message.id === openMail.id),
      );
      if (index >= 0) return index;
    }
    return cursor;
  }, [openMail, visible, cursor]);
  const selectedThreadId = currentIndex === null ? null : (visible[currentIndex]?.id ?? null);

  return {
    smartActive,
    reception,
    filter,
    selectFilter,
    cursor,
    setCursor,
    threads,
    heading,
    counts,
    decisionIndex,
    decisionForThread,
    decisionPendingFor,
    replyStatusFor,
    smartCounts,
    activeGroup,
    cleanupMails,
    cleanupCount,
    visible,
    currentIndex,
    selectedThreadId,
  };
}
