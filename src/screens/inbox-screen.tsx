import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Archive, Check, ChevronDown, ChevronRight, ChevronUp, Copy, CornerUpLeft, ExternalLink, Folder, FolderInput, Inbox, KeyRound, Layers, Loader2, Menu, PenLine, Plus, RefreshCw, RotateCcw, Search, Send, ShieldAlert, ShieldCheck, SlidersHorizontal, Sparkles, Tag, Trash2, WandSparkles, X, type LucideIcon } from "lucide-react";
import type { FolderId, Mail } from "@/lib/mail";
import { folderLabel } from "@/lib/mail";
import { currentPeriod, ISO_DAY, summarySourceLabel, type SummaryRef } from "@/lib/summary";
import { dueToneFor, formatDueDate } from "@/lib/tasks";
import { threadsInFolder, type Thread } from "@/lib/threads";
import { decisionMailKey } from "@/lib/decision-db";
import { ALL_ACCOUNTS, type Account } from "@/lib/accounts";
import {
  decisionReady,
  isExcludedFromPriority,
  matchesCustomCategory,
  type CustomCategory,
  type DecisionThresholds,
  type MailDecision,
} from "@/lib/decision";
import { cleanupScope, countCleanupByFilter } from "@/lib/cleanup";
import { decisionDb, type CleanupReview } from "@/lib/decision-db";
import {
  applyTrustRules,
  eventDraftFromMail,
  INBOX_FILTER_TAGS,
  inboxChipEntries,
  inboxGroup,
  inboxGroupForFilter,
  inboxSmartCounts,
  inboxTagLabel,
  indexDecisions,
  summaryDecisionMeta,
  taskDraftFromMail,
  triageDecisionFor,
} from "@/lib/triage";
import { openExternal } from "@/lib/open-external";
import type { NewEventDraft } from "@/screens/new-event-sheet";
import type { NewTaskDraft } from "@/screens/new-task-sheet";
import { formatTotpCode } from "@/components/totp-popup";
import briseWave from "@/assets/brise-wave.svg";
import { usePrefs, type MailDensity, type MailPreview, type MailPreviewStyle } from "@/lib/prefs";
import { useInboxPaging } from "@/lib/use-inbox-paging";
import { useMailStore } from "@/lib/store";
import type { MailNavigation } from "@/lib/app-shortcuts";
import { accentContrast, useOptionalTheme } from "@/lib/theme";
import { BrandMark } from "@/components/brand-mark";
import { clockOf, cn, initials } from "@/lib/utils";
import { ThreadRow } from "@/components/thread-row";
import { EmptyTrashButton } from "@/components/empty-trash";
import { HiddenFoldersRail } from "@/components/folder-row";
import { useFolderTree } from "@/components/folder-tree";
import {
  CategoryManagerSheet,
  categoryColorStyle,
  isCategoriesOnboarded,
  markCategoriesOnboarded,
} from "@/components/category-manager-sheet";
import { moveFolderPath } from "@/lib/folder-tree";
import { threadReplyStatus } from "@/lib/reply-status";
import { teamContextOf } from "@/lib/team";

type Filter =
  | "all"
  | "unread"
  | "starred"
  | "attachments"
  | "encrypted"
  | "priority"
  | "needs_reply"
  | `group:${string}`
  | `tag:${string}`
  | `custom:${string}`;

function resolveDefaultFilter(
  configured: string,
  smartActive: boolean,
  customCategories: readonly CustomCategory[],
): Filter {
  if (!configured || configured === "all") return "all";
  if (!smartActive) return "all";
  if (configured === "priority" || configured === "needs_reply") return configured;
  if (configured.startsWith("group:")) {
    return inboxGroup(configured.slice("group:".length)) ? (configured as Filter) : "all";
  }
  // Vues héritées enregistrées avant les groupes : un tag nu devient un filtre fin.
  const tag = configured.startsWith("tag:") ? configured.slice("tag:".length) : configured;
  if (INBOX_FILTER_TAGS.has(tag)) return `tag:${tag}`;
  if (configured.startsWith("custom:")) {
    const id = configured.slice("custom:".length);
    if (customCategories.some((cat) => cat.id === id)) {
      return `custom:${id}`;
    }
  }
  return "all";
}

type FilterItem = { id: Filter; label: string; count?: number };

const QUICK_FILTERS = ["group:activite", "group:lecture", "tag:calendar_invite"];
const FILTER_BUTTON = "focus-ring inline-flex min-h-[33px] max-w-full shrink-0 items-center gap-[5px] rounded-[9px] border border-line bg-surface-2 px-[11px] text-[11.5px] font-[650] text-ink-soft aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-accent-ink";

const SUMMARY_CHIP =
  "focus-ring relative inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-[10.5px] font-bold text-ink-soft transition-colors duration-200 before:absolute before:-inset-y-2 before:inset-x-0 before:rounded-full before:content-['']";
const SUMMARY_CHIP_FILLED =
  "focus-ring relative inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-accent px-2.5 text-[10.5px] font-bold text-accent-contrast transition-colors duration-200 before:absolute before:-inset-y-2 before:inset-x-0 before:rounded-full before:content-['']";
const SUMMARY_CHIP_DONE =
  "inline-flex h-7 shrink-0 cursor-default items-center gap-1 rounded-full border border-accent-ring/60 bg-accent-soft px-2.5 text-[10.5px] font-bold text-accent-ink";
const SUMMARY_DUE_TONE: Record<ReturnType<typeof dueToneFor>, string> = {
  late: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
  soon: "bg-amber-500/14 text-amber-700 dark:text-amber-300",
  soft: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  none: "bg-surface-2 text-ink-muted",
};

function summaryClock(mail: Mail) {
  return typeof mail.timestamp === "number" ? clockOf(mail.timestamp) : mail.time;
}

function SummaryTitle({ label, count }: { label: string; count: number }) {
  return (
    <div className="mb-1 flex items-center gap-1.5 px-0.5 text-[9.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
      <span>{label}</span>
      <span className="rounded-full bg-surface px-1.5 py-0.5 text-[9.5px] font-bold tracking-normal text-ink-soft tabular-nums">
        {count}
      </span>
    </div>
  );
}

type InboxThreadRowProps = {
  thread: Thread;
  delay: number;
  showAccount: boolean;
  showFolder: boolean;
  density: MailDensity;
  preview: MailPreview;
  previewStyle: MailPreviewStyle;
  decisionPending: boolean;
  decision: MailDecision | undefined;
  decisionThresholds: DecisionThresholds;
  customCategories: readonly CustomCategory[];
  accountById: (id: string) => Account | undefined;
  decisionReady: boolean;
  swipeLeft: ReturnType<typeof usePrefs>["swipeLeft"];
  swipeRight: ReturnType<typeof usePrefs>["swipeRight"];
  teamContext: ReturnType<typeof usePrefs>["teamContext"];
  onOpen: (mail: Mail) => void;
  onToggleStar: (id: string) => void;
  onMailAction: (kind: "delete" | "archive" | "read", mail: Mail) => void;
  onReply: (mail: Mail) => void;
  onNotSpam?: (mail: Mail) => void;
  onRestore?: (mail: Mail) => void;
  onOpenMenu?: (mail: Mail) => void;
};

const InboxThreadRow = memo(function InboxThreadRow({
  thread,
  delay,
  showAccount,
  showFolder,
  density,
  preview,
  previewStyle,
  decisionPending,
  decision,
  decisionThresholds,
  customCategories,
  accountById,
  decisionReady,
  swipeLeft,
  swipeRight,
  teamContext,
  onOpen,
  onToggleStar,
  onMailAction,
  onReply,
  onNotSpam,
  onRestore,
  onOpenMenu,
}: InboxThreadRowProps) {
  const mail = thread.primary;
  return (
    <ThreadRow
      thread={thread}
      delay={delay}
      showAccount={showAccount}
      showFolder={showFolder}
      density={density}
      preview={preview}
      previewStyle={previewStyle}
      decisionPending={decisionPending}
      decision={decision}
      decisionThresholds={decisionThresholds}
      customCategories={customCategories}
      accountById={accountById}
      decisionReady={decisionReady}
      swipeLeft={swipeLeft}
      swipeRight={swipeRight}
      teamContext={teamContext}
      onOpen={() => onOpen(mail)}
      onToggleStar={() => onToggleStar(mail.id)}
      onDelete={() => onMailAction("delete", mail)}
      onArchive={() => onMailAction("archive", mail)}
      onToggleRead={() => onMailAction("read", mail)}
      onReply={() => onReply(mail)}
      onNotSpam={onNotSpam ? () => onNotSpam(mail) : undefined}
      onRestore={onRestore ? () => onRestore(mail) : undefined}
      onLongPress={onOpenMenu ? () => onOpenMenu(mail) : undefined}
    />
  );
});

