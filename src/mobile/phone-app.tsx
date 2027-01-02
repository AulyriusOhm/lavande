import { lazy, memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { PenLine, X } from "lucide-react";
import { isFolderHidden, usePrefs } from "@/lib/prefs";
import type { MailSuggestion, Task } from "@/lib/tasks";
import { isoDate, sortTasks, taskFromSuggestion } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { insertAt } from "@/lib/draft";
import { useMailStore } from "@/lib/store";
import { suggestFolderForMail } from "@/lib/guards";
import {
  applyTrustRules,
  eventDraftFromMail,
  indexDecisions,
  taskDraftFromMail,
  triageDecisionFor,
} from "@/lib/triage";
import { Dock } from "@/components/dock";
import { enabledTabs, isTabId, type TabId } from "@/lib/main-tabs";
import { useExtensionTab } from "@/extensions/main-tab";
import type { Installed } from "@/extensions/store";
import { AccountSwitchSheet, InboxScreen as InboxView, MailboxSheet } from "@/screens/inbox-screen";
import { MailContextMenu } from "@/components/mail-context-menu";
import { AnalysePanel } from "@/components/analyse-panel";
import {
  AiActionPlanPanel,
  SelectionAiBusyBanner,
  SelectionContextMenu,
  SelectionPromptBar,
} from "@/components/selection-ai";
import { useMailSelectionAi } from "@/components/use-selection-ai";
import { isPromptInjection } from "@/lib/decision";
import { SearchScreen } from "@/screens/search-screen";
import { Deferred } from "@/components/ui/deferred";
import { CleanupScreen, ConnectScreen, ExtensionScreen, PgpScreen, ShortcutsOverlay } from "@/screens/lazy-screens";
import { McpApprovalHost, McpScreen } from "@/screens/mcp-screen";
import { NewTaskSheet, createTask, type NewTaskDraft } from "@/screens/new-task-sheet";
import { useEventFollowUp } from "@/components/event-tasks";
import { NewEventSheet, type NewEventDraft } from "@/screens/new-event-sheet";
import { EventDetailSheet } from "@/screens/event-detail-sheet";
import { copyConversation } from "@/lib/copy-conversation";
import { MessageScreen } from "@/screens/message-screen";
import { ComposeScreen, useDraftPill } from "@/screens/compose-screen";
import { hasEscapeLayer } from "@/desktop/escape";
import { cleanupScope } from "@/lib/cleanup";
import { ThreadSummary } from "@/components/thread-summary";
import { Notice } from "@/components/ui/notice";
import { useFocusTrap } from "@/components/ui/modal-dialog";
import { conflictingIds, type CalendarEvent } from "@/lib/calendar";
import type { Mail } from "@/lib/mail";
import { caldavSourceIdOf, useCalendars, isExternalCalendar } from "@/lib/calendars";
import {
  caldavWriteFailure,
  commitIcsState,
  deleteCaldavEvent,
  externalCalendarEvents,
  updateCaldavEvent,
  useExternalCalendarRefresh,
  useGoogleCalendarAutoAttach,
  useZimbraCalendarAutoAttach,
} from "@/lib/ics";
import { isZimbraAccount, useZimbraContactsAutoSync } from "@/lib/zimbra";
import { useMutedAccountsSync, useWidgetAgendaSync } from "@/lib/background-sync";
import { useAiSync } from "@/lib/ai-sync";
import { haptic } from "@/lib/haptics";
import { AccountRemoveDialog, BackendBanner, BackendLoading, ReadOnlyBanner } from "@/components/backend-status";
import { WelcomeOnboarding, hasCompletedWelcome } from "@/screens/welcome-onboarding";
import { isRemote } from "@/lib/connection";
import { ALL_ACCOUNTS } from "@/lib/accounts";
import {
  NOTIFICATION_OPEN_EVENT,
  consumePendingNotificationOpen,
  findNotificationMail,
  findWidgetEvent,
  type MailNotificationTarget,
  type WidgetEventTarget,
} from "@/lib/notification-open";
import { buildThreads } from "@/lib/threads";
import { useShortcuts } from "@/lib/shortcuts";
import { appShortcuts, type MailNavigation } from "@/lib/app-shortcuts";
import { zimbraAccountOf } from "@/components/zimbra-account";
import { closeTopBackLayer, onAndroidBack } from "@/lib/back";

const InboxScreen = memo(InboxView);
const CalendarScreen = memo(lazy(() =>
  import("@/screens/calendar-screen").then((m) => ({ default: m.CalendarScreen })),
));
const PlanningScreen = memo(lazy(() =>
  import("@/screens/planning-screen").then((m) => ({ default: m.PlanningScreen })),
));
const SettingsScreen = memo(lazy(() =>
  import("@/screens/settings-screen").then((m) => ({ default: m.SettingsScreen })),
));
const TaskScreen = lazy(() => import("@/screens/task-screen").then((m) => ({ default: m.TaskScreen })));

function TabPane({ id, active, children }: { id: TabId; active: boolean; children: ReactNode }) {
  return (
    <div inert={!active} className="h-full w-full shrink-0 [contain:layout_style_paint]">
      <Deferred when={active || id === "inbox"}>{children}</Deferred>
    </div>
  );
}

function DeferredSheet({ children }: { children: ReactNode }) {
  return (
    <div className="mobile-app-sheet relative h-full w-full overflow-hidden">
      <Deferred>{children}</Deferred>
    </div>
  );
}

const OVERLAY_STATE = { lavandeOverlay: true };
const SLIDE_TRANSITION = { duration: 0.26, ease: [0.22, 1, 0.36, 1] } as const;

export function PhoneApp({ native }: { native?: boolean }) {
  const { notify } = useMailStore();
  useGoogleCalendarAutoAttach(notify);
  useZimbraCalendarAutoAttach(notify);
  useZimbraContactsAutoSync();
  useAiSync();
  const extension = useExtensionTab();
  return <PhoneLayout native={native} extension={extension} />;
}

export function PhoneLayout({ native, desktopView, onDesktopViewChange, onDialogChange, extension }: {
  native?: boolean;
  extension?: Installed | null;
  desktopView?: TabId;
  onDesktopViewChange?: (view: TabId) => void;
  onDialogChange?: (open: boolean) => void;
}) {
  const desktop = desktopView !== undefined;
  const prefs = usePrefs();
  const { calendarEnabled, planningEnabled } = prefs;
  const {
    mails,
    account,
    accountById,
    folder,
    tasks,
    suggestions,
    events,
    selectedDate,
    openMail: currentMail,
    openThread: loadedThread,
    notices,
    composeOpen,
    composeDraft,
    composeTitle,
    composeSending,
    composeSendError,
    resumeCompose,
    setAccount,
    setFolder,
    setTasks,
    setEvents,
    setSelectedDate,
    setComposeDraft,
    notify,
    dismissNotice,
    toggleStar,
    mailAction,
    bulkMailAction,
    moveToInbox,
    moveToFolder,
    restoreMail,
    addSuggestion,
    dismissSuggestion,
    openMessage,
    closeMessage,
    bodyFetching,
    fetchBody,
    resumeDraft,
    openComposer,
    closeCompose,
    replyTo,
    forwardMail,
    sendDraft,
    analyse,
    runAnalyse,
    closeAnalyse,
    acceptAnalyseTask,
    acceptAnalyseEvent,
    openReplyWithBody,
    folderOptions,
    folderRecords,
    decisions,
    isDecisionReady,
    triageMails,
    setInboxActive,
    trustSender,
    trustDomain,
    mode,
    readOnly,
    accounts,
    phase,
    connectOpen,
    closeConnect,
    removeTarget,
    cancelRemoveAccount,
    refreshInbox,
    openNotificationTarget,
  } = useMailStore();
  const order = useMemo<TabId[]>(
    () => enabledTabs(calendarEnabled, planningEnabled, extension).map((tab) => tab.id),
    [calendarEnabled, planningEnabled, extension],
  );

  const [mobileTab, setMobileTab] = useState<TabId>(() => {
    const initial = window.location.hash.slice(1);
    return isTabId(initial) ? initial : "inbox";
  });
  const tab = desktopView ?? mobileTab;
  const setTab = onDesktopViewChange ?? setMobileTab;
  const openMail = desktop && tab !== "inbox" ? null : currentMail;
  const [searchOpen, setSearchOpen] = useState(false);
  const [pgpOpen, setPgpOpen] = useState(false);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [contextMail, setContextMail] = useState<Mail | null>(null);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [detail, setDetail] = useState<{ task: Task; suggestion?: MailSuggestion } | null>(null);
  const [taskDraftOpen, setTaskDraftOpen] = useState(false);
  const [taskDraft, setTaskDraft] = useState<NewTaskDraft | null>(null);
  const [eventDraftOpen, setEventDraftOpen] = useState(false);
  const [eventDraft, setEventDraft] = useState<NewEventDraft | null>(null);
  const [eventDetail, setEventDetail] = useState<CalendarEvent | null>(null);
  const [eventEdit, setEventEdit] = useState<CalendarEvent | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [movingTask, setMovingTask] = useState<Task | null>(null);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupScanning, setCleanupScanning] = useState(false);

  // Un message lu par UID peut précéder à la fois sa liste et son fil complet.
  const [notificationTarget, setNotificationTarget] = useState<MailNotificationTarget | null>(null);
  const openThread = useMemo(() => {
    if (loadedThread || !openMail) return loadedThread;
    if (desktop) return buildThreads([openMail])[0];
    if (!notificationTarget) return;
    if (findNotificationMail([openMail], notificationTarget)) return buildThreads([openMail])[0];
  }, [desktop, loadedThread, openMail, notificationTarget]);

  const [pendingEvent, setPendingEvent] = useState<WidgetEventTarget | null>(null);
  const pickCalendarDay = useCallback((date: string) => {
    setPendingEvent(null);
    setSelectedDate(date);
  }, [setSelectedDate]);
  const { keepDraft, minimize, closePillSafely } = useDraftPill(desktop);
  const { save: createWithFollowUp, cancel: cancelFollowUp } = useEventFollowUp(notify);
  const closeEventDraft = useCallback(() => {
    cancelFollowUp();
    setEventDraftOpen(false);
    setEventDraft(null);
    setEventEdit(null);
  }, [cancelFollowUp]);
  const navigation = {
    openNotificationTarget, refreshInbox, account, setFolder, openComposer, minimize, calendarEnabled, readOnly,
  };
  const notificationRef = useRef(navigation);
  notificationRef.current = navigation;

  useEffect(() => {
    if (desktop || mode !== "api" || phase !== "ready") return;
    let controller = new AbortController();
    let running = false;
    let again = false;
    const drain = async (): Promise<void> => {
      if (controller.signal.aborted) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          const target = await consumePendingNotificationOpen();
          if (controller.signal.aborted) break;
          if (!target) continue;
          // Seul un nouveau toucher, pas un simple focus, annule la recherche précédente.
          controller.abort();
          controller = new AbortController();
          const { signal } = controller;
          setAccountsOpen(false);
          setFoldersOpen(false);
          setPendingEvent(null);
          setContextMail(null);
          setDetail(null);
          setMovingTask(null);
          setEventDetail(null);
          closeEventDraft();
          setTaskDraftOpen(false);
          setPgpOpen(false);
          setMcpOpen(false);
          setCleanupOpen(false);
          setSearchOpen(false);
          setHelpOpen(false);
          closeMessage();
          setNotificationTarget(null);
          const current = notificationRef.current;
          if (target.kind !== "compose") current.minimize();
          if (target.kind === "agenda" || target.kind === "event" || target.kind === "create") {
            if (!current.calendarEnabled) {
              notify("Active l’agenda dans les réglages pour l’ouvrir.");
              continue;
            }
            const date = target.time ? new Date(target.time * 1000) : new Date();
            setTab("calendar");
            setSelectedDate(isoDate(date));
            if (target.kind === "event") setPendingEvent(target);
            if (target.kind === "create" && !current.readOnly) {
              const start = date.toTimeString().slice(0, 5);
              if (target.time && start !== "00:00") setEventDraft({ start });
              setEventDraftOpen(true);
            }
            continue;
          }
          setTab("inbox");
          if (target.kind === "compose") {
            current.openComposer();
          } else if (target.kind === "mail") {
            void current.openNotificationTarget(target, signal).then((opened) => {
              if (opened && !signal.aborted) setNotificationTarget(target);
            });
          } else {
            current.setFolder(current.account === ALL_ACCOUNTS ? "unified" : "inbox");
            current.refreshInbox();
          }
        } while (again && !controller.signal.aborted);
      } finally {
        running = false;
      }
    };
    // Ne pas consommer la cible dans le montage provisoire de StrictMode.
    queueMicrotask(() => void drain());
    const onSignal = () => void drain();
    const onVisible = () => {
      if (document.visibilityState !== "hidden") void drain();
    };
    window.addEventListener(NOTIFICATION_OPEN_EVENT, onSignal);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      controller.abort();
      window.removeEventListener(NOTIFICATION_OPEN_EVENT, onSignal);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [desktop, mode, phase, closeMessage, setTab, closeEventDraft, notify, setSelectedDate]);

  const decisionIndex = useMemo(() => indexDecisions(decisions), [decisions]);
  const openMailDecision = useMemo(() => {
    if (!openMail) return null;
    const raw = triageDecisionFor(openMail, decisionIndex.byKey, decisionIndex.byMessageId);
    return raw ? applyTrustRules(raw, openMail.email, prefs.decision) : null;
  }, [openMail, decisionIndex, prefs.decision]);

  const openMailCustomFolders = useMemo(() => {
    if (!openMail) return [];
    const accId = openMail.source?.accountId ?? openMail.account;
    const fromRecords = folderRecords
      .filter(
        (record) =>
          record.accountId === accId &&
          record.role === "other" &&
          !isFolderHidden(prefs.hiddenFolders, accId, record.path),
      )
      .map((record) => ({ path: record.path, label: record.name }));
    if (fromRecords.length > 0) return fromRecords;
    return folderOptions
      .filter((option) => option.id === "other")
      .map((option) => ({ path: option.path, label: option.label }));
  }, [folderOptions, folderRecords, openMail, prefs.hiddenFolders]);

  const cleanupMails = useMemo(() => cleanupScope(mails, account), [mails, account]);
  const handleScanMoreCleanup = useCallback(async () => {
    if (cleanupScanning) return;
    const untriaged = cleanupMails.filter(
      (mail) =>
        mail.source && !triageDecisionFor(mail, decisionIndex.byKey, decisionIndex.byMessageId),
    );
    if (untriaged.length === 0) return;
    setCleanupScanning(true);
    try {
      await triageMails(untriaged.slice(0, 50), false);
    } finally {
      setCleanupScanning(false);
    }
  }, [cleanupScanning, decisionIndex, cleanupMails, triageMails]);

  const handleSuggestFolder = useCallback(
    (mail: Mail) => {
      const config =
        isDecisionReady && !prefs.decision.daemonHasKey
          ? { ...prefs.decision, enabled: true, daemonHasKey: true }
          : prefs.decision;
      return suggestFolderForMail(
        config,
        {
          from: `${mail.name} <${mail.email}>`,
          subject: mail.subject,
          excerpt: mail.preview || mail.body.join(" "),
          folders: openMailCustomFolders,
        },
        { useDaemon: mode === "api" },
      );
    },
    [isDecisionReady, mode, openMailCustomFolders, prefs.decision],
  );

  const mailNav = useRef<MailNavigation | null>(null);

  const index = Math.max(order.indexOf(tab), 0);


  useEffect(() => {
    if (tab === "extension" && extension === undefined) return;
    if (!order.includes(tab)) setTab("inbox");
  }, [order, tab, setTab, extension]);

  const closeTaskDraft = useCallback(() => {
    setTaskDraftOpen(false);
    setTaskDraft(null);
  }, []);

  const openEventEdit = useCallback((target: CalendarEvent) => {
    setEventDetail(null);
    setEventEdit(target);
  }, []);

  useEffect(() => {
    setInboxActive(tab === "inbox" && !pgpOpen && !mcpOpen && !cleanupOpen);
  }, [cleanupOpen, mcpOpen, pgpOpen, setInboxActive, tab]);

  const layers: [boolean, () => void][] = [
    [helpOpen, () => setHelpOpen(false)],
    [Boolean(removeTarget), cancelRemoveAccount],
    [connectOpen, closeConnect],
    [composeOpen, minimize],
    [Boolean(eventEdit), () => closeEventDraft()],
    [eventDraftOpen, () => closeEventDraft()],
    [Boolean(eventDetail), () => setEventDetail(null)],
    [taskDraftOpen, () => closeTaskDraft()],
    [accountsOpen, () => setAccountsOpen(false)],
    [foldersOpen, () => setFoldersOpen(false)],
    [Boolean(contextMail), () => setContextMail(null)],
    [Boolean(movingTask), () => setMovingTask(null)],
    [Boolean(openMail), () => closeMessage()],
    [cleanupOpen, () => setCleanupOpen(false)],
    [Boolean(detail), () => setDetail(null)],
    [pgpOpen, () => setPgpOpen(false)],
    [mcpOpen, () => setMcpOpen(false)],
    [searchOpen, () => setSearchOpen(false)],
  ];
  const searchDialog = useRef<HTMLDivElement>(null);
  const taskDialog = useRef<HTMLDivElement>(null);
  const eventDialog = useRef<HTMLDivElement>(null);
  useFocusTrap(searchDialog, searchOpen && !openMail && !composeOpen);
  useFocusTrap(taskDialog, taskDraftOpen);
  useFocusTrap(eventDialog, eventDraftOpen || Boolean(eventEdit));

  const depth = layers.filter(([open]) => open).length;
  const hasLocalOverlay = depth > (openMail ? 1 : 0);
  useEffect(() => onDialogChange?.(hasLocalOverlay), [onDialogChange, hasLocalOverlay]);
  const layerStack = useRef(layers);
  layerStack.current = layers;
  const depthRef = useRef(depth);
  depthRef.current = depth;
  const sentinel = useRef(false);
  const awaitingBack = useRef(false);
  const tabRef = useRef(tab);
  tabRef.current = tab;

  useEffect(() => {
    const closeTop = () => layerStack.current.find(([open]) => open)?.[1]();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape" || depthRef.current === 0 || hasEscapeLayer()) return;
      event.preventDefault();
      closeTop();
    };

    const onPopState = () => {
      if (awaitingBack.current) {
        awaitingBack.current = false;
        if (depthRef.current > 0) {
          sentinel.current = true;
          window.history.pushState(OVERLAY_STATE, "");
        }
        return;
      }
      if (depthRef.current === 0) return;
      closeTop();
      if (depthRef.current > 1) window.history.pushState(OVERLAY_STATE, "");
      else sentinel.current = false;
    };

    window.addEventListener("keydown", onKeyDown);
    if (!desktop) window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("popstate", onPopState);
    };
  }, [desktop]);

  useEffect(() => {
    if (desktop) return;
    if (depth === 0) {
      if (!sentinel.current) return;
      sentinel.current = false;
      awaitingBack.current = true;
      window.history.back();
      return;
    }
    if (sentinel.current || awaitingBack.current) return;
    sentinel.current = true;
    window.history.pushState(OVERLAY_STATE, "");
  }, [depth, desktop]);

  const changeTab = useCallback((next: TabId) => {
    haptic("light");
    setTab(next);
    setMovingTask(null);
  }, [setTab]);

  useEffect(() => {
    if (desktop) return;
    const closeTop = () => layerStack.current.find(([open]) => open)?.[1]();

    return onAndroidBack(() => {
      if (closeTopBackLayer()) return;
      if (depthRef.current > 0) {
        closeTop();
        return;
      }
      if (tabRef.current !== "inbox") {
        changeTab("inbox");
        return;
      }
      void import("@tauri-apps/plugin-process").then(({ exit }) => exit(0));
    });
  }, [changeTab, desktop]);

  const openAccounts = useCallback(() => setAccountsOpen(true), []);
  const openFolders = useCallback(() => setFoldersOpen(true), []);
  const openSearch = useCallback(() => {
    closeMessage();
    setSearchOpen(true);
  }, [closeMessage]);
  const openPgp = useCallback(() => setPgpOpen(true), []);
  const openMcp = useCallback(() => setMcpOpen(true), []);
  const openCleanup = useCallback(() => setCleanupOpen(true), []);
  const openTaskDraft = useCallback(
    (draft?: NewTaskDraft) => {
      if (readOnly) return;
      setTaskDraft(draft ?? null);
      setTaskDraftOpen(true);
    },
    [readOnly],
  );
  const openTask = useCallback((task: Task) => setDetail({ task }), []);
  const openSuggestion = useCallback(
    (suggestion: MailSuggestion) =>
      setDetail({ task: taskFromSuggestion(suggestion, "sugg-" + suggestion.id), suggestion }),
    [],
  );
  const openEventDraft = useCallback(
    (init?: string | NewEventDraft) => {
      if (readOnly) return;
      if (typeof init === "string") {
        setSelectedDate(init);
        setEventDraft(null);
      } else {
        if (init?.date) setSelectedDate(init.date);
        setEventDraft(init ?? null);
      }
      setEventDraftOpen(true);
    },
    [readOnly, setSelectedDate],
  );

  const selectionAi = useMailSelectionAi({
    mail: openMail,
    readOnly,
    onOpenReply: (target, body, replyAll) => openReplyWithBody(target, body, replyAll),
    onOpenNewTask: openTaskDraft,
    onOpenNewEvent: openEventDraft,
  });
  const openMailInjectionAlert = Boolean(
    openMailDecision && isPromptInjection(openMailDecision, prefs.decision.thresholds),
  );
  const openMailFromEvent = useCallback(
    (event: CalendarEvent) => {
      const mail = mails.find((entry) => entry.id === event.mailId);
      if (mail) openMessage(mail);
    },
    [mails, openMessage],
  );
  const availableMailIds = useMemo(() => new Set(mails.map((mail) => mail.id)), [mails]);
  const openEvent = useCallback((target: CalendarEvent) => setEventDetail(target), []);
  const openEventMail = useCallback(() => {
    if (!eventDetail) return;
    const target = eventDetail;
    setEventDetail(null);
    openMailFromEvent(target);
  }, [eventDetail, openMailFromEvent]);
  const [calendars] = useCalendars();
  const { ics } = useExternalCalendarRefresh(calendars, notify);
  const externalEvents = useMemo(() => externalCalendarEvents(ics, calendars), [ics, calendars]);
  const sourceCount = useMemo(() => calendars.filter(isExternalCalendar).length, [calendars]);
  const detailConflict = Boolean(
    eventDetail && conflictingIds([...events, ...externalEvents]).has(eventDetail.id),
  );
  const updateEvent = useCallback(
    async (next: CalendarEvent): Promise<string | null> => {
      const def = next.caldav
        ? calendars.find((entry) => caldavSourceIdOf(entry) === next.caldav?.sourceId)
        : undefined;
      if (next.caldav && !def) {
        return "Calendrier CalDAV introuvable · relisez les réglages des calendriers";
      }
      if (def) {
        try {
          commitIcsState(
            await updateCaldavEvent(def, next, {
              title: next.title,
              date: next.date,
              ...(next.start && next.end ? { start: next.start, end: next.end } : {}),
              location: next.location,
              description: next.description,
              ...(next.attendees?.length ? { attendees: next.attendees } : {}),
            }),
          );
          notify("Rendez-vous mis à jour");
          return null;
        } catch (error) {
          return await caldavWriteFailure(def, error);
        }
      }
      setEvents((current) => current.map((entry) => (entry.id === next.id ? next : entry)));
      notify("Rendez-vous mis à jour");
      return null;
    },
    [calendars, notify, setEvents],
  );

  const removeEvent = useCallback(
    async (target: CalendarEvent) => {
      if (!target.caldav) {
        setEvents((current) => current.filter((entry) => entry.id !== target.id));
        notify("Rendez-vous supprimé");
        setEventDetail(null);
        return;
      }
      const def = calendars.find((entry) => caldavSourceIdOf(entry) === target.caldav?.sourceId);
      if (!def) {
        notify("Calendrier CalDAV introuvable · relisez les réglages des calendriers");
        return;
      }
      try {
        commitIcsState(await deleteCaldavEvent(def, target));
        notify("Rendez-vous supprimé");
        setEventDetail(null);
      } catch (error) {
        notify(await caldavWriteFailure(def, error));
      }
    },
    [calendars, notify, setEvents],
  );

  const widgetEvents = useMemo(() => [...events, ...externalEvents], [events, externalEvents]);
  useMutedAccountsSync(accounts, prefs.perimeters, prefs.notifications);
  useWidgetAgendaSync(widgetEvents, calendars);
  // À froid, la planification et les calendriers externes peuvent arriver après l’intent.
  useEffect(() => {
    if (!pendingEvent) return;
    if (tab !== "calendar" || eventDetail || eventDraftOpen || eventEdit) {
      setPendingEvent(null);
      return;
    }
    const event = findWidgetEvent(widgetEvents, pendingEvent);
    if (!event) return;
    setSelectedDate(event.date);
    setEventDetail(event);
    setPendingEvent(null);
  }, [pendingEvent, widgetEvents, tab, eventDetail, eventDraftOpen, eventEdit, setSelectedDate]);
  useEffect(() => {
    if (!pendingEvent) return;
    const timeout = window.setTimeout(() => setPendingEvent(null), 10_000);
    return () => window.clearTimeout(timeout);
  }, [pendingEvent]);

  const shortcutActions = useMemo(
    () => ({
      navigate: changeTab,
      calendarEnabled,
      planningEnabled,
      calendarActive: tab === "calendar",
      compose: openComposer,
      newTask: () => openTaskDraft(),
      newEvent: () => openEventDraft(),
      search: openSearch,
      toggleHelp: () => setHelpOpen((current) => !current),
      mail: {
        canMove: () => mailNav.current?.canMove() ?? false,
        canOpen: () => mailNav.current?.canOpen() ?? false,
        canAct: () => tab === "inbox" && depthRef.current === 0 && (mailNav.current?.canAct() ?? false),
        current: () => mailNav.current?.current() ?? null,
        next: () => mailNav.current?.next(),
        previous: () => mailNav.current?.previous(),
        open: () => mailNav.current?.open(),
        selectAll: () => mailNav.current?.selectAll(),
        deleteSelected: () => mailNav.current?.deleteSelected(),
        archiveSelected: () => mailNav.current?.archiveSelected(),
        toggleStarSelected: () => mailNav.current?.toggleStarSelected(),
        toggleReadSelected: () => mailNav.current?.toggleReadSelected(),
        replySelected: () => mailNav.current?.replySelected(),
        forwardSelected: () => mailNav.current?.forwardSelected(),
      },
    }),
    [changeTab, calendarEnabled, planningEnabled, tab, openComposer, openSearch, openTaskDraft, openEventDraft],
  );
  const shortcuts = useMemo(() => appShortcuts(shortcutActions), [shortcutActions]);
  const helpShortcuts = useMemo(
    () => appShortcuts({ ...shortcutActions, mail: { ...shortcutActions.mail, canAct: () => true } }),
    [shortcutActions],
  );
  const mod = useShortcuts(shortcuts);

  const openEmptyTaskDraft = useCallback(() => openTaskDraft(), [openTaskDraft]);
  const openEmptyEventDraft = useCallback(() => openEventDraft(), [openEventDraft]);

  const [welcomeDismissed, setWelcomeDismissed] = useState(() => hasCompletedWelcome());
  const [connectInitialScreen, setConnectInitialScreen] = useState<"account" | "server">("account");

  if (mode === "api" && phase === "loading") {
    return <BackendLoading />;
  }

  if (mode === "api" && phase === "empty") {
    const showWelcome = !welcomeDismissed && !isRemote();
    return (
      <div className={cn("h-full w-full", !native && "pt-[env(safe-area-inset-top,0px)]")}>
        {showWelcome ? (
          <WelcomeOnboarding
            variant="mobile"
            onAddAccount={() => {
              setConnectInitialScreen("account");
              setWelcomeDismissed(true);
            }}
            onConnectServer={() => {
              setConnectInitialScreen("server");
              setWelcomeDismissed(true);
            }}
          />
        ) : (
          <Deferred>
            <ConnectScreen initialScreen={connectInitialScreen} />
          </Deferred>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative flex h-full flex-col overflow-hidden pr-[env(safe-area-inset-right,0px)] pl-[env(safe-area-inset-left,0px)]",
        !native && "pt-[env(safe-area-inset-top,0px)] sm:pt-7",
      )}
    >
      <BackendBanner />
      <ReadOnlyBanner />
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="tab-pane">
        <div
          className="flex min-h-0 w-full flex-1 will-change-transform transition-transform duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{ transform: `translate3d(${-index * 100}%, 0, 0)` }}
        >
          {order.map((id) => (
            <TabPane key={id} id={id} active={id === tab}>
              {id === "inbox" && (
                <InboxScreen
                  mails={mails}
                  account={account}
                  folder={folder}
                  active={tab === "inbox" && !cleanupOpen}
                  navigationRef={mailNav}
                  onOpenAccounts={openAccounts}
                  onOpenFolders={openFolders}
                  onOpen={openMessage}
                  onToggleStar={toggleStar}
                  onSearch={openSearch}
                  onMailAction={mailAction}
                  onReply={replyTo}
                  onForward={forwardMail}
                  onNotSpam={moveToInbox}
                  onRestore={restoreMail}
                  onOpenMenu={setContextMail}
                  onOpenCleanup={readOnly ? undefined : openCleanup}
                  onPlanMail={readOnly ? undefined : openTaskDraft}
                  onScheduleMail={readOnly ? undefined : openEventDraft}
                />
              )}
              {id === "calendar" && (
                <CalendarScreen
                  events={events}
                  externalEvents={externalEvents}
                  sourceCount={sourceCount}
                  suggestions={suggestions}
                  onAcceptSuggestion={openEventDraft}
                  onDismissSuggestion={dismissSuggestion}
                  onOpenEvent={openEvent}
                  selectedDate={selectedDate}
                  onSelectedDateChange={pickCalendarDay}
                />
              )}
              {id === "planning" && (
                <PlanningScreen
                  tasks={tasks}
                  setTasks={setTasks}
                  suggestions={suggestions}
                  onAddSuggestion={addSuggestion}
                  onDismissSuggestion={dismissSuggestion}
                  onOpenTask={openTask}
                  onOpenSuggestion={openSuggestion}
                  onNewTask={readOnly ? undefined : openTaskDraft}
                  movingTask={movingTask}
                  onMovingChange={setMovingTask}
                />
              )}
              {id === "extension" && extension && tab !== "settings" && (
                <Deferred key={extension.sha256} when={tab === id}>
                  <div className="h-full bg-topbar-bg pt-2.5">
                    <div className="mobile-app-sheet h-full overflow-hidden">
                      <ExtensionScreen item={extension} />
                    </div>
                  </div>
                </Deferred>
              )}
              {id === "settings" && (
                <SettingsScreen
                  active={tab === id}
                  mails={mails}
                  account={account}
                  onOpenAccounts={openAccounts}
                  onOpenPgp={openPgp}
                  onOpenMcp={openMcp}
                />
              )}
            </TabPane>
          ))}
        </div>

        {composeDraft && !composeOpen && (!desktop || keepDraft()) && (
          <div
            className={cn(
              "pointer-events-none z-[24] flex justify-center px-3",
              desktop ? "shrink-0 py-1" : "absolute inset-x-0 bottom-[22px]",
              tab !== "settings" && tab !== "extension" && !readOnly && "pr-[85px]",
            )}
          >
            <div className="pointer-events-auto inline-flex items-center gap-0.5 rounded-full border border-line py-1 pr-1 pl-3.5 glass shadow-[0_14px_34px_-20px_var(--accent)]">
              <button
                type="button"
                onClick={resumeCompose}
                className="focus-ring inline-flex min-h-9 items-center gap-2 rounded-full pr-1.5 text-[11.5px] font-bold text-accent-ink transition-transform duration-200 active:scale-95"
              >
                <PenLine className="size-3.5 shrink-0" strokeWidth={2.4} />
                Reprendre le brouillon
              </button>
              <button
                type="button"
                onClick={closePillSafely}
                aria-label="Fermer le brouillon"
                className="focus-ring relative grid size-8 shrink-0 place-items-center rounded-full text-ink-muted transition-colors before:absolute before:-inset-1.5 before:rounded-full before:content-[''] hover:bg-surface-2 hover:text-ink"
              >
                <X className="size-3.5" strokeWidth={2.4} />
              </button>
            </div>
          </div>
        )}
      </div>

      <Dock
        extension={extension}
        active={tab}
        onChange={changeTab}
        onCompose={openComposer}
        onNewTask={openEmptyTaskDraft}
        onNewEvent={openEmptyEventDraft}
        readOnly={readOnly}
      />

      <AnimatePresence>
        {openMail && openThread && (
            <motion.div
              key={openMail.id}
              className="absolute inset-0 z-[36] bg-topbar-bg will-change-transform"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <div className="mobile-app-sheet relative h-full w-full overflow-hidden">
                <MessageScreen
                thread={openThread}
                threadSummary={<ThreadSummary messages={openThread.messages} />}
                readOnly={readOnly}
                bodyFetching={bodyFetching}
                onFetchBody={fetchBody}
                onClose={() => closeMessage()}
                onToggleStar={() => toggleStar(openMail)}
                onReply={replyTo}
                onReplyAll={(mail) => replyTo(mail, true)}
                onForward={forwardMail}
                onOpen={openMessage}
                onOpenMenu={setContextMail}
                selfEmail={accountById(openMail.account)?.email}
                accountZimbra={isZimbraAccount(accountById(openMail.account))}
                onAnalyse={(mail) => void runAnalyse(mail)}
                onResume={resumeDraft}
                onArchive={(mail) => mailAction("archive", mail)}
                onDelete={(mail) => mailAction("delete", mail)}
                onNotSpam={(mail) => moveToInbox(mail)}
                onRestore={(mail) => restoreMail(mail)}
                onOpenPgp={() => {
                  closeMessage();
                  openPgp();
                }}
                decision={openMailDecision}
                customFolders={openMailCustomFolders}
                onMoveToFolder={moveToFolder}
                onSuggestFolder={handleSuggestFolder}
                onPlan={
                  readOnly
                    ? undefined
                    : (mail) =>
                        openTaskDraft(taskDraftFromMail(mail, undefined, openMailDecision ?? undefined))
                }
                onSchedule={readOnly ? undefined : (mail) => openEventDraft(eventDraftFromMail(mail))}
                onCopyConversation={readOnly ? undefined : () => void copyConversation(openMail, openThread.messages, notify)}
                onPromptAi={readOnly ? undefined : () => selectionAi.openPrompt()}
                onSelectionContextMenu={selectionAi.setSelectionMenu}
                onTrustSender={readOnly ? undefined : (mail) => trustSender(mail.email)}
                onTrustDomain={readOnly ? undefined : (mail) => trustDomain(mail.email)}
              />
              {selectionAi.busyLabel && !selectionAi.promptOpen ? (
                <div className="absolute inset-x-0 top-14 z-[38] shadow-lg">
                  <SelectionAiBusyBanner label={selectionAi.busyLabel} onCancel={selectionAi.cancel} />
                </div>
              ) : null}
              {selectionAi.promptOpen ? (
                <div className="absolute inset-0 z-[45] flex flex-col justify-end">
                  <button
                    type="button"
                    aria-label="Fermer le prompt IA"
                    onClick={selectionAi.closePrompt}
                    className="absolute inset-0 bg-scrim backdrop-blur-[2px]"
                  />
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="Prompt IA multi-actions"
                    className="relative max-h-[82%] overflow-y-auto rounded-t-[24px] border-t border-line bg-canvas pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] shadow-[0_-20px_60px_-20px_rgba(40,20,80,0.35)]"
                  >
                    <SelectionPromptBar
                      excerpt={selectionAi.promptExcerpt}
                      busy={Boolean(selectionAi.busyLabel)}
                      error={selectionAi.error}
                      injectionWarning={openMailInjectionAlert}
                      onSubmit={selectionAi.runPrompt}
                      onCancel={selectionAi.cancel}
                      onClose={selectionAi.closePrompt}
                    />
                  </div>
                </div>
              ) : null}
              {selectionAi.plan ? (
                <div className="absolute inset-0 z-[45] flex flex-col justify-end">
                  <button
                    type="button"
                    aria-label="Fermer les actions IA"
                    onClick={selectionAi.closePlan}
                    className="absolute inset-0 bg-scrim backdrop-blur-[2px]"
                  />
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="Actions préparées par l'IA"
                    className="relative max-h-[84%] overflow-y-auto rounded-t-[24px] border-t border-line bg-canvas pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] shadow-[0_-20px_60px_-20px_rgba(40,20,80,0.35)]"
                  >
                    <AiActionPlanPanel
                      plan={selectionAi.plan}
                      appliedIds={selectionAi.appliedIds}
                      onApply={selectionAi.applyAction}
                      onDismissAction={selectionAi.dismissAction}
                      onClose={selectionAi.closePlan}
                    />
                  </div>
                </div>
              ) : null}
              {selectionAi.selectionMenu ? (
                <SelectionContextMenu
                  selection={selectionAi.selectionMenu}
                  readOnly={readOnly}
                  calendarEnabled={selectionAi.calendarEnabled}
                  planningEnabled={selectionAi.planningEnabled}
                  onCopy={selectionAi.copySelection}
                  onAddCalendar={selectionAi.runCalendar}
                  onAddTask={selectionAi.runTask}
                  onOpenPrompt={selectionAi.openPrompt}
                  onClose={() => selectionAi.setSelectionMenu(null)}
                />
              ) : null}
              {analyse && analyse.mailId === openMail.id ? (
                <AnalysePanel
                  analyse={analyse}
                  mail={openMail}
                  variant="mobile"
                  onClose={closeAnalyse}
                  onAcceptTask={acceptAnalyseTask}
                  onAcceptEvent={acceptAnalyseEvent}
                  onUseReply={(body) => openReplyWithBody(openMail, body)}
                  onRetry={() => void runAnalyse(openMail, true)}
                />
              ) : null}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {cleanupOpen && (
            <motion.div
              key="cleanup"
              className="absolute inset-0 z-[35] bg-topbar-bg will-change-transform"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <DeferredSheet>
                <CleanupScreen
                  mails={cleanupMails}
                  decisions={decisions}
                  thresholds={prefs.decision.thresholds}
                  customCategories={prefs.decision.customCategories}
                  onTrash={(targets) => bulkMailAction("delete", targets, "cleanup")}
                  onArchive={(targets) => bulkMailAction("archive", targets, "cleanup")}
                  onRestore={mode === "api" ? undefined : (targets) => bulkMailAction("restore", targets, "cleanup")}
                  onOpenMail={(mail) => {
                    setCleanupOpen(false);
                    openMessage(mail);
                  }}
                  onScanMore={handleScanMoreCleanup}
                  scanning={cleanupScanning}
                  onClose={() => setCleanupOpen(false)}
                />
              </DeferredSheet>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {pgpOpen && (
            <motion.div
              key="pgp"
              className="absolute inset-0 z-[32] bg-topbar-bg will-change-transform"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <DeferredSheet>
                <PgpScreen onClose={() => setPgpOpen(false)} />
              </DeferredSheet>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {detail && (
            <motion.div
              key="task"
              className="absolute inset-0 z-[34] bg-topbar-bg will-change-transform"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <DeferredSheet>
                <TaskScreen
                task={detail.task}
                suggestion={Boolean(detail.suggestion)}
                mail={mails.find((mail) => mail.id === detail.task.mailId) ?? null}
                onClose={() => setDetail(null)}
                onAdd={() => {
                  if (detail.suggestion) addSuggestion(detail.suggestion);
                  setDetail(null);
                }}
                onChangeState={(state) => {
                  setTasks((current) =>
                    sortTasks(current.map((task) => (task.id === detail.task.id ? { ...task, state } : task))),
                  );
                  setDetail((current) => (current ? { ...current, task: { ...current.task, state } } : current));
                }}
                onToggleSubtask={(index) => {
                  const toggle = (task: Task): Task => ({
                    ...task,
                    subtasks: (task.subtasks ?? []).map((subtask, position) =>
                      position === index ? { ...subtask, done: !subtask.done } : subtask,
                    ),
                  });
                  setTasks((current) =>
                    current.map((task) => (task.id === detail.task.id ? toggle(task) : task)),
                  );
                  setDetail((current) => (current ? { task: toggle(current.task), suggestion: current.suggestion } : current));
                }}
                onOpenMail={() => {
                  const mail = mails.find((entry) => entry.id === detail.task.mailId);
                  if (!mail) return;
                  openMessage(mail);
                }}
                onEdit={
                  detail.suggestion || readOnly
                    ? undefined
                    : (next) => {
                        setTasks((current) =>
                          sortTasks(current.map((task) => (task.id === next.id ? next : task))),
                        );
                        setDetail((current) => (current ? { ...current, task: next } : current));
                      }
                }
                onDelete={
                  detail.suggestion || readOnly
                    ? undefined
                    : () => {
                        const removed = detail.task;
                        const at = tasks.findIndex((task) => task.id === removed.id);
                        setTasks((current) => current.filter((task) => task.id !== removed.id));
                        setDetail(null);
                        notify("Tâche supprimée", {
                          label: "Annuler",
                          run: () =>
                            setTasks((current) =>
                              current.some((task) => task.id === removed.id)
                                ? current
                                : insertAt(current, at, removed),
                            ),
                        });
                      }
                }
                />
              </DeferredSheet>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {mcpOpen && (
            <motion.div
              key="mcp"
              className="absolute inset-0 z-[33] bg-topbar-bg will-change-transform"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <div className="mobile-app-sheet relative h-full w-full overflow-hidden">
                <McpScreen onClose={() => setMcpOpen(false)} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {searchOpen && (
            <motion.div
              key="search"
              ref={searchDialog} role="dialog" aria-modal="true" aria-label="Recherche"
              className="absolute inset-0 z-30 bg-topbar-bg will-change-transform"
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 24 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="mobile-app-sheet relative h-full w-full overflow-hidden">
                <button
                  type="button"
                  onClick={() => setSearchOpen(false)}
                  aria-label="Fermer la recherche"
                  className="focus-ring absolute top-2 right-4 z-10 inline-flex min-h-11 items-center rounded-full bg-surface px-3.5 text-[12px] font-bold text-ink-soft shadow-sm"
                >
                  Fermer
                </button>
                <SearchScreen
                onOpen={openMessage}
                onToggleStar={toggleStar}
                onMailAction={mailAction}
                onReply={replyTo}
                onNotSpam={moveToInbox}
                onRestore={restoreMail}
              />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {accountsOpen ? (
            <motion.div
              key="accounts-scrim"
              className="absolute inset-0 z-40 bg-black/18 dark:bg-black/45 will-change-[opacity]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={SLIDE_TRANSITION}
              onClick={() => setAccountsOpen(false)}
            />
          ) : null}
          {accountsOpen ? (
            <motion.div
              key="accounts-sheet"
              className="absolute inset-x-0 bottom-0 z-40 max-h-[70%] overflow-hidden rounded-t-[32px] border-t border-line bg-canvas shadow-[0_-8px_24px_-8px_rgba(40,20,80,0.24)] will-change-transform"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <AccountSwitchSheet
                active={account}
                onSelect={setAccount}
                onClose={() => setAccountsOpen(false)}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>

        <AnimatePresence>
          {foldersOpen ? (
            <motion.div
              key="folders-scrim"
              className="absolute inset-0 z-40 bg-black/18 dark:bg-black/45 will-change-[opacity]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={SLIDE_TRANSITION}
              onClick={() => setFoldersOpen(false)}
            />
          ) : null}
          {foldersOpen ? (
            <motion.div
              key="folders-sheet"
              className="absolute inset-x-0 bottom-0 z-40 max-h-[70%] overflow-hidden rounded-t-[32px] border-t border-line bg-canvas shadow-[0_-8px_24px_-8px_rgba(40,20,80,0.24)] will-change-transform"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <MailboxSheet
                folder={folder}
                onSelect={setFolder}
                onClose={() => setFoldersOpen(false)}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>

        {contextMail ? (
          <MailContextMenu mail={contextMail} onClose={() => setContextMail(null)} />
        ) : null}

        <AnimatePresence>
          {eventDraftOpen || eventEdit ? (
            <motion.div
              key="newevent-scrim"
              className="absolute inset-0 z-[45] bg-black/18 dark:bg-black/45 will-change-[opacity]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={SLIDE_TRANSITION}
              onClick={closeEventDraft}
            />
          ) : null}
          {eventDraftOpen || eventEdit ? (
            <motion.div
              key="newevent-sheet"
              ref={eventDialog} role="dialog" aria-modal="true"
              aria-label={eventEdit ? "Modifier le rendez-vous" : "Nouveau rendez-vous"}
              className="absolute inset-x-0 bottom-0 top-16 z-[45] overflow-hidden rounded-t-[32px] border-t border-line bg-canvas shadow-[0_-8px_24px_-8px_rgba(40,20,80,0.24)] will-change-transform"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <NewEventSheet
                key={eventEdit?.id ?? `${selectedDate}:${eventDraft?.start ?? ""}`}
                event={eventEdit ?? undefined}
                initialDate={selectedDate}
                events={widgetEvents}
                draft={eventDraft ?? undefined}
                onClose={closeEventDraft}
                onUpdate={updateEvent}
                onCreateWithFollowUp={createWithFollowUp}
                onCreate={(event) => {
                  setEvents((current) => [...current, event]);
                  notify("Rendez-vous créé");
                }}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>

        <AnimatePresence>
          {eventDetail ? (
            <motion.div
              key="eventdetail-scrim"
              className="absolute inset-0 z-[45] bg-black/18 dark:bg-black/45 will-change-[opacity]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={SLIDE_TRANSITION}
              onClick={() => setEventDetail(null)}
            />
          ) : null}
          {eventDetail ? (
            <motion.div
              key="eventdetail-sheet"
              className="absolute inset-x-0 bottom-0 top-16 z-[45] overflow-hidden rounded-t-[32px] border-t border-line bg-canvas shadow-[0_-8px_24px_-8px_rgba(40,20,80,0.24)] will-change-transform"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <EventDetailSheet
                event={eventDetail}
                conflict={detailConflict}
                onClose={() => setEventDetail(null)}
                onEdit={readOnly ? undefined : openEventEdit}
                onDelete={readOnly ? undefined : removeEvent}
                onOpenMail={
                  eventDetail.mailId && availableMailIds.has(eventDetail.mailId) ? openEventMail : undefined
                }
                freeBusyAccount={zimbraAccountOf(accounts)?.id ?? null}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>

        <AnimatePresence>
          {taskDraftOpen ? (
            <motion.div
              key="newtask-scrim"
              className="absolute inset-0 z-[45] bg-black/18 dark:bg-black/45 will-change-[opacity]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={SLIDE_TRANSITION}
              onClick={closeTaskDraft}
            />
          ) : null}
          {taskDraftOpen ? (
            <motion.div
              key="newtask-sheet"
              ref={taskDialog} role="dialog" aria-modal="true" aria-label="Nouvelle tâche"
              className="absolute inset-x-0 bottom-0 top-16 z-[45] overflow-hidden rounded-t-[32px] border-t border-line bg-canvas shadow-[0_-8px_24px_-8px_rgba(40,20,80,0.24)] will-change-transform"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <NewTaskSheet
                draft={taskDraft ?? undefined}
                onClose={closeTaskDraft}
                onCreate={(task) => {
                  setTasks((current) => createTask(current, task));
                  notify("Tâche créée");
                }}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>

        <AnimatePresence>
          {connectOpen && (
            <motion.div
              key="connect"
              className="absolute inset-0 z-[60] bg-topbar-bg will-change-transform"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <DeferredSheet>
                <ConnectScreen onClose={closeConnect} />
              </DeferredSheet>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {composeOpen && composeDraft ? (
            <motion.div
              key="compose-scrim"
              className="absolute inset-0 z-[45] bg-black/18 dark:bg-black/45 will-change-[opacity]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={SLIDE_TRANSITION}
              onClick={minimize}
            />
          ) : null}
          {composeOpen && composeDraft ? (
            <motion.div
              key="compose-sheet"
              className="absolute inset-x-0 bottom-0 top-10 z-[45] overflow-hidden rounded-t-[32px] border-t border-line bg-canvas shadow-[0_-8px_24px_-8px_rgba(40,20,80,0.24)] will-change-transform"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={SLIDE_TRANSITION}
            >
              <ComposeScreen
                title={composeTitle}
                draft={composeDraft}
                onDraftChange={setComposeDraft}
                onSend={sendDraft}
                sending={composeSending}
                sendError={composeSendError}
                onMinimize={minimize}
                onClose={closeCompose}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>

      <Notice notice={notices[0] ?? null} onClose={dismissNotice} />
      <AccountRemoveDialog />
      <McpApprovalHost />
      <Deferred when={helpOpen} onCancel={() => setHelpOpen(false)}>
        <ShortcutsOverlay
          open={helpOpen}
          onClose={() => setHelpOpen(false)}
          shortcuts={helpShortcuts}
          mod={mod}
        />
      </Deferred>
    </div>
  );
}
