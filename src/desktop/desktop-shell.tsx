import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useMailStore } from "@/lib/store";
import { useGoogleCalendarAutoAttach, useZimbraCalendarAutoAttach } from "@/lib/ics";
import { useAiSync } from "@/lib/ai-sync";
import { usePrefs } from "@/lib/prefs";
import { Notice } from "@/components/ui/notice";
import { AccountRemoveDialog, BackendBanner, BackendLoading, ReadOnlyBanner } from "@/components/backend-status";
import { Deferred } from "@/components/ui/deferred";
import { ConnectScreen, ExtensionScreen, PgpScreen, ShortcutsOverlay } from "@/screens/lazy-screens";
import { WelcomeOnboarding, hasCompletedWelcome } from "@/screens/welcome-onboarding";
import { isRemote } from "@/lib/connection";
import { DesktopDock, type DesktopView } from "@/desktop/dock";
import { useExtensionTab } from "@/extensions/main-tab";
import { isTabId } from "@/lib/main-tabs";
import { DesktopInbox } from "@/desktop/inbox";
import { DesktopCompose } from "@/desktop/compose";
import type { NewEventInit } from "@/desktop/calendar";
import type { CalendarEvent } from "@/lib/calendar";
import type { MailSuggestion } from "@/lib/tasks";
import type { NewTaskDraft } from "@/desktop/planning";
import type { PgpPanelOptions } from "@/screens/pgp-screen";
import { McpApprovalHost } from "@/screens/mcp-screen";
import { isComposeWindow } from "@/lib/compose-bus";
import { isMailWindow, openMailWindowBus } from "@/lib/mail-window-bus";
import type { Mail } from "@/lib/mail";
import { isTauriShell } from "@/lib/open-external";
import { useEscapeLayer } from "@/desktop/escape";
import { useShortcuts } from "@/lib/shortcuts";
import { appShortcuts, type MailNavigation } from "@/lib/app-shortcuts";

const DesktopSettings = lazy(() => import("@/desktop/settings").then((m) => ({ default: m.DesktopSettings })));
const DesktopCalendar = lazy(() => import("@/desktop/calendar").then((m) => ({ default: m.DesktopCalendar })));
const NewEventDialog = lazy(() => import("@/desktop/calendar").then((m) => ({ default: m.NewEventDialog })));
const DesktopPlanning = lazy(() => import("@/desktop/planning").then((m) => ({ default: m.DesktopPlanning })));
const NewTaskDialog = lazy(() => import("@/desktop/planning").then((m) => ({ default: m.NewTaskDialog })));
const DesktopSearch = lazy(() => import("@/desktop/search").then((m) => ({ default: m.DesktopSearch })));
const CompactLayout = lazy(() =>
  import("@/mobile/phone-app").then((m) => ({ default: m.PhoneLayout })),
);
const DesktopComposePage = lazy(() =>
  import("@/desktop/compose-page").then((m) => ({ default: m.DesktopComposePage })),
);
const DesktopMailPage = lazy(() =>
  import("@/desktop/mail-reader-page").then((m) => ({ default: m.DesktopMailPage })),
);

export function DesktopApp() {
  if (isComposeWindow()) {
    return (
      <Suspense fallback={null}>
        <DesktopComposePage />
      </Suspense>
    );
  }
  if (isMailWindow()) {
    return (
      <Suspense fallback={null}>
        <DesktopMailPage />
      </Suspense>
    );
  }
  return <DesktopMain />;
}

const COMPACT_WINDOW = "(max-width: 799px)";

// Changer de disposition démonte les formulaires locaux. Attendre leur fermeture.
function useCompactWindow(locked: boolean) {
  const [compact, setCompact] = useState(() => window.matchMedia?.(COMPACT_WINDOW).matches ?? false);
  useEffect(() => {
    if (locked || !window.matchMedia) return;
    const query = window.matchMedia(COMPACT_WINDOW);
    let observer: MutationObserver | undefined;
    const sync = () => {
      if (query.matches !== compact && document.querySelector('[role="dialog"]')) {
        if (!observer) {
          observer = new MutationObserver(sync);
          observer.observe(document.body, { childList: true, subtree: true });
        }
        return;
      }
      observer?.disconnect();
      observer = undefined;
      setCompact(query.matches);
    };
    sync();
    query.addEventListener?.("change", sync);
    return () => {
      observer?.disconnect();
      query.removeEventListener?.("change", sync);
    };
  }, [locked, compact]);
  return compact;
}