export function InboxScreen({
  mails,
  account,
  folder,
  active,
  navigationRef,
  onOpenAccounts,
  onOpenFolders,
  onOpen,
  onToggleStar,
  onSearch,
  onMailAction,
  onReply,
  onNotSpam,
  onRestore,
  onForward,
  onOpenMenu,
  onOpenCleanup,
  onPlanMail,
  onScheduleMail,
}: {
  mails: Mail[];
  account: string;
  folder: FolderId;
  active: boolean;
  navigationRef: RefObject<MailNavigation | null>;
  onOpenAccounts: () => void;
  onOpenFolders: () => void;
  onOpen: (mail: Mail) => void;
  onToggleStar: (id: string) => void;
  onSearch: () => void;
  onMailAction: (kind: "delete" | "archive" | "read", mail: Mail) => void;
  onReply: (mail: Mail) => void;
  onForward?: (mail: Mail) => void;
  onNotSpam?: (mail: Mail) => void;
  onRestore?: (mail: Mail) => void;
  onOpenMenu?: (mail: Mail) => void;
  onOpenCleanup?: () => void;
  onPlanMail?: (draft: NewTaskDraft) => void;
  onScheduleMail?: (draft: NewEventDraft) => void;
}) {
  const reduceMotion = useReducedMotion();
  const theme = useOptionalTheme();
  const brandName = theme?.brand ?? "Lavande";
  const {
    summary: summaryConfig,
    decision: decisionPrefs,
    mailDensity,
    setMailDensity,
    mailPreview,
    mailPreviewStyle,
    swipeLeft,
    swipeRight,
    teamContext,
  } = usePrefs();
  const summaryLabel = currentPeriod(summaryConfig).label;
  const {
    mode,
    readOnly,
    syncing,
    syncFolder,
    threadsLoading,
    hasMore,
    loadMore,
    folderPath,
    folderOptions,
    folderRecords,
    accountById,
    folderStats,
    summary,
    summaryLoading,
    summaryMails,
    refreshSummary,
    proposeSummaryAction,
    proposeSummaryEvent,
    moveToFolder,
    openMail,
    closeMessage,
    decisions,
    isDecisionReady,
    triagePendingKeys,
    triageMails,
    trustSender,
  } = useMailStore();

  const smartActive = decisionReady(decisionPrefs) || Object.keys(decisions).length > 0;
  const reception = folder === "inbox" || folder === "unified" || folder === "merged";

  const [filter, setFilter] = useState<Filter>(() =>
    reception
      ? resolveDefaultFilter(
          decisionPrefs.defaultInboxFilter,
          smartActive,
          decisionPrefs.customCategories,
        )
      : "all",
  );
  const userPickedFilter = useRef(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [categoriesAutoSuggest, setCategoriesAutoSuggest] = useState(false);
  const [categoriesBannerDismissed, setCategoriesBannerDismissed] = useState(() =>
    isCategoriesOnboarded(),
  );
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [balMenuOpen, setBalMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [infosOpen, setInfosOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [openCatFolder, setOpenCatFolder] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [proposed, setProposed] = useState<Record<string, "added" | "existing">>({});
  const [proposedEvents, setProposedEvents] = useState<Record<string, "added" | "existing">>({});
  const [copiedCodes, setCopiedCodes] = useState<Record<string, boolean>>({});
  const copyTimers = useRef<Record<string, number>>({});
  useEffect(
    () => () => {
      for (const timer of Object.values(copyTimers.current)) window.clearTimeout(timer);
    },
    [],
  );
  const copyTotp = (mailId: string, code: string) => {
    try {
      void Promise.resolve(navigator.clipboard?.writeText(code)).catch(() => {});
    } catch {
      // presse-papiers indisponible
    }
    setCopiedCodes((current) => ({ ...current, [mailId]: true }));
    if (copyTimers.current[mailId]) window.clearTimeout(copyTimers.current[mailId]);
    copyTimers.current[mailId] = window.setTimeout(() => {
      setCopiedCodes((current) => {
        const next = { ...current };
        delete next[mailId];
        return next;
      });
      delete copyTimers.current[mailId];
    }, 2000);
  };
  const scrollRef = useRef<HTMLDivElement>(null);
  useInboxPaging(scrollRef, mode === "api" && hasMore && !threadsLoading, loadMore);
  const rowsRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      const y = el.scrollTop;
      setScrolled((prev) => (prev ? y > 8 : y > 20));
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const focusRow = useCallback((id: string | null) => {
    if (!id || !rowsRef.current) return;
    const row = Array.from(rowsRef.current.querySelectorAll<HTMLElement>("[data-mail-row]")).find(
      (element) => element.dataset.mailRow === id,
    );
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: "nearest" });
  }, []);

  useEffect(() => {
    userPickedFilter.current = false;
    setFiltersOpen(false);
    setOpenCatFolder(null);
    setSummaryOpen(false);
    scrollRef.current?.scrollTo(0, 0);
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
  }, [
    reception,
    smartActive,
    decisionPrefs.defaultInboxFilter,
    decisionPrefs.customCategories,
  ]);

  function selectFilter(next: Filter) {
    userPickedFilter.current = true;
    setFilter(next);
    if (!next.startsWith("custom:")) setOpenCatFolder(null);
    scrollRef.current?.scrollTo(0, 0);
  }

  const threads = useMemo(() => threadsInFolder(mails, folder, account), [mails, folder, account]);
  const heading =
    folderOptions.find(
      (entry) => entry.id === folder && (entry.id !== "other" || entry.path === folderPath),
    )?.label ?? folderLabel(folder);
  const { unreadCount, starredCount, attachmentCount, encryptedCount } = useMemo(() => {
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
    return { unreadCount: unread, starredCount: starred, attachmentCount: attachments, encryptedCount: encrypted };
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
      if (triageDecisionFor(thread.primary, decisionIndex.byKey, decisionIndex.byMessageId)) return false;
      return triagePendingKeys.has(
        decisionMailKey(source.accountId, source.folderPath, source.uid),
      );
    },
    [decisionIndex, isDecisionReady, triagePendingKeys],
  );

  const decisionsByThread = useMemo(() => {
    const map = new Map<string, MailDecision | undefined>();
    for (const thread of threads) map.set(thread.id, decisionForThread(thread));
    return map;
  }, [threads, decisionForThread]);

  const pendingByThread = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const thread of threads) map.set(thread.id, decisionPendingFor(thread));
    return map;
  }, [threads, decisionPendingFor]);

  const isThreadAnswered = useCallback(
    (thread: Thread) => {
      if (thread.primary.answered) return true;
      if (folder === "sent" || folder === "drafts") return false;
      const status = threadReplyStatus(thread, {
        selfEmail: accountById(thread.primary.account)?.email,
        team: teamContextOf({ teamContext }, thread.primary.account),
      });
      return status !== null;
    },
    [accountById, folder, teamContext],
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
  const starred: FilterItem = { id: "starred", label: "Étoilés", count: starredCount };
  const tabs: FilterItem[] = [
    { id: "all", label: "Tous" },
    { id: "unread", label: "Non lus", count: unreadCount },
    smartActive ? { id: "needs_reply", label: "À répondre", count: smartCounts.needsReply } : starred,
  ];
  const files: FilterItem[] = [
    { id: "attachments", label: "Fichiers", count: attachmentCount },
    { id: "encrypted", label: "Chiffrés", count: encryptedCount },
  ];
  const quickFilters: FilterItem[] = [];
  const moreFilters: FilterItem[] = [];
  const categoryFolders = new Map<string, FilterItem[]>();
  if (smartActive) {
    moreFilters.push(starred, ...files);
    for (const { id, label, count } of inboxChipEntries(smartCounts)) {
      if (id === "needs_reply") continue;
      const target = QUICK_FILTERS.includes(id) ? quickFilters : moreFilters;
      target.push({ id: id as Filter, label, count });
    }
    for (const cat of decisionPrefs.customCategories) {
      const item: FilterItem = { id: `custom:${cat.id}`, label: cat.name, count: smartCounts.custom[cat.id] ?? 0 };
      const name = cat.folder?.trim();
      if (name) {
        const items = categoryFolders.get(name) ?? [];
        items.push(item);
        categoryFolders.set(name, items);
      } else {
        moreFilters.push(item);
      }
    }
  } else {
    quickFilters.push(...files);
  }
  const selectedFolder = decisionPrefs.customCategories.find((cat) => filter === `custom:${cat.id}`)?.folder?.trim();
  const categoryFolder = openCatFolder ?? selectedFolder;
  const filterButton = ({ id, label, count }: FilterItem) => {
    const selected = id === filter;
    const group = activeGroup && id === `group:${activeGroup.id}`;
    const quick = QUICK_FILTERS.includes(id);
    return (
      <button
        type="button"
        key={id}
        className={FILTER_BUTTON}
        aria-pressed={selected || Boolean(group)}
        onClick={() => selectFilter(selected && activeGroup && id.startsWith("tag:") ? `group:${activeGroup.id}` : id)}
      >
        <span className="truncate">{label}</span>
        <span className={quick && !filtersOpen ? "sr-only" : "text-[11px] font-bold tabular-nums"}>{count}</span>
      </button>
    );
  };

  const [cleanupReviews, setCleanupReviews] = useState<CleanupReview[]>([]);
  const [cleanupProtected, setCleanupProtected] = useState<string[]>([]);

  useEffect(() => {
    if (!smartActive || !active) return;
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
  }, [smartActive, active]);

  const cleanupCount = useMemo(
    () =>
      smartActive
        ? countCleanupByFilter(
            cleanupScope(mails, account),
            decisions,
            cleanupReviews,
            cleanupProtected,
            decisionPrefs.thresholds,
            Date.now(),
            decisionPrefs.customCategories,
          ).all
        : 0,
    [smartActive, mails, account, decisions, cleanupReviews, cleanupProtected, decisionPrefs.thresholds, decisionPrefs.customCategories],
  );
  const summaryById = useMemo(() => new Map(summaryMails.map((mail) => [mail.id, mail])), [summaryMails]);
  const summaryRows = (refs: SummaryRef[]) =>
    refs.flatMap((ref) => {
      const mail = summaryById.get(ref.mailId);
      return mail && mail.unread ? [{ ref, mail }] : [];
    });
  const summaryMetaFor = (mail: Mail) => {
    const rawDec = triageDecisionFor(mail, decisionIndex.byKey, decisionIndex.byMessageId);
    const dec = rawDec ? applyTrustRules(rawDec, mail.email, decisionPrefs) : undefined;
    return summaryDecisionMeta(
      mail,
      dec,
      decisionPrefs.thresholds,
      decisionPrefs.customCategories,
    );
  };
  const allActionRows = summary ? summaryRows(summary.groups.actions) : [];
  const authRows: { ref: SummaryRef; mail: Mail }[] = [];
  const actionRows: { ref: SummaryRef; mail: Mail }[] = [];
  for (const row of allActionRows) {
    const meta = summaryMetaFor(row.mail);
    if (!meta.suspect && (meta.totpCode || meta.authLink)) {
      authRows.push(row);
    } else {
      actionRows.push(row);
    }
  }
  const infoRows = summary ? summaryRows(summary.groups.infos) : [];
  const notificationRows = summary ? summaryRows(summary.groups.notifications) : [];
  const hasGroupedRows =
    authRows.length > 0 || actionRows.length > 0 || infoRows.length > 0 || notificationRows.length > 0;
  const showSummaryHeadline = Boolean(
    summary?.headline && hasGroupedRows && !(summary.source === "decision" && hasGroupedRows),
  );
  const moveSummaryMail = (targetMail: Mail, target: string) => {
    const accId = targetMail.source?.accountId ?? targetMail.account;
    const match = folderRecords.find(
      (record) => record.accountId === accId && (record.path === target || record.name === target),
    );
    moveToFolder(targetMail, match?.path ?? target);
  };
  const summaryRow = ({ ref, mail }: { ref: SummaryRef; mail: Mail }, variant: "card" | "list" = "card") => {
    const meta = summaryMetaFor(mail);
    return (
      <div
        key={ref.mailId}
        className={cn(
          "flex min-h-[34px] items-center gap-1.5",
          variant === "card"
            ? "rounded-[11px] border border-line bg-surface/90 px-2.5 py-1"
            : "px-2.5 py-1.5",
        )}
      >
        <span className="grid size-5 shrink-0 place-items-center rounded-[6px] bg-surface-2 text-[8.5px] font-bold text-ink-soft">
          {initials(mail.name)}
        </span>
        <button
          type="button"
          onClick={() => onOpen(mail)}
          className="focus-ring min-w-0 flex-1 truncate text-left text-[11.5px] font-semibold text-ink"
        >
          {mail.subject}
        </button>
        {meta.customCategory ? (
          <span
            className={cn(
              "shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-bold",
              categoryColorStyle(meta.customCategory.color).pill,
            )}
          >
            {meta.customCategory.name}
          </span>
        ) : meta.noiseTag ? (
          <span className="shrink-0 rounded-full bg-surface-2 px-1.5 py-0.5 text-[9px] font-bold text-ink-muted">
            {meta.noiseTag}
          </span>
        ) : null}
        {!readOnly && meta.folderSuggestion ? (
          <button
            type="button"
            onClick={() => moveSummaryMail(mail, meta.folderSuggestion!.path)}
            className="focus-ring inline-flex h-5 shrink-0 items-center gap-0.5 rounded-full border border-accent-ring/60 bg-surface px-1.5 text-[9.5px] font-bold text-accent-ink"
          >
            <FolderInput className="size-2.5" />
            Ranger dans {meta.folderSuggestion.label}
          </button>
        ) : null}
        {!readOnly ? (
          <>
            <button
              type="button"
              aria-label="Archiver"
              onClick={() => onMailAction("archive", mail)}
              className="focus-ring relative grid size-6 shrink-0 place-items-center rounded-full text-ink-muted transition-colors before:absolute before:-inset-2.5 before:rounded-full before:content-[''] hover:bg-surface-2 hover:text-ink"
            >
              <Archive className="size-3" />
            </button>
            <button
              type="button"
              aria-label="Supprimer"
              onClick={() => onMailAction("delete", mail)}
              className="focus-ring relative grid size-6 shrink-0 place-items-center rounded-full text-ink-muted transition-colors before:absolute before:-inset-2.5 before:rounded-full before:content-[''] hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
            >
              <Trash2 className="size-3" />
            </button>
          </>
        ) : null}
        <span className="shrink-0 text-[9.5px] font-semibold text-ink-muted tabular-nums">
          {summaryClock(mail)}
        </span>
      </div>
    );
  };

  const current = accountById(account);

  const visible = useMemo(
    () =>
      threads.filter((thread) => {
        if (filter === "unread") return thread.unread > 0;
        if (filter === "starred") return thread.starred;
        if (filter === "attachments") return thread.attachments > 0;
        if (filter === "encrypted") return thread.encrypted > 0;
        if (filter === "all") return true;
        const dec = decisionsByThread.get(thread.id);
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
          const id = filter.slice("custom:".length);
          return matchesCustomCategory(dec.category, id);
        }
        return true;
      }),
    [threads, filter, decisionsByThread, decisionPrefs.customCategories, decisionPrefs.thresholds, isThreadAnswered],
  );

  const currentIndex = useMemo(() => {
    if (openMail) {
      const index = visible.findIndex((thread) => thread.messages.some((message) => message.id === openMail.id));
      if (index >= 0) return index;
    }
    return cursor;
  }, [openMail, visible, cursor]);
  const selectedThreadId = currentIndex === null ? null : (visible[currentIndex]?.id ?? null);
  const navState = useRef({ visible, currentIndex, active, openMail });
  navState.current = { visible, currentIndex, active, openMail };

  useEffect(() => {
    setCursor(null);
  }, [filter, folder, folderPath, account]);

  useEffect(() => {
    const available = () => {
      const state = navState.current;
      return state.active && !state.openMail && state.visible.length > 0;
    };

    const selected = () => {
      const state = navState.current;
      if (state.openMail) return state.openMail;
      if (state.currentIndex === null) return null;
      return state.visible[state.currentIndex]?.primary ?? null;
    };

    const threadIdOf = (mail: Mail) =>
      navState.current.visible.find((thread) =>
        thread.messages.some((message) => message.id === mail.id),
      )?.id ?? null;

    const advance = (removed: string | null) => {
      const state = navState.current;
      const index = state.currentIndex ?? 0;
      const remaining = state.visible.filter((thread) => thread.id !== removed).length;
      setCursor(remaining === 0 ? null : Math.min(index, remaining - 1));
      if (state.openMail) closeMessage();
    };

    const guarded = (run: (mail: Mail) => void) => {
      const mail = selected();
      if (!mail) return null;
      run(mail);
      return mail;
    };

    const move = (step: number) => {
      const state = navState.current;
      if (state.visible.length === 0) return;
      const base = state.currentIndex ?? (step > 0 ? -1 : state.visible.length);
      const index = Math.min(state.visible.length - 1, Math.max(0, base + step));
      const thread = state.visible[index];
      if (!thread) return;
      setCursor(index);
      focusRow(thread.id);
    };

    navigationRef.current = {
      canMove: available,
      canOpen: available,
      canAct: () => navState.current.active && selected() !== null,
      current: selected,
      next: () => move(1),
      previous: () => move(-1),
      open: () => {
        const state = navState.current;
        const index = state.currentIndex ?? 0;
        const thread = state.visible[index];
        if (!thread) return;
        setCursor(index);
        onOpen(thread.primary);
      },
      selectAll: () => {},
      deleteSelected: () => {
        const mail = guarded((entry) => onMailAction("delete", entry));
        if (mail) advance(threadIdOf(mail));
      },
      archiveSelected: () => {
        const mail = guarded((entry) => onMailAction("archive", entry));
        if (mail) advance(threadIdOf(mail));
      },
      toggleStarSelected: () => {
        guarded((entry) => onToggleStar(entry.id));
      },
      toggleReadSelected: () => {
        guarded((entry) => onMailAction("read", entry));
      },
      replySelected: () => {
        guarded(onReply);
      },
      forwardSelected: () => {
        if (onForward) guarded(onForward);
      },
    };

    return () => {
      navigationRef.current = null;
    };
  }, [navigationRef, onOpen, onMailAction, onToggleStar, onReply, onForward, closeMessage, focusRow]);

  useEffect(() => {
    if (wasOpen.current && !openMail && cursor !== null) focusRow(selectedThreadId);
    wasOpen.current = Boolean(openMail);
  }, [openMail, cursor, selectedThreadId, focusRow]);

  return (
    <div className="relative flex h-full flex-col bg-topbar-bg tracking-[-0.009em]">
      {/* Bandeau topbar Lavande / Orchidée détaché par les moustaches du corps */}
      <div className="relative z-10 shrink-0 bg-topbar-bg pt-2 pb-2">
        <div className="flex h-10 items-center gap-2 pr-[14px] pl-2.5">
          <button type="button" aria-label="Ouvrir les dossiers" onClick={onOpenFolders} className="focus-ring grid size-9 shrink-0 place-items-center rounded-xl text-ink-soft">
            <Menu className="size-[22px]" />
          </button>
          {scrolled ? (
            <span className="min-w-0 flex-1 truncate text-[16px] font-[760] tracking-[-0.025em] text-ink">
              {heading}
            </span>
          ) : (
            <span className="mr-auto flex min-w-0 items-center gap-2">
              <BrandMark size={24} className="rounded-[7px]" />
              <span className="brand-wordmark truncate text-[20px] leading-none font-bold text-ink">
                {brandName}
              </span>
            </span>
          )}
          {(mode === "api" || filtersOpen || syncing) && (
            <button
              type="button"
              aria-label={syncing ? "Synchronisation en cours" : "Synchroniser le dossier"}
              aria-busy={syncing}
              onClick={syncFolder}
              disabled={syncing}
              className="focus-ring grid size-[34px] shrink-0 place-items-center rounded-full text-ink-soft"
            >
              <RefreshCw className={cn("size-4", syncing && "animate-spin")} />
            </button>
          )}
          <button type="button" aria-label="Rechercher" onClick={onSearch} className="focus-ring grid size-[34px] shrink-0 place-items-center rounded-full border border-line bg-surface text-ink-soft">
            <Search className="size-[18px]" />
          </button>
        </div>
      </div>

      {/* Corps de l'application avec coins arrondis supérieurs (« moustaches ») */}
      <div className="mobile-app-sheet relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <header className={cn("relative z-10 shrink-0 bg-canvas transition-[padding] duration-200 ease-out", scrolled ? "pt-0.5" : "pt-2.5")}>
          <div
            className={cn(
              "grid transition-[grid-template-rows,opacity] duration-200 ease-out",
              scrolled ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100",
            )}
            inert={scrolled}
          >
            <div className="min-h-0 overflow-hidden">
              <div className="flex items-center gap-2 pr-[14px] pl-[18px]">
                <h1 className="min-w-0 flex-1 truncate text-[21px] leading-[27px] font-extrabold tracking-[-0.035em] text-ink">
                  {heading}
                </h1>
                <button
                  type="button"
                  aria-label="Filtres"
                  aria-expanded={balMenuOpen || filtersOpen}
                  onClick={() => setBalMenuOpen(true)}
                  className="focus-ring grid size-9 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-surface-2 aria-expanded:bg-accent-soft aria-expanded:text-accent-ink"
                >
                  <SlidersHorizontal className="size-[18px]" strokeWidth={1.8} />
                </button>
              </div>
              <div className="flex h-[30px] items-center px-[18px]">
                <button type="button" onClick={onOpenAccounts} aria-label="Changer de compte" className="focus-ring flex h-7 min-w-0 items-center gap-1.5 text-[12.5px] font-semibold text-ink-soft">
                  <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  <span className="truncate">{current?.label ?? "Tous les comptes"}</span>
                  <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.7} />
                </button>
              </div>
            </div>
          </div>
          <div className="flex gap-[18px] overflow-x-auto border-b border-line px-[18px] pt-0.5 no-scrollbar">
            {tabs.map(({ id, label, count }) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => selectFilter(id)}
                className={cn(
                  "focus-row relative flex shrink-0 items-center gap-1.5 pb-0.5 text-[13px] font-semibold text-ink-muted last:text-[12px] aria-pressed:text-accent dark:aria-pressed:text-accent-ink aria-pressed:after:absolute aria-pressed:after:inset-x-0 aria-pressed:after:bottom-0 aria-pressed:after:h-0.5 aria-pressed:after:rounded-full aria-pressed:after:bg-accent",
                  "transition-[height] duration-200 ease-out",
                  scrolled ? "h-9" : "h-[42px]",
                )}
              >
                {label}
                {count !== undefined && (
                  <span className="rounded-[7px] bg-surface-2 px-1.5 py-px text-[11px] font-[730] text-ink-soft">
                    {count}
                  </span>
                )}
              </button>
            ))}
          </div>
        </header>
        <div ref={scrollRef} className="perf-scroll min-h-0 flex-1 overflow-y-auto no-scrollbar pb-[84px]">
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-3 pb-[3px]">
          {quickFilters.map(filterButton)}
          {smartActive && (
            <button
              type="button"
              aria-label="Catégories personnalisées"
              onClick={() => {
                setCategoriesAutoSuggest(false);
                setCategoriesOpen(true);
              }}
              className={cn(FILTER_BUTTON, "w-[30px] justify-center border-dashed border-ink-muted bg-transparent px-0 text-ink-muted")}
            >
              <Plus className="size-4" />
            </button>
          )}
          {moreFilters.filter(({ id }) => filtersOpen || filter === id || id === `group:${activeGroup?.id}`).map(filterButton)}
          {Array.from(categoryFolders, ([name, items]) => {
            if (!filtersOpen && name !== selectedFolder) return null;
            return (
              <button
                key={name}
                type="button"
                aria-expanded={categoryFolder === name}
                onClick={() => setOpenCatFolder(categoryFolder === name ? null : name)}
                className={FILTER_BUTTON}
              >
                <Folder className="size-3.5" />
                <span className="truncate">{name}</span>
                {items.reduce((sum, item) => sum + (item.count ?? 0), 0)}
                <ChevronDown className="size-3" />
              </button>
            );
          })}
          {filtersOpen && smartActive && !decisionPrefs.customCategories.length && !categoriesBannerDismissed && mails.length > 0 && (
            <button
              type="button"
              className={FILTER_BUTTON}
              onClick={() => {
                markCategoriesOnboarded();
                setCategoriesBannerDismissed(true);
                setCategoriesAutoSuggest(true);
                setCategoriesOpen(true);
              }}
            >
              <Sparkles className="size-3.5" />
              Proposer des catégories
            </button>
          )}
          {filtersOpen && (
            <div className="flex w-full items-center justify-between text-[11.5px] font-semibold text-ink-muted">
              <span>{threads.length} conv. · {unreadCount} non lues · {folderStats("spam").unread} spam</span>
            </div>
          )}
          {categoryFolder && (
            <div className="flex w-full flex-wrap gap-1.5">
              {categoryFolders.get(categoryFolder)?.map(filterButton)}
            </div>
          )}
          {smartActive && activeGroup && (
            <div className="flex w-full flex-wrap gap-1.5">
              {activeGroup.tags.map((tag) => filterButton({ id: `tag:${tag}`, label: inboxTagLabel(tag), count: smartCounts.tags[tag] ?? 0 }))}
            </div>
          )}
        </div>
        {reception && summaryConfig.enabled && (
          <div className="mx-[17px] mt-[10px] mb-1.5 overflow-hidden rounded-[15px] bg-linear-[104deg] from-accent-soft from-20% to-accent/20">
            <button
              type="button"
              aria-expanded={summaryOpen}
              onClick={() => setSummaryOpen(!summaryOpen)}
              className="focus-row flex min-h-[61px] w-full items-center gap-3 bg-contain bg-right-bottom bg-no-repeat px-3.5 py-[11px] text-left text-accent dark:text-accent-ink"
              style={{ backgroundImage: `url("${briseWave}")` }}
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-[12px] bg-accent bg-linear-to-br from-white/25 to-transparent text-accent-contrast shadow-[0_3px_10px_var(--accent-ring)]">
                <Sparkles className={cn("size-5", summaryLoading && "animate-pulse")} strokeWidth={1.8} />
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-[13.5px] font-[750]">
                  <span className="truncate">{summary?.period.label ?? summaryLabel}</span>
                  {summary && (
                    <span data-testid="summary-source-mobile" className="rounded-[5px] bg-surface px-[5px] py-px text-[10px] font-extrabold">
                      {summarySourceLabel(summary.source)}
                    </span>
                  )}
                </span>
                <span className="mt-px block truncate text-[12px] font-[550] text-ink-soft">
                  {summaryLoading ? (
                    <span data-testid="summary-loading-mobile">Enrichissement…</span>
                  ) : (
                    <>{unreadCount} non lu{unreadCount > 1 ? "s" : ""}{summary && ` · ${actionRows.length} à traiter`}</>
                  )}
                </span>
              </span>
              <ChevronRight className={cn("ml-auto size-[17px] shrink-0", summaryOpen && "rotate-90")} />
            </button>
            {summaryOpen && summary && (
              <div className="px-3.5 pb-3.5">
                {showSummaryHeadline ? (
                  <p className="mt-1.5 text-[12px] leading-relaxed font-medium text-ink">
                    {summary.headline}
                  </p>
                ) : null}
                <div
                  data-testid="summary-attachments-mobile"
                  className="mt-2 space-y-2"
                >
                  {!hasGroupedRows ? (
                    <p className="py-2 text-center text-[11.5px] font-medium text-ink-muted">
                      Tout a été lu sur la période.
                    </p>
                  ) : null}
                  {authRows.length > 0 ? (
                    <section>
                      <SummaryTitle label="Vérification & accès" count={authRows.length} />
                      <div className="space-y-1">
                        {authRows.map(({ ref, mail }) => {
                          const meta = summaryMetaFor(mail);
                          const copied = Boolean(copiedCodes[ref.mailId]);
                          return (
                            <article
                              key={ref.mailId}
                              className="flex flex-col gap-1.5 rounded-[12px] border border-accent-ring/55 bg-surface px-2.5 py-1.5"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="grid size-[22px] shrink-0 place-items-center rounded-[7px] border border-accent-ring bg-accent-soft text-accent-ink">
                                  <KeyRound className="size-3" strokeWidth={2.4} />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <span className="min-w-0 truncate text-[11px] font-bold text-ink">
                                      {mail.name}
                                    </span>
                                    <span className="inline-flex h-4 shrink-0 items-center rounded-full bg-accent-soft px-1.5 text-[9.5px] font-bold text-accent-ink">
                                      {meta.totpCode
                                        ? meta.totpService
                                          ? `Code · ${meta.totpService}`
                                          : "Code"
                                        : meta.totpService
                                          ? `Accès · ${meta.totpService}`
                                          : "Vérification"}
                                    </span>
                                    <span className="ml-auto shrink-0 text-[10px] font-semibold text-ink-muted tabular-nums">
                                      {summaryClock(mail)}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => onOpen(mail)}
                                    className="focus-ring mt-0.5 block max-w-full truncate text-left text-[12px] leading-[1.35] font-bold text-accent-ink underline decoration-[1.5px] underline-offset-2"
                                  >
                                    {mail.subject}
                                  </button>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 pl-[30px]">
                                {meta.totpCode ? (
                                  <>
                                    <span
                                      data-testid="summary-totp-code-mobile"
                                      className="inline-flex h-6 items-center rounded-lg border border-accent-ring/50 bg-accent-soft px-2 font-mono text-[12.5px] font-extrabold tracking-[0.14em] text-ink tabular-nums select-all"
                                    >
                                      {formatTotpCode(meta.totpCode)}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => copyTotp(ref.mailId, meta.totpCode!)}
                                      className={copied ? SUMMARY_CHIP_DONE : SUMMARY_CHIP_FILLED}
                                    >
                                      {copied ? (
                                        <Check className="size-3" strokeWidth={2.8} />
                                      ) : (
                                        <Copy className="size-3" strokeWidth={2.4} />
                                      )}
                                      {copied ? "Copié !" : "Copier"}
                                    </button>
                                  </>
                                ) : meta.authLink ? (
                                  <button
                                    type="button"
                                    onClick={() => openExternal(meta.authLink!)}
                                    className={SUMMARY_CHIP_FILLED}
                                  >
                                    <ExternalLink className="size-3" strokeWidth={2.4} />
                                    Ouvrir le lien
                                  </button>
                                ) : null}
                                {!readOnly ? (
                                  <button
                                    type="button"
                                    onClick={() => onMailAction("delete", mail)}
                                    className={SUMMARY_CHIP}
                                  >
                                    <Trash2 className="size-3" strokeWidth={2.4} />
                                    Supprimer
                                  </button>
                                ) : null}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  ) : null}
                  {actionRows.length > 0 ? (
                    <section>
                      <SummaryTitle label="À traiter" count={actionRows.length} />
                      <div className="space-y-1">
                        {actionRows.map(({ ref, mail }) => {
                          const due = ref.due && ISO_DAY.test(ref.due) ? ref.due : null;
                          const meta = summaryMetaFor(mail);

                          if (meta.suspect) {
                            const suspectReason =
                              ref.reason ||
                              (meta.phishing
                                ? "Hameçonnage détecté · Ne cliquez sur aucun lien"
                                : "Alerte sécurité · injection détectée");
                            return (
                              <article
                                key={ref.mailId}
                                className={cn(
                                  "flex flex-col gap-1.5 rounded-[12px] border bg-surface px-2.5 py-1.5",
                                  meta.phishing ? "border-rose-500/35" : "border-amber-500/35",
                                )}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <span
                                    className={cn(
                                      "grid size-[22px] shrink-0 place-items-center rounded-[7px]",
                                      meta.phishing
                                        ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                        : "bg-amber-500/15 text-amber-700 dark:text-amber-300",
                                    )}
                                  >
                                    <ShieldAlert className="size-3.5" strokeWidth={2.4} />
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="min-w-0 truncate text-[11px] font-bold text-ink">
                                        {mail.name}
                                      </span>
                                      <span
                                        className={cn(
                                          "inline-flex h-4 shrink-0 items-center rounded-full px-1.5 text-[9.5px] font-bold",
                                          meta.phishing
                                            ? "bg-rose-500/12 text-rose-700 dark:text-rose-300"
                                            : "bg-amber-500/14 text-amber-700 dark:text-amber-300",
                                        )}
                                      >
                                        {meta.phishing ? "Suspect · Phishing" : "Injection IA"}
                                      </span>
                                      <span className="ml-auto shrink-0 text-[10px] font-semibold text-ink-muted tabular-nums">
                                        {summaryClock(mail)}
                                      </span>
                                    </div>
                                    <div className="mt-0.5 flex min-w-0 items-baseline gap-1">
                                      <button
                                        type="button"
                                        onClick={() => onOpen(mail)}
                                        className="focus-ring min-w-0 max-w-full truncate text-left text-[12px] leading-[1.35] font-bold text-accent-ink underline decoration-[1.5px] underline-offset-2"
                                      >
                                        {mail.subject}
                                      </button>
                                      <span aria-hidden="true" className="shrink-0 text-[11px] text-ink-muted">
                                        —
                                      </span>
                                      <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-ink-soft">
                                        {suspectReason}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                                {!readOnly ? (
                                  <div className="flex flex-wrap items-center gap-1.5 pl-[30px]">
                                    <button
                                      type="button"
                                      onClick={() => onMailAction("delete", mail)}
                                      className="focus-ring inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-rose-600 px-2 text-[10px] font-bold text-white"
                                    >
                                      <Trash2 className="size-3" strokeWidth={2.4} />
                                      Supprimer
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => trustSender(mail.email)}
                                      className={SUMMARY_CHIP}
                                    >
                                      <ShieldCheck className="size-3" strokeWidth={2.4} />
                                      Pas suspect
                                    </button>
                                  </div>
                                ) : null}
                              </article>
                            );
                          }

                          if (meta.totpCode) {
                            const copied = Boolean(copiedCodes[ref.mailId]);
                            return (
                              <article
                                key={ref.mailId}
                                className="flex flex-col gap-1.5 rounded-[12px] border border-accent-ring/55 bg-surface px-2.5 py-1.5"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <span className="grid size-[22px] shrink-0 place-items-center rounded-[7px] border border-accent-ring bg-accent-soft text-accent-ink">
                                    <KeyRound className="size-3" strokeWidth={2.4} />
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="min-w-0 truncate text-[11px] font-bold text-ink">
                                        {mail.name}
                                      </span>
                                      <span className="inline-flex h-4 shrink-0 items-center rounded-full bg-accent-soft px-1.5 text-[9.5px] font-bold text-accent-ink">
                                        {meta.totpService ? `Code · ${meta.totpService}` : "Code"}
                                      </span>
                                      <span className="ml-auto shrink-0 text-[10px] font-semibold text-ink-muted tabular-nums">
                                        {summaryClock(mail)}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => onOpen(mail)}
                                      className="focus-ring mt-0.5 block max-w-full truncate text-left text-[12px] leading-[1.35] font-bold text-accent-ink underline decoration-[1.5px] underline-offset-2"
                                    >
                                      {mail.subject}
                                    </button>
                                  </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 pl-[30px]">
                                  <span
                                    data-testid="summary-totp-code-mobile"
                                    className="inline-flex h-6 items-center rounded-lg border border-accent-ring/50 bg-accent-soft px-2 font-mono text-[12.5px] font-extrabold tracking-[0.14em] text-ink tabular-nums select-all"
                                  >
                                    {formatTotpCode(meta.totpCode)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => copyTotp(ref.mailId, meta.totpCode!)}
                                    className={copied ? SUMMARY_CHIP_DONE : SUMMARY_CHIP_FILLED}
                                  >
                                    {copied ? (
                                      <Check className="size-3" strokeWidth={2.8} />
                                    ) : (
                                      <Copy className="size-3" strokeWidth={2.4} />
                                    )}
                                    {copied ? "Copié !" : "Copier"}
                                  </button>
                                  {!readOnly ? (
                                    <button
                                      type="button"
                                      onClick={() => onMailAction("delete", mail)}
                                      className={SUMMARY_CHIP}
                                    >
                                      <Trash2 className="size-3" strokeWidth={2.4} />
                                      Supprimer
                                    </button>
                                  ) : null}
                                </div>
                              </article>
                            );
                          }

                          return (
                            <article
                              key={ref.mailId}
                              className="flex flex-col gap-1.5 rounded-[12px] border border-line bg-surface px-2.5 py-1.5"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="grid size-[22px] shrink-0 place-items-center rounded-[7px] bg-accent/15 text-[9.5px] font-bold text-accent-ink">
                                  {initials(mail.name)}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    <span className="min-w-0 truncate text-[11px] font-bold text-ink">
                                      {mail.name}
                                    </span>
                                    {meta.urgent ? (
                                      <span className="inline-flex h-4 shrink-0 items-center rounded-full bg-rose-500/12 px-1.5 text-[9.5px] font-bold text-rose-700 dark:text-rose-300">
                                        Urgent
                                      </span>
                                    ) : null}
                                    {meta.customCategory ? (
                                      <span
                                        className={cn(
                                          "inline-flex h-4 shrink-0 items-center rounded-full px-1.5 text-[9.5px] font-bold",
                                          categoryColorStyle(meta.customCategory.color).pill,
                                        )}
                                      >
                                        {meta.customCategory.name}
                                      </span>
                                    ) : null}
                                    {due ? (
                                      <span
                                        className={cn(
                                          "inline-flex h-4 shrink-0 items-center rounded-md px-1.5 text-[9.5px] font-bold",
                                          SUMMARY_DUE_TONE[dueToneFor(due)],
                                        )}
                                      >
                                        {formatDueDate(due)}
                                      </span>
                                    ) : null}
                                    <span className="ml-auto shrink-0 text-[10px] font-semibold text-ink-muted tabular-nums">
                                      {summaryClock(mail)}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 flex min-w-0 items-baseline gap-1">
                                    <button
                                      type="button"
                                      onClick={() => onOpen(mail)}
                                      className="focus-ring min-w-0 max-w-full truncate text-left text-[12px] leading-[1.35] font-bold text-accent-ink underline decoration-[1.5px] underline-offset-2"
                                    >
                                      {mail.subject}
                                    </button>
                                    {ref.reason ? (
                                      <>
                                        <span aria-hidden="true" className="shrink-0 text-[11px] text-ink-muted">
                                          —
                                        </span>
                                        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-ink-soft">
                                          {ref.reason}
                                        </span>
                                      </>
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 pl-[30px]">
                                {!onPlanMail && proposed[ref.mailId] ? (
                                  <button type="button" disabled className={SUMMARY_CHIP_DONE}>
                                    <Check className="size-3 shrink-0" strokeWidth={2.8} />
                                    {proposed[ref.mailId] === "added" ? "Ajouté" : "Déjà proposé"}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (onPlanMail) {
                                        const rawDec = triageDecisionFor(
                                          mail,
                                          decisionIndex.byKey,
                                          decisionIndex.byMessageId,
                                        );
                                        const dec = rawDec
                                          ? applyTrustRules(rawDec, mail.email, decisionPrefs)
                                          : undefined;
                                        onPlanMail(taskDraftFromMail(mail, ref, dec));
                                        return;
                                      }
                                      const outcome = proposeSummaryAction(ref);
                                      setProposed((current) => ({ ...current, [ref.mailId]: outcome }));
                                    }}
                                    className={SUMMARY_CHIP_FILLED}
                                  >
                                    <Plus className="size-3" strokeWidth={2.8} />
                                    Planification
                                  </button>
                                )}
                                {meta.hasEvent ? (
                                  !onScheduleMail && proposedEvents[ref.mailId] ? (
                                    <button type="button" disabled className={SUMMARY_CHIP_DONE}>
                                      <Check className="size-3 shrink-0" strokeWidth={2.8} />
                                      {proposedEvents[ref.mailId] === "added" ? "Ajouté" : "Déjà proposé"}
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (onScheduleMail) {
                                          onScheduleMail(eventDraftFromMail(mail, ref));
                                          return;
                                        }
                                        const outcome = proposeSummaryEvent(ref);
                                        setProposedEvents((current) => ({
                                          ...current,
                                          [ref.mailId]: outcome,
                                        }));
                                      }}
                                      className={SUMMARY_CHIP}
                                    >
                                      + Agenda
                                    </button>
                                  )
                                ) : null}
                                <button
                                  type="button"
                                  onClick={() => onReply(mail)}
                                  className={SUMMARY_CHIP}
                                >
                                  {meta.needsReply ? (
                                    <Sparkles className="size-3 text-accent-ink" strokeWidth={2.4} />
                                  ) : (
                                    <CornerUpLeft className="size-3" strokeWidth={2.4} />
                                  )}
                                  Répondre
                                </button>
                                {!readOnly && meta.folderSuggestion ? (
                                  <button
                                    type="button"
                                    onClick={() => moveSummaryMail(mail, meta.folderSuggestion!.path)}
                                    className={SUMMARY_CHIP}
                                  >
                                    <FolderInput className="size-3" strokeWidth={2.4} />
                                    Ranger dans {meta.folderSuggestion.label}
                                  </button>
                                ) : null}
                                {!readOnly ? (
                                  <div className="ml-auto flex items-center gap-0.5">
                                    <button
                                      type="button"
                                      aria-label="Archiver"
                                      onClick={() => onMailAction("archive", mail)}
                                      className="focus-ring relative grid size-6 shrink-0 place-items-center rounded-full text-ink-muted transition-colors before:absolute before:-inset-2.5 before:rounded-full before:content-[''] hover:bg-surface-2 hover:text-ink"
                                    >
                                      <Archive className="size-3" />
                                    </button>
                                    <button
                                      type="button"
                                      aria-label="Supprimer"
                                      onClick={() => onMailAction("delete", mail)}
                                      className="focus-ring relative grid size-6 shrink-0 place-items-center rounded-full text-ink-muted transition-colors before:absolute before:-inset-2.5 before:rounded-full before:content-[''] hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
                                    >
                                      <Trash2 className="size-3" />
                                    </button>
                                  </div>
                                ) : null}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  ) : null}

                  {infoRows.length > 0 ? (
                    <section>
                      <button
                        type="button"
                        onClick={() => setInfosOpen(!infosOpen)}
                        aria-expanded={infosOpen}
                        className="focus-ring flex w-full items-center gap-2 rounded-[11px] border border-line bg-surface/65 px-2.5 py-1.5 text-left"
                      >
                        <span className="shrink-0 text-[10px] font-bold text-ink">
                          Pour info
                        </span>
                        <span className="rounded-full bg-surface-2 px-1.5 py-0.5 text-[9.5px] font-bold text-ink-muted tabular-nums">
                          {infoRows.length}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[10px] font-semibold text-ink-muted">
                          {[...new Set(infoRows.map((row) => row.mail.name))].slice(0, 2).join(", ")}
                          {new Set(infoRows.map((row) => row.mail.name)).size > 2 ? "…" : ""}
                        </span>
                        <ChevronDown
                          className={cn(
                            "size-3.5 shrink-0 text-ink-muted transition-transform duration-200",
                            infosOpen && "rotate-180",
                          )}
                        />
                      </button>
                      {infosOpen ? (
                        <div className="mt-1 space-y-1">{infoRows.map((row) => summaryRow(row, "card"))}</div>
                      ) : null}
                    </section>
                  ) : null}

                  {notificationRows.length > 0 ? (
                    <section>
                      <button
                        type="button"
                        onClick={() => setNotificationsOpen(!notificationsOpen)}
                        aria-expanded={notificationsOpen}
                        className="focus-ring flex w-full items-center gap-2 rounded-[11px] border border-dashed border-accent-ring bg-surface/60 px-2.5 py-1.5 text-left"
                      >
                        <span className="shrink-0 text-[10px] font-bold text-accent-ink">
                          Notifications &amp; listes · {notificationRows.length}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[10px] font-semibold text-ink-muted">
                          {[...new Set(notificationRows.map((row) => row.mail.name))].slice(0, 2).join(", ")}
                          {new Set(notificationRows.map((row) => row.mail.name)).size > 2 ? "…" : ""}
                        </span>
                        <ChevronDown
                          className={cn(
                            "size-3.5 shrink-0 text-accent-ink transition-transform duration-200",
                            notificationsOpen && "rotate-180",
                          )}
                        />
                      </button>
                      {notificationsOpen ? (
                        <div className="mt-1 divide-y divide-line/70 rounded-[11px] border border-line bg-surface">
                          {notificationRows.map((row) => summaryRow(row, "list"))}
                        </div>
                      ) : null}
                    </section>
                  ) : null}
                </div>
              <div
                data-testid="summary-footer-mobile"
                className="mt-2 flex items-center gap-1.5 text-[10px] font-bold text-ink-muted"
              >
                <span>{summaryLoading ? "Mise à jour…" : `Généré à ${clockOf(summary.generatedAt)}`}</span>
                <button
                  type="button"
                  onClick={() => void refreshSummary(true)}
                  disabled={summaryLoading}
                  aria-label="Régénérer le résumé"
                  className="focus-ring ml-auto grid size-9 place-items-center rounded-full bg-surface/80 text-accent-ink"
                >
                  <RefreshCw className={cn("size-3.5", summaryLoading && "animate-spin")} />
                </button>
              </div>
              </div>
            )}
          </div>
        )}

        <div
          key={`${account}:${folder}:${folderPath ?? ""}:${filter}`}
          ref={rowsRef}
          className="mx-[9px] mt-1.5 [contain:layout_style]"
        >
          <AnimatePresence initial={false}>
            {visible.map((thread, index) => (
              <motion.div
                key={thread.id}
                layout={reduceMotion || visible.length > 25 ? false : "position"}
                exit={
                  reduceMotion
                    ? { opacity: 0, transition: { duration: 0.08 } }
                    : {
                        opacity: 0,
                        x: -24,
                        height: 0,
                        marginTop: 0,
                        marginBottom: 0,
                        overflow: "hidden",
                        transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] },
                      }
                }
                data-mail-row={thread.id}
                tabIndex={-1}
                aria-current={selectedThreadId === thread.id}
                className={cn(
                  "relative scroll-mb-[84px] not-first:before:absolute not-first:before:inset-e-3 not-first:before:top-0 not-first:before:z-10 not-first:before:border-t not-first:before:border-line",
                  mailDensity === "compact" ? "before:left-[56px]" : "before:left-[63px]",
                  selectedThreadId === thread.id && "[&_[data-swipe]]:bg-accent-soft",
                )}
              >
                <InboxThreadRow
                  thread={thread}
                  delay={Math.min(0.4, 0.16 + index * 0.05)}
                  showAccount={account === ALL_ACCOUNTS}
                  showFolder={folder === "merged"}
                  density={mailDensity}
                  preview={mailPreview}
                  previewStyle={mailPreviewStyle}
                  decisionPending={pendingByThread.get(thread.id) ?? false}
                  decision={decisionsByThread.get(thread.id)}
                  decisionThresholds={decisionPrefs.thresholds}
                  customCategories={decisionPrefs.customCategories}
                  accountById={accountById}
                  decisionReady={isDecisionReady}
                  swipeLeft={swipeLeft}
                  swipeRight={swipeRight}
                  teamContext={teamContext}
                  onOpen={onOpen}
                  onToggleStar={onToggleStar}
                  onMailAction={onMailAction}
                  onReply={onReply}
                  onNotSpam={onNotSpam}
                  onRestore={onRestore}
                  onOpenMenu={onOpenMenu}
                />
              </motion.div>
            ))}
          </AnimatePresence>
          {threadsLoading && visible.length === 0 && (
            <div className="flex items-center justify-center gap-2 px-6 py-10 text-[12px] font-semibold text-ink-muted">
              <Loader2 className="size-4 animate-spin" />
              Chargement des messages…
            </div>
          )}
          {visible.length === 0 && !threadsLoading && (
            <div className="px-6 py-6 text-center">
              <p className="text-[13px] font-bold text-ink">Aucun message</p>
              <p className="mt-1 text-[11.5px] leading-relaxed font-medium text-ink-muted">
                {filter !== "all"
                  ? "Aucune conversation ne correspond à ce filtre."
                  : mode === "api"
                    ? "Ce dossier est vide. Lance une synchronisation pour récupérer les messages du serveur."
                    : "Rien ici pour le moment."}
              </p>
              {filter !== "all" && (
                <button
                  type="button"
                  onClick={() => selectFilter("all")}
                  className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-2 text-[12px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink"
                >
                  <RotateCcw className="size-3.5" />
                  Réinitialiser le filtre
                </button>
              )}
              {filter === "all" && mode === "api" && (
                <button
                  type="button"
                  onClick={syncFolder}
                  disabled={syncing}
                  className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full bg-accent px-3.5 py-2 text-[12px] font-bold text-accent-contrast transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={cn("size-3.5", syncing && "animate-spin")} />
                  Synchroniser
                </button>
              )}
            </div>
          )}
          {mode === "api" && hasMore && (
            <div className="flex justify-center py-4">
              <button
                type="button"
                onClick={loadMore}
                disabled={threadsLoading}
                className="focus-ring inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-3.5 py-2 text-[12px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink"
              >
                {threadsLoading ? "Chargement…" : "Charger plus"}
              </button>
            </div>
          )}
        </div>
      </div>
      </div>

      {balMenuOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-scrim"
          role="dialog"
          aria-modal="true"
          aria-label="Actions de la boîte"
          onClick={(e) => {
            if (e.target === e.currentTarget) setBalMenuOpen(false);
          }}
        >
          <div className="w-full max-h-[80%] overflow-y-auto rounded-t-[22px] bg-surface pb-[max(18px,env(safe-area-inset-bottom,0px))] shadow-xl">
            <div className="flex items-center justify-between border-b border-line px-4 py-3.5">
              <h2 className="text-[16px] font-extrabold text-ink">Actions de la boîte</h2>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => setBalMenuOpen(false)}
                className="focus-ring grid size-8 place-items-center rounded-full text-ink-soft hover:bg-surface-2"
              >
                <X className="size-[18px]" />
              </button>
            </div>
            <div className="divide-y divide-line px-2 py-1">
              {onOpenCleanup && reception && smartActive && (
                <button
                  type="button"
                  onClick={() => {
                    setBalMenuOpen(false);
                    onOpenCleanup();
                  }}
                  className="focus-row flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-surface-2"
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-surface-2 text-ink-soft">
                    <WandSparkles className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-bold text-ink">
                      Nettoyage intelligent{cleanupCount > 0 ? ` · ${cleanupCount}` : ""}
                    </span>
                    <span className="block text-[11.5px] text-ink-muted">
                      Archiver ou nettoyer les infolettres et notifications
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-ink-muted" />
                </button>
              )}
              {smartActive && (
                <button
                  type="button"
                  onClick={() => {
                    setBalMenuOpen(false);
                    setCategoriesAutoSuggest(false);
                    setCategoriesOpen(true);
                  }}
                  className="focus-row flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-surface-2"
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-surface-2 text-ink-soft">
                    <Tag className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-bold text-ink">Gestion des tags &amp; catégories</span>
                    <span className="block text-[11.5px] text-ink-muted">
                      Personnaliser les catégories et règles de tri
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-ink-muted" />
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={mailDensity === "compact"}
                onClick={() => setMailDensity(mailDensity === "compact" ? "cozy" : "compact")}
                className="focus-row flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-surface-2"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-surface-2 text-ink-soft">
                  <SlidersHorizontal className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-bold text-ink">Affichage compact</span>
                  <span className="block text-[11.5px] text-ink-muted">
                    Afficher plus de messages à l'écran
                  </span>
                </span>
                <span
                  className={cn(
                    "relative inline-block h-[22px] w-10 shrink-0 rounded-full transition-colors",
                    mailDensity === "compact" ? "bg-accent" : "bg-line",
                  )}
                >
                  <span
                    className={cn(
                      "absolute top-[3px] left-[3px] size-4 rounded-full bg-white transition-transform",
                      mailDensity === "compact" && "translate-x-[18px]",
                    )}
                  />
                </span>
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={filtersOpen}
                onClick={() => {
                  setFiltersOpen(!filtersOpen);
                  setBalMenuOpen(false);
                  scrollRef.current?.scrollTo(0, 0);
                }}
                className="focus-row flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-surface-2"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-surface-2 text-ink-soft">
                  <Sparkles className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-bold text-ink">Filtres &amp; statistiques</span>
                  <span className="block text-[11.5px] text-ink-muted">
                    Afficher tous les filtres et le compteur conv. / spam
                  </span>
                </span>
                <span
                  className={cn(
                    "relative inline-block h-[22px] w-10 shrink-0 rounded-full transition-colors",
                    filtersOpen ? "bg-accent" : "bg-line",
                  )}
                >
                  <span
                    className={cn(
                      "absolute top-[3px] left-[3px] size-4 rounded-full bg-white transition-transform",
                      filtersOpen && "translate-x-[18px]",
                    )}
                  />
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      <CategoryManagerSheet
        open={categoriesOpen}
        autoSuggest={categoriesAutoSuggest}
        onClose={() => {
          setCategoriesOpen(false);
          setCategoriesAutoSuggest(false);
        }}
        onRetriage={() => triageMails(mails, true)}
      />
    </div>
  );
}

export function AccountSwitchSheet({
  active,
  onSelect,
  onClose,
}: {
  active: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const { mailAccounts, readOnly, openConnect, accountUnread } = useMailStore();
  const rows = [
    ...(mailAccounts.length > 1
      ? [
          {
            id: ALL_ACCOUNTS,
            label: "Tous les comptes",
            email: "Boîte unifiée",
            color: "var(--accent)",
            glyph: "∀",
          },
        ]
      : []),
    ...mailAccounts.map((account) => ({
      id: account.id,
      label: account.label,
      email: account.email,
      color: account.color,
      glyph: account.label[0] ?? "?",
    })),
  ];

  return (
    <div className="flex h-full flex-col">
      <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-line" />
      <div className="flex items-baseline justify-between px-5 pt-3 pb-2">
        <h2 className="text-[15px] font-bold tracking-tight text-ink">Comptes</h2>
        <button type="button" onClick={onClose} className="text-[11.5px] font-bold text-accent-ink">
          Fermer
        </button>
      </div>

      <div className="flex-1 space-y-1.5 overflow-y-auto no-scrollbar px-3 pb-4">
        {rows.map((row) => {
          const isActive = row.id === active;
          const unread = accountUnread(row.id);
          return (
            <button
              key={row.id}
              type="button"
              onClick={() => {
                onSelect(row.id);
                onClose();
              }}
              className={cn(
                "flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors",
                isActive ? "bg-accent-soft ring-1 ring-accent-ring/60" : "hover:bg-surface-2",
              )}
            >
              <span
                className="grid size-9 shrink-0 place-items-center rounded-xl text-[12px] font-black"
                style={{ backgroundColor: row.color, color: accentContrast(row.color) }}
              >
                {row.glyph}
              </span>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate text-[13px] font-bold text-ink">{row.label}</span>
                <span className="block truncate text-[11px] font-medium text-ink-muted">{row.email}</span>
              </span>
              {unread > 0 && (
                <span className="rounded-full bg-accent px-2 py-0.5 text-[10.5px] font-bold text-accent-contrast">
                  {unread}
                </span>
              )}
            </button>
          );
        })}

        {readOnly ? null : (
          <button
            type="button"
            onClick={() => {
              onClose();
              openConnect();
            }}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-line py-3 text-[12.5px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink"
          >
            <Plus className="size-4" />
            Ajouter un compte
          </button>
        )}
      </div>
    </div>
  );
}

const FOLDER_ICONS = {
  inbox: Inbox,
  unified: Layers,
  merged: Layers,
  sent: Send,
  drafts: PenLine,
  archive: Archive,
  spam: ShieldAlert,
  trash: Trash2,
  other: Inbox,
} as const;

function SheetFolderRow({
  path,
  icon: Icon,
  label,
  total,
  unread = 0,
  active = false,
  depth = 0,
  expanded,
  onToggle,
  onSelect,
  reorder = false,
  onMoveUp,
  onMoveDown,
}: {
  path: string;
  icon: LucideIcon;
  label: string;
  total?: number;
  unread?: number;
  active?: boolean;
  depth?: number;
  expanded?: boolean;
  onToggle?: () => void;
  onSelect?: () => void;
  reorder?: boolean;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
}) {
  const row = onSelect ? (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors",
        active ? "bg-accent-soft ring-1 ring-accent-ring/60" : "hover:bg-surface-2",
      )}
    >
      <span
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-xl",
          active ? "bg-surface text-accent-ink" : "bg-surface-2 text-ink-soft",
        )}
      >
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px] font-bold text-ink">{label}</span>
      {total === undefined ? null : (
        <span className="shrink-0 text-[10.5px] font-semibold text-ink-muted">{total}</span>
      )}
      {unread > 0 && (
        <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 text-[10.5px] font-bold text-accent-contrast">
          {unread}
        </span>
      )}
    </button>
  ) : (
    <span className="block truncate rounded-2xl px-3 py-2.5 text-[13px] font-bold text-ink-muted">
      {label}
    </span>
  );

  return (
    <div
      data-folder-row={path}
      className="flex items-center"
      style={depth ? { paddingLeft: depth * 18 } : undefined}
    >
      {onToggle ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label={`${expanded ? "Replier" : "Déplier"} ${label}`}
          className="focus-ring grid size-8 shrink-0 place-items-center rounded-lg text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink"
        >
          <ChevronDown
            className={cn("size-3.5 transition-transform", !expanded && "-rotate-90")}
          />
        </button>
      ) : depth ? (
        <span className="size-8 shrink-0" />
      ) : null}
      <div className="min-w-0 flex-1">{row}</div>
      {reorder ? (
        <div className="flex shrink-0 items-center">
          <MoveButton label={`Monter ${label}`} onClick={onMoveUp} icon={ChevronUp} />
          <MoveButton label={`Descendre ${label}`} onClick={onMoveDown} icon={ChevronDown} />
        </div>
      ) : null}
    </div>
  );
}