function DesktopMain() {
  const {
    notices,
    notify,
    readOnly,
    dismissNotice,
    openComposer,
    openMail,
    openMessage,
    replyTo,
    openReplyWithBody,
    forwardMail,
    messageOpenSeq,
    mode,
    phase,
    connectOpen,
    closeConnect,
    composeOpen,
    composeDetached,
    removeTarget,
    dismissSuggestion,
    setInboxActive,
  } = useMailStore();
  const { calendarEnabled, planningEnabled, environments, cycleEnvironment } = usePrefs();
  const extension = useExtensionTab();
  const [view, setView] = useState<DesktopView>(() => {
    const initial = window.location.hash.slice(1);
    return isTabId(initial) ? initial : "inbox";
  });
  const [searchOpen, setSearchOpen] = useState(false);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [pendingTaskDraft, setPendingTaskDraft] = useState<NewTaskDraft | undefined>(undefined);
  const [newEventOpen, setNewEventOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [pendingInit, setPendingInit] = useState<string | undefined>(undefined);
  const [pendingDraft, setPendingDraft] = useState<NewEventInit | undefined>(undefined);
  const [pendingSuggestion, setPendingSuggestion] = useState<MailSuggestion | null>(null);
  const [pgpPanel, setPgpPanel] = useState<PgpPanelOptions | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const mailNav = useRef<MailNavigation | null>(null);
  const openTabRef = useRef<((mail: Mail) => void) | null>(null);

  useEffect(() => {
    const focusSelf = () => {
      if (isTauriShell()) {
        void import("@tauri-apps/api/window")
          .then(({ getCurrentWindow }) => getCurrentWindow().setFocus())
          .catch(() => {});
      } else {
        window.focus();
      }
    };
    const bus = openMailWindowBus((message) => {
      if (message.kind === "dock") {
        setView("inbox");
        if (openTabRef.current) openTabRef.current(message.mail);
        else openMessage(message.mail);
        focusSelf();
      } else if (message.kind === "reply") {
        if (message.body !== undefined) {
          openReplyWithBody(message.mail, message.body, message.all ?? false);
        } else {
          replyTo(message.mail, message.all ?? false);
        }
        focusSelf();
      } else if (message.kind === "forward") {
        forwardMail(message.mail);
        focusSelf();
      }
    });
    return () => bus?.close();
  }, [forwardMail, openMessage, openReplyWithBody, replyTo]);

  useGoogleCalendarAutoAttach(notify);
  useZimbraCalendarAutoAttach(notify);
  useAiSync();

  const openMailId = openMail?.id ?? null;
  useEffect(() => {
    if (openMailId) setView("inbox");
  }, [openMailId, messageOpenSeq]);

  const changeView = useCallback((next: DesktopView) => {
    setView(next);
    window.history.replaceState(null, "", `?desktop#${next}`);
  }, []);

  useEffect(() => {
    if (view === "calendar" && !calendarEnabled) changeView("inbox");
    if (view === "planning" && !planningEnabled) changeView("inbox");
    if (view === "extension" && extension === null) changeView("inbox");
  }, [view, calendarEnabled, planningEnabled, extension, changeView]);

  useEffect(() => {
    const onHashChange = () => {
      const next = window.location.hash.slice(1);
      if (isTabId(next)) setView(next);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const toggleHelp = useCallback(() => setHelpOpen((current) => !current), []);

  const openNewTask = useCallback(
    (draft?: NewTaskDraft) => {
      if (readOnly) return;
      setPendingTaskDraft(draft);
      setNewTaskOpen(true);
    },
    [readOnly],
  );

  const openNewEvent = useCallback(
    (init?: string | NewEventInit, suggestion?: MailSuggestion) => {
      if (readOnly) return;
      setEditingEvent(null);
      setPendingInit(typeof init === "string" ? init : undefined);
      setPendingDraft(typeof init === "string" ? undefined : init);
      setPendingSuggestion(suggestion ?? null);
      setNewEventOpen(true);
    },
    [readOnly],
  );

  const closeNewTask = () => {
    setNewTaskOpen(false);
    setPendingTaskDraft(undefined);
  };
  const closeNewEvent = () => {
    setNewEventOpen(false);
    setEditingEvent(null);
    setPendingInit(undefined);
    setPendingDraft(undefined);
    setPendingSuggestion(null);
  };

  const overlayOpen =
    searchOpen ||
    newTaskOpen ||
    newEventOpen ||
    pgpPanel !== null ||
    helpOpen ||
    connectOpen ||
    composeOpen ||
    Boolean(removeTarget);

  const [compactDialog, setCompactDialog] = useState(false);
  const compact = useCompactWindow(overlayOpen || compactDialog || composeDetached || phase === "empty");
  useEffect(() => {
    if (!compact) setInboxActive(view === "inbox");
  }, [compact, setInboxActive, view]);

  const shortcutActions = useMemo(
    () => ({
      navigate: changeView,
      calendarEnabled,
      planningEnabled,
      calendarActive: view === "calendar",
      environmentsEnabled: environments.enabled,
      cycleEnvironment,
      compose: openComposer,
      newTask: () => openNewTask(),
      newEvent: () => openNewEvent(),
      search: () => setSearchOpen(true),
      toggleHelp,
      mail: {
        canMove: () => view === "inbox" && !overlayOpen && (mailNav.current?.canMove() ?? false),
        canOpen: () => view === "inbox" && !overlayOpen && (mailNav.current?.canOpen() ?? false),
        canAct: () => view === "inbox" && !overlayOpen && (mailNav.current?.canAct() ?? false),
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
    [changeView, calendarEnabled, planningEnabled, view, overlayOpen, openComposer, toggleHelp, openNewTask, openNewEvent, environments.enabled, cycleEnvironment],
  );
  const shortcuts = useMemo(() => appShortcuts(shortcutActions), [shortcutActions]);
  const helpShortcuts = useMemo(
    () =>
      appShortcuts({
        ...shortcutActions,
        mail: {
          ...shortcutActions.mail,
          canMove: () => true,
          canOpen: () => true,
          canAct: () => true,
        },
      }),
    [shortcutActions],
  );
  const mod = useShortcuts(shortcuts, !compact);

  useEscapeLayer(!compact && connectOpen, closeConnect);
  useEscapeLayer(pgpPanel !== null, () => setPgpPanel(null));
  useEscapeLayer(helpOpen, () => setHelpOpen(false));

  const [welcomeDismissed, setWelcomeDismissed] = useState(() => hasCompletedWelcome());
  const [connectInitialScreen, setConnectInitialScreen] = useState<"account" | "server">("account");

  if (compact) {
    return (
      <div data-desktop data-compact-window className="relative h-full w-full overflow-hidden bg-canvas text-ink">
        <CompactLayout native extension={extension} desktopView={view} onDesktopViewChange={changeView} onDialogChange={setCompactDialog} />
      </div>
    );
  }

  if (mode === "api" && phase === "loading") {
    return (
      <div data-desktop className="grid h-full w-full place-items-center bg-canvas">
        <BackendLoading />
      </div>
    );
  }

  if (mode === "api" && phase === "empty") {
    const showWelcome = !welcomeDismissed && !isRemote();
    return (
      <div data-desktop className="flex h-full w-full items-center justify-center bg-canvas p-3 sm:p-6">
        <div
          className="w-full max-w-[900px] overflow-hidden rounded-[24px] border border-line bg-canvas shadow-[0_12px_48px_-20px_var(--scrim)]"
          style={{ height: showWelcome ? "min(560px, 100%)" : "min(760px, 100%)" }}
        >
          {showWelcome ? (
            <WelcomeOnboarding
              variant="desktop"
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
              <ConnectScreen variant="desktop" initialScreen={connectInitialScreen} />
            </Deferred>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-desktop
      className="group/desktop relative flex h-full w-full flex-col overflow-hidden bg-canvas text-ink"
    >
      <BackendBanner variant="desktop" />
      <ReadOnlyBanner variant="desktop" />
      <DesktopDock
        extension={extension}
        active={view}
        onChange={changeView}
        onCompose={openComposer}
        onNewTask={shortcutActions.newTask}
        onNewEvent={shortcutActions.newEvent}
        onSearch={shortcutActions.search}
      />
      <main className="relative min-h-0 flex-1">
        <div className="h-full min-h-0">
          <div className={view === "inbox" ? "h-full min-h-0" : "hidden"}>
            <DesktopInbox
              active={view === "inbox"}
              onOpenSearch={shortcutActions.search}
              navigationRef={mailNav}
              openTabRef={openTabRef}
              onOpenPgp={() => changeView("settings")}
              onOpenNewTask={openNewTask}
              onOpenNewEvent={openNewEvent}
            />
          </div>
          {extension && view !== "settings" && (
            <div className="h-full" hidden={view !== "extension"}>
              <Deferred key={extension.sha256} when={view === "extension"}>
                <ExtensionScreen item={extension} />
              </Deferred>
            </div>
          )}
          <Deferred>
            {view === "calendar" && (
              <DesktopCalendar
                onNewEvent={openNewEvent}
                onEditEvent={(event) => {
                  setEditingEvent(event);
                  setNewEventOpen(true);
                }}
              />
            )}
            {view === "planning" && <DesktopPlanning onOpenSync={() => changeView("settings")} />}
            {view === "extension" && !extension && <BackendLoading />}
            {view === "settings" && <DesktopSettings onOpenPgp={setPgpPanel} />}
          </Deferred>
        </div>
      </main>

      <DesktopCompose />
      <Deferred when={searchOpen} onCancel={() => setSearchOpen(false)}>
        <DesktopSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
      </Deferred>
      <Deferred when={newTaskOpen} onCancel={closeNewTask}>
        <NewTaskDialog open={newTaskOpen} draft={pendingTaskDraft} onClose={closeNewTask} />
      </Deferred>
      <Deferred when={newEventOpen} onCancel={closeNewEvent}>
        <NewEventDialog
          open={newEventOpen}
          event={editingEvent}
          initialDate={pendingInit}
          draft={pendingDraft}
          onCreated={() => {
            if (pendingSuggestion) dismissSuggestion(pendingSuggestion);
          }}
          onClose={closeNewEvent}
        />
      </Deferred>
      <Notice notice={notices[0] ?? null} onClose={dismissNotice} />
      <AccountRemoveDialog variant="dialog" />
      <McpApprovalHost />

      <AnimatePresence>
        {pgpPanel && (
          <motion.div
            key="pgp"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="absolute inset-0 z-[60] grid place-items-center bg-scrim p-6 backdrop-blur-[2px]"
          >
            <motion.div
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.98 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="h-[min(760px,100%)] w-[min(900px,100%)] overflow-hidden rounded-[28px] border border-line bg-canvas shadow-xl shadow-black/10 dark:shadow-black/40"
            >
              <Deferred>
                <PgpScreen {...pgpPanel} onClose={() => setPgpPanel(null)} />
              </Deferred>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {connectOpen && (
          <motion.div
            key="connect"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="absolute inset-0 z-[60] grid place-items-center bg-scrim p-6 backdrop-blur-[2px]"
          >
            <motion.div
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.98 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="h-[min(760px,100%)] w-[min(900px,100%)] overflow-hidden rounded-[28px] border border-line bg-canvas shadow-xl shadow-black/10 dark:shadow-black/40"
            >
              <Deferred>
                <ConnectScreen variant="desktop" onClose={closeConnect} />
              </Deferred>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {helpOpen && (
        <Suspense fallback={null}>
          <ShortcutsOverlay
            open={helpOpen}
            onClose={() => setHelpOpen(false)}
            shortcuts={helpShortcuts}
            mod={mod}
          />
        </Suspense>
      )}
    </div>
  );
}