function MoveButton({
  label,
  onClick,
  icon: Icon,
}: {
  label: string;
  onClick?: () => void;
  icon: LucideIcon;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={!onClick}
      onClick={onClick}
      className="focus-ring grid size-10 place-items-center rounded-xl text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent"
    >
      <Icon className="size-4" />
    </button>
  );
}

export function MailboxSheet({
  folder,
  onSelect,
  onClose,
}: {
  folder: FolderId;
  onSelect: (id: FolderId, path: string | null) => void;
  onClose: () => void;
}) {
  const {
    account,
    mode,
    readOnly,
    folderOptions,
    folderPath,
    emptyTrash,
    folderStats,
    hiddenFolderOptions,
    folderOrder,
    setFolderOrder,
  } = useMailStore();
  const trashCount = folderStats("trash").total;
  const [reordering, setReordering] = useState(false);
  const reorderable = mode === "api" && account !== ALL_ACCOUNTS && !readOnly;
  const rows = useFolderTree(folderOptions, folderOrder);

  const siblingsAt = (depth: number, parentPath: string | null) =>
    rows
      .filter((row) => row.depth === depth && row.parentPath === parentPath)
      .map((row) => row.node.path);

  const move = (path: string, depth: number, parentPath: string | null, offset: -1 | 1) => {
    const siblings = siblingsAt(depth, parentPath);
    const target = siblings[siblings.indexOf(path) + offset];
    if (!target) return;
    setFolderOrder(moveFolderPath(folderOrder, siblings, path, target, offset > 0));
  };

  return (
    <div className="flex h-full flex-col">
      <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-line" />
      <div className="flex items-baseline justify-between px-5 pt-3 pb-2">
        <h2 className="text-[15px] font-bold tracking-tight text-ink">Dossiers</h2>
        <div className="flex items-center gap-3">
          {reorderable ? (
            <button
              type="button"
              onClick={() => setReordering((value) => !value)}
              aria-pressed={reordering}
              className="text-[11.5px] font-bold text-ink-muted transition-colors hover:text-ink"
            >
              {reordering ? "Terminé" : "Réordonner"}
            </button>
          ) : null}
          <button type="button" onClick={onClose} className="text-[11.5px] font-bold text-accent-ink">
            Fermer
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-1 overflow-y-auto no-scrollbar px-3 pb-4">
        {rows.map((row) => {
          const entry = row.node.item;
          const stats = entry ? folderStats(entry.id, entry.path) : null;
          const siblings = reordering ? siblingsAt(row.depth, row.parentPath) : [];
          const index = siblings.indexOf(row.node.path);
          return (
            <SheetFolderRow
              key={row.node.path}
              path={row.node.path}
              icon={entry ? FOLDER_ICONS[entry.id] : FOLDER_ICONS.other}
              label={entry?.label ?? row.node.name}
              total={stats?.total}
              unread={stats?.unread ?? 0}
              active={
                entry !== null &&
                folder === entry.id &&
                (entry.id !== "other" || row.node.path === folderPath)
              }
              depth={row.depth}
              expanded={row.expanded}
              onToggle={row.hasChildren ? row.toggle : undefined}
              onSelect={
                entry
                  ? () => {
                      onSelect(entry.id, entry.id === "other" ? entry.path : null);
                      onClose();
                    }
                  : undefined
              }
              reorder={reordering}
              onMoveUp={
                entry && index > 0
                  ? () => move(row.node.path, row.depth, row.parentPath, -1)
                  : undefined
              }
              onMoveDown={
                entry && index >= 0 && index < siblings.length - 1
                  ? () => move(row.node.path, row.depth, row.parentPath, 1)
                  : undefined
              }
            />
          );
        })}

        <HiddenFoldersRail count={hiddenFolderOptions.length} variant="mobile">
          {hiddenFolderOptions.map((entry) => (
            <button
              key={entry.path}
              type="button"
              onClick={() => {
                onSelect("other", entry.path);
                onClose();
              }}
              className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-ink-soft transition-colors hover:bg-surface-2"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2 text-ink-soft">
                <FOLDER_ICONS.other className="size-4" />
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] font-bold text-ink">{entry.label}</span>
            </button>
          ))}
        </HiddenFoldersRail>

        {trashCount > 0 && (
          <div className="pt-1">
            <EmptyTrashButton count={trashCount} onConfirm={emptyTrash} variant="mobile" />
          </div>
        )}
      </div>
    </div>
  );
}
