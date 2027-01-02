import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { insertAt, type ComposeDraft } from "@/lib/draft";
import { notifyNewMail, notifyTotpCode, setUnreadBadge } from "@/lib/notify";
import { isTauriShell, openExternal } from "@/lib/open-external";
import type { NoticeData } from "@/components/ui/notice";
import { ACCOUNTS, ALL_ACCOUNTS } from "@/lib/accounts";
import type { Account } from "@/lib/accounts";
import { MAILS, UNIFIED_FOLDERS, folderLabel } from "@/lib/mail";
import type { FolderId, Mail, MailSource } from "@/lib/mail";
import type { SearchCriteria, SearchFilter } from "@/lib/search-query";
import { threadOf, threadsInFolder } from "@/lib/threads";
import type { Thread } from "@/lib/threads";
import type { MailSuggestion, Task, TaskState } from "@/lib/tasks";
import type { SummaryEvent, SummaryRef, SummaryResult } from "@/lib/summary";
import type { AnalyseResult, AnalyseTask } from "@/lib/analyse";
import { TODAY_ISO } from "@/lib/calendar";
import type { CalendarEvent } from "@/lib/calendar";
import { calendarAccountId, useCalendarDefinitions } from "@/lib/calendars";
import {
  ALL_ENVIRONMENTS,
  accountInEnvironment,
  calendarInEnvironment,
  shouldNotifyAccountInEnvironment,
  taskInEnvironment,
} from "@/lib/environments";
import {
  activeMergedFolder,
  isFolderHidden,
  notificationsForAccount,
  perimeterOf,
  resolvePgp,
  usePrefs,
} from "@/lib/prefs";
import { usePlanning } from "@/lib/planning-store";
import type { MailDecision } from "@/lib/decision";
import { aliasAdvice, AliasDecisionContext } from "@/lib/alias-decisions";
import { decisionDb } from "@/lib/decision-db";
import { DEMO_DECISIONS_ON, DEMO_EXTRA_MAILS, DEMO_TOTP_ALERT } from "@/lib/demo-decisions";
import { fromApiDecision } from "@/lib/triage";
import { mailApi, errorText, waitForOAuthSession } from "@/lib/api";
import type { ApiAccount, ApiMessage, LiveEvent, NewAccount } from "@/lib/api";
import { outboxGeneration, type OutboxJob } from "@/lib/outbox";
import { createRefreshGate } from "@/lib/mailbox-refresh";
import { isTransientBackendFailure, useMailboxRecovery } from "@/lib/use-mailbox-recovery";
import { clearListCache, hydrateBodies, mailboxOwnersMatch, readMailboxCache, rememberBodies, writeMailboxCache } from "@/lib/offline-cache";
import {
  findNotificationMail,
  notificationLocator,
  notificationTargetFromLiveMail,
  pickNotificationMessage,
  pickThreadMessage,
  type NotificationOpenTarget,
} from "@/lib/notification-open";
import { subscribeEvents } from "@/lib/sse";
import { haptic } from "@/lib/haptics";
import { shellLayout } from "@/lib/native";
import {
  buildFolderRecordIndex,
  demoReadOnly,
  folderOptions as optionsOf,
  folderOptionsForAll,
  folderPathOf,
  folderTargets,
  loadMailbox,
  mailMode,
  messageToMail,
  setAccountDecryptPolicy,
  threadMails,
  toAccount,
} from "@/lib/mail-backend";
import type { FolderOption, FolderRecord, MailMode } from "@/lib/mail-backend";
import { isComposeWindow } from "@/lib/compose-bus";
import { useMailNotices } from "@/lib/mail/use-mail-notices";
import { useMailDecisions } from "@/lib/mail/use-mail-decisions";
import { mutationKey } from "@/lib/mail/use-pending-mutations";
import { useMailWrites } from "@/lib/mail/use-mail-writes";
import { useMailList } from "@/lib/mail/use-mail-list";
import { useMailSync } from "@/lib/mail/use-mail-sync";
import { useMailSearch } from "@/lib/mail/use-mail-search";
import { useMailCompose } from "@/lib/mail/use-mail-compose";
import { useMailIntelligence } from "@/lib/mail/use-mail-intelligence";

export type BackendPhase = "loading" | "ready" | "offline" | "empty";

export type TotpAlert = {
  code: string;
  service: string;
  mailId: string;
  receivedAt: number;
};

/** Compte dont le refresh token a été refusé, à reconnecter par consentement. */
export type ReauthAlert = {
  accountId: string;
  label: string;
  email: string;
  deviceCode?: {
    userCode: string;
    verificationUri: string;
    expiresAt: number;
  };
};

/** Reconnaît un compte Microsoft (flux appareil sans redirect URI). */
function isMicrosoftAccount(account: Account | undefined): boolean {
  if (!account) return false;
  const provider = account.provider.toLowerCase();
  return (
    provider.includes("office365.com") ||
    provider.includes("outlook.com") ||
    provider.includes("live.com") ||
    provider.includes("hotmail.com")
  );
}

/** Analyse à la demande du mail ouvert : un seul mail à la fois, cache par mail. */
export type MailAnalyse = {
  mailId: string;
  status: "loading" | "ready" | "error";
  result: AnalyseResult | null;
  error: string | null;
};

export type BulkKind =
  | "read"
  | "unread"
  | "star"
  | "unstar"
  | "archive"
  | "delete"
  | "restore"
  | "inbox";

/** La borne du contrat bulk : au-delà, le démon refuse le lot. */
const BULK_LIMIT = 500;

function foldChunks<T>(list: T[]): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < list.length; index += BULK_LIMIT) {
    chunks.push(list.slice(index, index + BULK_LIMIT));
  }
  return chunks;
}

/** Le rôle visé par un déplacement groupé ; `undefined` = suppression définitive. */
function bulkTargetRole(kind: BulkKind, mail: Mail): FolderId | undefined {
  if (kind === "archive") return "archive";
  if (kind === "inbox") return "inbox";
  if (kind === "restore") return mail.previousFolder ?? "inbox";
  if (kind === "delete") return mail.folder === "trash" ? undefined : "trash";
  return undefined;
}

function bulkSummary(kind: BulkKind, count: number, definitive: number): string {
  const plural = count > 1 ? "s" : "";
  const messages = `${count} message${plural}`;
  if (kind === "archive") return `${messages} archivé${plural}`;
  if (kind === "inbox") return `${messages} déplacé${plural} vers la boîte de réception`;
  if (kind === "restore") return `${messages} restauré${plural}`;
  if (definitive === count) return `${messages} supprimé${plural} définitivement`;
  return `${messages} déplacé${plural} vers la corbeille`;
}

function accessDenied(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { status, kind } = error as { status?: unknown; kind?: unknown };
  return status === 401 || status === 403 || kind === "auth" || kind === "oauth" || kind === "oauth_revoked";
}

function sameMessage(a: Mail, b: Mail): boolean {
  return a.id === b.id && a.account === b.account && a.source?.accountId === b.source?.accountId &&
    a.source?.folderPath === b.source?.folderPath && a.source?.uid === b.source?.uid &&
    a.source?.uidValidity === b.source?.uidValidity;
}

function withBody(entry: Mail, fetched: Mail): Mail {
  if (!sameMessage(entry, fetched)) return entry;
  const { folder, unread, starred, answered } = entry;
  return { ...fetched, folder, unread, starred, answered };
}

const NO_FOLDER_ORDER: string[] = [];

export type MailStoreValue = {
  mails: Mail[];
  account: string;
  accountById: (id: string) => Account | undefined;
  accounts: Account[];
  /** Comptes dont le périmètre mails est ouvert : seuls eux paraissent dans la boîte. */
  mailAccounts: Account[];
  folder: FolderId;
  folderPath: string | null;
  folderOptions: FolderOption[];
  /** Dossiers et couleurs à afficher. */
  folderRecords: FolderRecord[];
  /** Référence stable lors d’un simple changement de couleur, pour classer les messages. */
  folderStructure: FolderRecord[];
  mode: MailMode;
  /** Démo vitrine : lecture seule, aucune mutation ni appel réseau. */
  readOnly: boolean;
  phase: BackendPhase;
  backendError: string | null;
  threadsLoading: boolean;
  /** Horodatage de la liste servie depuis le cache de lecture, `null` en ligne. */
  offlineAt: number | null;
  pages: number;
  hasMore: boolean;
  syncing: boolean;
  folderStats: (id: FolderId, path?: string) => { total: number; unread: number };
  accountUnread: (accountId: string) => number;
  connectOpen: boolean;
  removeTarget: Account | null;
  tasks: Task[];
  suggestions: MailSuggestion[];
  summary: SummaryResult | null;
  summaryLoading: boolean;
  /** Mails analysés par le résumé en cours, retrouvés dans la liste vivante. */
  summaryMails: Mail[];
  receptionMails: Mail[];
  refreshSummary: (force?: boolean) => Promise<void>;
  /**
   * Transforme une action du résumé en suggestion en attente (jamais une tâche).
   * « added » quand une suggestion est née, « existing » quand la dédup l'a déjà.
   */
  proposeSummaryAction: (ref: SummaryRef) => "added" | "existing";
  /** Transforme une action du résumé en suggestion d'agenda en attente (jamais un événement). */
  proposeSummaryEvent: (ref: SummaryRef) => "added" | "existing";
  /** Analyse à la demande du mail ouvert, avec son cache par mail. */
  analyse: MailAnalyse | null;
  runAnalyse: (mail: Mail, force?: boolean) => Promise<void>;
  closeAnalyse: () => void;
  /** Une tâche analysée devient une suggestion en attente, jamais une tâche. */
  acceptAnalyseTask: (task: AnalyseTask, state: TaskState) => boolean;
  /** Un rendez-vous analysé devient une suggestion en attente, jamais un événement. */
  acceptAnalyseEvent: (event: SummaryEvent) => void;
  /** Réponse pré-remplie : ouvre la réponse au mail avec ce corps. */
  openReplyWithBody: (mail: Mail, body: string, all?: boolean) => void;
  events: CalendarEvent[];
  selectedDate: string;
  openMail: Mail | null;
  /** Incrémenté à chaque demande d'ouverture, même pour un mail déjà ouvert. */
  messageOpenSeq: number;
  openThread: Thread | undefined;
  /** Message dont le corps est en cours de lecture sur le serveur. */
  bodyFetching: string | null;
  /** Lit le corps d'un message du fil resté en-têtes seuls (messages antérieurs). */
  fetchBody: (mail: Mail) => void;
  notices: NoticeData[];
  composeOpen: boolean;
  composeDraft: ComposeDraft | null;
  composeTitle: string;
  composeDetached: boolean;
  /** Envoi en cours : le bouton d'envoi reste verrouillé jusqu'à la réponse du serveur. */
  composeSending: boolean;
  composeSendError: string | null;
  /** Identifiants de pièces jointes d'origine en cours de téléchargement automatique au transfert. */
  composeForwardLoadingIds: string[];
  /** Recherche en cours des pièces jointes dans les messages précédents du fil. */
  composeForwardScanning: boolean;
  /** Annule le chargement automatique d'une pièce jointe d'origine. */
  cancelForwardAttachment: (sourceId: string) => void;
  /** Brouillon serveur repris, tant qu'il n'a pas été réenregistré ou envoyé. */
  draftSource: MailSource | null;
  setAccount: (value: string) => void;
  setFolder: (value: FolderId, path?: string | null) => void;
  loadMore: () => void;
  setTasks: React.Dispatch<React.SetStateAction<Task[]>>;
  setEvents: React.Dispatch<React.SetStateAction<CalendarEvent[]>>;
  setSelectedDate: (value: string) => void;
  setComposeDraft: (value: ComposeDraft | null) => void;
  setComposeTitle: (value: string) => void;
  notify: (message: string, action?: { label: string; run: () => void }) => void;
  dismissNotice: () => void;
  toggleStar: (target: Mail | string) => void;
  mailAction: (kind: "delete" | "archive" | "read", mail: Mail) => void;
  bulkMailAction: (kind: BulkKind, mails: Mail[], context?: "cleanup") => void | Promise<void>;
  moveToInbox: (mail: Mail) => void;
  moveToFolder: (mail: Mail, folderPath: string) => void;
  restoreMail: (mail: Mail) => void;
  emptyTrash: () => void;
  addSuggestion: (suggestion: MailSuggestion) => void;
  dismissSuggestion: (suggestion: MailSuggestion) => void;
  openMessage: (mail: Mail | string) => void;
  closeMessage: () => void;
  startBlankDraft: () => void;
  resumeDraft: (mail: Mail) => void;
  openComposer: () => void;
  resumeCompose: () => void;
  minimizeCompose: () => void;
  closeCompose: () => void;
  saveToDrafts: (draft: ComposeDraft) => Promise<boolean>;
  detachCompose: () => void;
  dockCompose: () => void;
  detachClosed: () => void;
  replyTo: (mail: Mail, all?: boolean, body?: string) => void;
  /** Réoriente le brouillon courant vers un autre message du fil, corps conservé. */
  setReplyTarget: (mail: Mail, all?: boolean) => void;
  forwardMail: (mail: Mail) => void;
  sendDraft: (draft: ComposeDraft) => void;
  retryBackend: () => void;
  refreshMailbox: () => Promise<void>;
  /** Recharge la liste affichée et les comptes (ouverture depuis une notification de groupe). */
  refreshInbox: () => void;
  /** Ouvre le mail visé par une notification Android, même absent de la liste chargée. */
  openNotificationTarget: (target: NotificationOpenTarget, signal?: AbortSignal) => Promise<boolean>;
  useDemo: () => void;
  syncFolder: () => void;
  /** Relève un dossier du rail, quel que soit le dossier consulté. */
  syncFolderAt: (role: FolderId, path: string | null) => void;
  /** `input` : la requête tapée (grammaire `search-query`) ou des critères déjà lus.
   * `filters` s'ajoute aux critères (scopes « Non lus », « Fichiers »). */
  searchMails: (input: string | SearchCriteria, filters?: SearchFilter) => Promise<Mail[]>;
  /** La page suivante, mêmes critères ; rend la liste complète à jour. */
  loadMoreSearch: () => Promise<Mail[]>;
  /** La dernière page reçue était pleine : il y a peut-être une suite. */
  searchHasMore: boolean;
  openConnect: () => void;
  closeConnect: () => void;
  createAccount: (input: NewAccount) => Promise<string>;
  renameAccount: (id: string, label: string) => Promise<void>;
  updateAccountPassword: (id: string, password: string) => Promise<void>;
  /** Applique la sélection IA renvoyée par le service : la portée du résumé suit. */
  applyAiFolders: (accountId: string, folders: string[] | null) => void;
  askRemoveAccount: (account: Account) => void;
  cancelRemoveAccount: () => void;
  confirmRemoveAccount: () => void;
  deleteFolder: (path: string, label: string, accountId?: string) => Promise<boolean>;
  /** Dossiers masqués du compte courant, avec leur libellé pour les réafficher. */
  hiddenFolderOptions: FolderOption[];
  hideFolder: (path: string) => void;
  unhideFolder: (path: string) => void;
  /** Ordre d'affichage local des dossiers du compte courant (chemins IMAP). */
  folderOrder: string[];
  setFolderOrder: (paths: string[]) => void;
  /** Décisions Système 1 indexées par clé mail (`accountId:folderPath:uid`). */
  decisions: Record<string, MailDecision>;
  /** Indique si le modèle de décision est prêt (config locale ou trousseau démon). */
  isDecisionReady: boolean;
  /** Clés des mails envoyés au modèle et pas encore revenus. */
  triagePendingKeys: ReadonlySet<string>;
  /** Indique si la vue Mails est actuellement au premier plan (pour ne pas superposer le popup TOTP). */
  inboxActive: boolean;
  setInboxActive: (active: boolean) => void;
  /** Ajoute un expéditeur à la liste blanche de confiance (anti-faux-positif). */
  trustSender: (email: string) => void;
  /** Ajoute un domaine à la liste blanche de confiance (anti-faux-positif). */
  trustDomain: (emailOrDomain: string) => void;
  /** Alerte TOTP instantanée émise à la réception SSE. */
  totpAlert: TotpAlert | null;
  dismissTotpAlert: () => void;
  /** Compte à reconnecter : émis par le SSE, ou relevé au chargement des comptes. */
  reauthAlert: ReauthAlert | null;
  dismissReauthAlert: () => void;
  /** Rejoue le consentement OAuth2 du compte, sans le retirer. */
  reconnectAccount: (account: Pick<Account, "id" | "label">) => Promise<void>;
  /** File de triage bornée (au plus 40 mails récents non en cache, ou `limit` jusqu'à 50). */
  triageMails: (mails: Mail[], force?: boolean, limit?: number) => Promise<void>;
};

export const MailStoreContext = createContext<MailStoreValue | null>(null);

export function MailStoreProvider({ children }: { children: React.ReactNode }) {
  const prefs = usePrefs();
  const pgpPrefs = useMemo(
    () => ({ pgpEncrypt: prefs.pgpEncrypt, pgpSign: prefs.pgpSign, pgpAccounts: prefs.pgpAccounts }),
    [prefs.pgpEncrypt, prefs.pgpSign, prefs.pgpAccounts],
  );
  // Interrupteurs de synchronisation : le maître coupe tous les domaines.
  const mailSyncOn = prefs.sync.enabled && prefs.sync.mails;
  /** Périmètre du compte : hors mails, sa boîte n'est plus relevée du tout. */
  const mailsInPerimeter = useCallback(
    (accountId: string | undefined) =>
      !accountId || perimeterOf(prefs.perimeters, accountId).mails,
    [prefs.perimeters],
  );
  const planning = usePlanning();
  const { tasks: allTasks, setTasks, events: allEvents, setEvents } = planning;
  const [allCalendarDefs] = useCalendarDefinitions();
  const activeEnvId = prefs.resolvedEnvironment.id;
  const tasks = useMemo(
    () => allTasks.filter((task) => taskInEnvironment(prefs.environments, activeEnvId, task)),
    [allTasks, prefs.environments, activeEnvId],
  );
  const events = useMemo(
    () =>
      allEvents.filter((event) => {
        if (!prefs.environments.enabled || activeEnvId === ALL_ENVIRONMENTS) return true;
        if (!event.calendar) return true;
        const def = allCalendarDefs.find(
          (entry) => entry.id === event.calendar || entry.name === event.calendar,
        );
        return calendarInEnvironment(
          prefs.environments,
          activeEnvId,
          def?.id ?? event.calendar,
          def ? calendarAccountId(def) : undefined,
        );
      }),
    [allEvents, allCalendarDefs, prefs.environments, activeEnvId],
  );
  const [mode, setMode] = useState<MailMode>(mailMode);
  const [phase, setPhase] = useState<BackendPhase>(() => (mode === "demo" ? "ready" : "loading"));
  const [backendFailure, setBackendError] = useState<unknown>(null);
  const backendError = backendFailure == null ? null : errorText(backendFailure);
  const [accounts, setAccounts] = useState<Account[]>(() => (mode === "demo" ? ACCOUNTS : []));
  const [folderStructure, setFolderStructure] = useState<FolderRecord[]>([]);
  const [folderRecords, setColoredFolders] = useState<FolderRecord[]>([]);
  const setFolderRecords = useCallback((records: FolderRecord[]) => {
    setFolderStructure(records);
    setColoredFolders(records);
  }, []);
  const [mails, setMails] = useState<Mail[]>(() =>
    mode === "demo" ? (DEMO_DECISIONS_ON ? [...DEMO_EXTRA_MAILS, ...MAILS] : MAILS) : [],
  );
  const [account, setAccountState] = useState<string>(() => (mode === "demo" ? ALL_ACCOUNTS : ""));
  const [folder, setFolderState] = useState<FolderId>(() => (mode === "demo" ? "unified" : "inbox"));
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const bodyCacheRef = useRef<Map<string, Mail>>(new Map());
  const [folderCounts, setFolderCounts] = useState<Record<string, { total: number; unread: number }>>({});
  const [revision, setRevision] = useState(0);
  const listRefreshGate = useRef(createRefreshGate());
  const finishListRefresh = useCallback((success: boolean) => {
    listRefreshGate.current.settle(Date.now(), success);
  }, []);
  const [connectOpen, setConnectOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<Account | null>(null);
  const [selectedDate, setSelectedDate] = useState(TODAY_ISO);
  const [openMail, setOpenMail] = useState<Mail | null>(null);
  const [messageOpenSeq, setMessageOpenSeq] = useState(0);
  /** Fil complet du message ouvert, tous dossiers du compte : `null` tant que
   * le démon n'a pas répondu, le fil local fait alors foi. */
  const [fullThread, setFullThread] = useState<Mail[] | null>(null);
  const [bodyFetching, setBodyFetching] = useState<string | null>(null);
  const [inboxActive, setInboxActive] = useState(true);
  const [totpAlert, setTotpAlert] = useState<TotpAlert | null>(() =>
    mode === "demo" && DEMO_DECISIONS_ON ? DEMO_TOTP_ALERT : null,
  );
  const dismissTotpAlert = useCallback(() => setTotpAlert(null), []);
  const [reauthAlert, setReauthAlert] = useState<ReauthAlert | null>(null);
  const reauthRunRef = useRef(0);
  const dismissReauthAlert = useCallback(() => {
    reauthRunRef.current += 1;
    setReauthAlert(null);
  }, []);
  const resumeDraftRef = useRef<(mail: Mail) => void>(() => {});
  const advanceOpenMailRef = useRef<(removed: Mail) => void>(() => {});
  const advanceOpenMail = useCallback((removed: Mail) => advanceOpenMailRef.current(removed), []);
  const { notify, readOnlyBlocked, notices, dismissNotice } = useMailNotices();

  const accountMap = useMemo(
    () => new Map(accounts.map((entry) => [entry.id, entry])),
    [accounts],
  );
  const accountById = useCallback(
    (id: string) => accountMap.get(id),
    [accountMap],
  );
  const folderRecordIndex = useMemo(
    () => buildFolderRecordIndex(folderStructure),
    [folderStructure],
  );

  const mailAccounts = useMemo(
    () =>
      accounts.filter(
        (entry) =>
          perimeterOf(prefs.perimeters, entry.id).mails &&
          accountInEnvironment(prefs.environments, activeEnvId, entry.id),
      ),
    [accounts, prefs.perimeters, prefs.environments, activeEnvId],
  );

  const accountRef = useRef(account);
  accountRef.current = account;

  const bootstrapRun = useRef(0);
  const bootstrap = useCallback(async () => {
    const run = ++bootstrapRun.current;
    const generation = outboxGeneration();
    if (!accountRef.current) setPhase("loading");
    let summaries: ApiAccount[] | undefined;
    try {
      summaries = await mailApi.accounts();
      const mailbox = await loadMailbox(summaries);
      if (run !== bootstrapRun.current || generation !== outboxGeneration()) return;
      const { accounts: loaded, folders: records } = mailbox;
      setBackendError(null);
      setAccounts(loaded);
      setFolderRecords(records);
      const expiring = loaded.find((entry) => entry.needsReauth);
      if (expiring) {
        setReauthAlert(
          (current) =>
            current ?? { accountId: expiring.id, label: expiring.label, email: expiring.email },
        );
      }
      if (loaded.length === 0) {
        setMails([]);
        setAccountState("");
        setPhase("empty");
        return;
      }
      const current = accountRef.current;
      const nextAccount =
        current !== ALL_ACCOUNTS && loaded.some((entry) => entry.id === current)
          ? current
          : loaded.length > 1
            ? ALL_ACCOUNTS
            : loaded[0].id;
      setAccountState(nextAccount);
      if (nextAccount === ALL_ACCOUNTS && current !== ALL_ACCOUNTS) setFolderState("unified");
      setPhase("ready");
    } catch (error) {
      if (run !== bootstrapRun.current || generation !== outboxGeneration()) return;
      if (accessDenied(error)) clearListCache();
      let cached = isTransientBackendFailure(error) ? readMailboxCache() : null;
      if (cached && summaries && !mailboxOwnersMatch(cached, summaries.map(toAccount))) {
        clearListCache();
        cached = null;
      }
      if (cached && !accountRef.current) {
        setAccounts(cached.accounts);
        setFolderRecords(cached.folders);
        const unified = cached.accounts.length > 1;
        setAccountState(unified ? ALL_ACCOUNTS : cached.accounts[0].id);
        setFolderState(unified ? "unified" : "inbox");
      } else if (!cached) {
        setAccounts([]);
        setFolderRecords([]);
        setAccountState("");
        setMails([]);
        setOpenMail(null);
        bodyCacheRef.current.clear();
      }
      setBackendError(error);
      setPhase("offline");
    }
  }, [setFolderRecords]);

  useEffect(() => {
    if (mode !== "api" || (phase !== "ready" && phase !== "empty")) return;
    const folders = folderStructure.filter((f) => accountMap.has(f.accountId));
    if (writeMailboxCache(accounts, folders)) {
      bodyCacheRef.current.clear();
      setOpenMail(null);
      setMails([]);
    }
  }, [accountMap, accounts, folderStructure, mode, phase]);

  useMailboxRecovery(mode === "api" ? phase : null, backendFailure, bootstrap);

  useEffect(() => {
    if (mode === "api") void bootstrap();
  }, [bootstrap, mode]);

  /** Relit les drapeaux des comptes en conservant l'identité du tableau si rien n'a changé. */
  const refreshAccounts = useCallback(async () => {
    try {
      const summaries = await mailApi.accounts();
      setAccounts((current) => {
        const next = summaries.map((summary, index) => {
          const entry = toAccount(summary, index);
          const known = current[index];
          return known && known.id === entry.id && known.zimbra !== undefined
            ? { ...entry, zimbra: known.zimbra }
            : entry;
        });
        const unchanged =
          next.length === current.length &&
          next.every((entry, index) => {
            const known = current[index];
            return (
              known.id === entry.id &&
              known.label === entry.label &&
              known.email === entry.email &&
              known.synced === entry.synced &&
              known.needsReauth === entry.needsReauth &&
              known.oauth === entry.oauth
            );
          });
        return unchanged ? current : next;
      });
    } catch {
      // Un drapeau non relu ne casse rien : la prochaine liste le corrige.
    }
  }, []);

  const requestListRefresh = useCallback(
    (force = false): boolean => {
      if (mode !== "api" || phase !== "ready" || isComposeWindow()) return false;
      if (!listRefreshGate.current.request(Date.now(), { force })) return false;
      setRevision((value) => value + 1);
      return true;
    },
    [mode, phase],
  );

  const refreshInbox = useCallback(() => {
    if (mode !== "api" || phase !== "ready" || isComposeWindow()) return;
    requestListRefresh(true);
    void refreshAccounts();
  }, [mode, phase, refreshAccounts, requestListRefresh]);

  // Retour au premier plan ou réseau retrouvé : la liste n'est rechargée que
  // si elle est assez ancienne, et jamais deux fois à la fois.
  useEffect(() => {
    if (mode !== "api" || phase !== "ready" || isComposeWindow()) return;
    const onReturn = () => {
      if (document.visibilityState === "hidden") return;
      if (requestListRefresh()) void refreshAccounts();
    };
    const onOnline = () => {
      if (requestListRefresh(true)) void refreshAccounts();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    window.addEventListener("lavande:app-resume", onReturn);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("lavande:app-resume", onReturn);
      window.removeEventListener("online", onOnline);
    };
  }, [mode, phase, requestListRefresh, refreshAccounts]);

  // Détection Zimbra réelle : un compte à mot de passe n'est pas forcément Zimbra
  // (imap.lanro.eu ne l'est pas). On sonde GetInfo une fois ; le résultat gate l'UI.
  useEffect(() => {
    if (mode !== "api") return;
    const toProbe = accounts.filter((entry) => !entry.oauth && entry.zimbra === undefined);
    if (toProbe.length === 0) return;
    let cancelled = false;
    void Promise.all(
      toProbe.map(async (entry) => {
        let zimbra = false;
        try {
          await mailApi.zimbraInfo(entry.id);
          zimbra = true;
        } catch {
          // Serveur muet ou non Zimbra : le compte n'expose pas l'UI Zimbra.
        }
        return { id: entry.id, zimbra };
      }),
    ).then((results) => {
      if (cancelled) return;
      setAccounts((current) =>
        current.map((entry) => {
          const found = results.find((result) => result.id === entry.id);
          return found && entry.zimbra === undefined ? { ...entry, zimbra: found.zimbra } : entry;
        }),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [accounts, mode]);

  // Interrupteur PGP effectif de chaque compte : poussé au démon (les corps
  // chiffrés restent fermés en base) et au lecteur (défense en profondeur).
  // Une valeur déjà transmise n'est pas renvoyée.
  const pgpPolicy = useMemo(() => {
    const next: Record<string, boolean> = {};
    for (const entry of accounts) next[entry.id] = resolvePgp(pgpPrefs, entry.id).enabled;
    return next;
  }, [accounts, pgpPrefs]);
  const pushedPgp = useRef<Record<string, boolean>>({});

  useEffect(() => {
    setAccountDecryptPolicy(pgpPolicy);
    if (mode !== "api") return;
    for (const [id, enabled] of Object.entries(pgpPolicy)) {
      if (pushedPgp.current[id] === enabled) continue;
      pushedPgp.current[id] = enabled;
      mailApi.setAccountPgp(id, enabled).catch((error: unknown) => {
        delete pushedPgp.current[id];
        notify(`Interrupteur PGP non transmis · ${errorText(error)}`);
      });
    }
  }, [mode, notify, pgpPolicy]);

  // Le service pousse un événement après chaque détection IDLE : la liste se
  // rafraîchit sans clic, et sans bloquer l'interface.
  const notifyPrefs = useRef(prefs.notifications);
  notifyPrefs.current = prefs.notifications;
  const notifyAccounts = useRef(accounts);
  notifyAccounts.current = accounts;
  const notifyEnvs = useRef({
    config: prefs.environments,
    activeId: activeEnvId,
    perimeters: prefs.perimeters,
  });
  notifyEnvs.current = {
    config: prefs.environments,
    activeId: activeEnvId,
    perimeters: prefs.perimeters,
  };
  const liveMails = useRef(mails);
  liveMails.current = mails;
  const mailAccountsLive = useRef(mailAccounts);
  mailAccountsLive.current = mailAccounts;
  const folderRecordsLive = useRef(folderRecords);
  folderRecordsLive.current = folderRecords;
  const modeLive = useRef(mode);
  modeLive.current = mode;

  const decisionState = useMailDecisions({ mode, phase, notify, readOnlyBlocked });
  const {
    decisionPrefsRef, mergeDecisions, decisions, isDecisionReady, triagePendingKeys, trustSender,
    trustDomain, triageMails,
  } = decisionState;

  useEffect(() => {
    if (mode !== "api" || !mailSyncOn || isComposeWindow()) return;
    let disconnected = false;
    let lastRevisionAt = 0;
    let pendingRevisionTimer: ReturnType<typeof setTimeout> | null = null;
    const bumpRevision = () => {
      const now = Date.now();
      const elapsed = now - lastRevisionAt;
      if (elapsed >= 350) {
        if (pendingRevisionTimer !== null) {
          clearTimeout(pendingRevisionTimer);
          pendingRevisionTimer = null;
        }
        lastRevisionAt = now;
        setRevision((value) => value + 1);
      } else if (pendingRevisionTimer === null) {
        pendingRevisionTimer = setTimeout(() => {
          pendingRevisionTimer = null;
          lastRevisionAt = Date.now();
          setRevision((value) => value + 1);
        }, 350 - elapsed);
      }
    };
    const stream = subscribeEvents({
      handlers: {
        open: () => {
          if (!disconnected) return;
          disconnected = false;
          void refreshAccounts();
          requestListRefresh();
        },
        error: () => {
          disconnected = true;
        },
        "folder-colors-updated": async (data) => {
          try {
            const { account_id: id } = JSON.parse(data) as LiveEvent;
            if (!mailAccountsLive.current.some((entry) => entry.id === id)) return;
            const folders = await mailApi.folders(id);
            const colors = new Map(folders.filter((folder) => folder.account_id === id).map((folder) => [folder.path, folder]));
            // La liste et le fil doivent relire les libellés nouvellement colorés,
            // absents des anciennes réponses. L’IA et la planification n’en ont pas besoin.
            setColoredFolders((current) => {
              let changed = false;
              const next = current.map((record) => {
                const fresh = record.accountId === id && colors.get(record.path);
                if (!fresh) return record;
                const color = fresh.color ?? null;
                const textColor = fresh.text_color ?? null;
                if (record.color === color && record.textColor === textColor) return record;
                changed = true;
                return { ...record, color, textColor };
              });
              return changed ? next : current;
            });
          } catch {
            // Les couleurs en cache restent disponibles si le réseau coupe.
          }
        },
        mail: (data) => {
          try {
            const payload = JSON.parse(data) as LiveEvent;
            if (payload.type === "account-reauth") {
              const expiring = notifyAccounts.current.find(
                (entry) => entry.id === payload.account_id,
              );
              setReauthAlert({
                accountId: payload.account_id,
                label: expiring?.label ?? payload.account_id,
                email: expiring?.email ?? "",
              });
              void refreshAccounts();
              return;
            }
            const inserted = payload.report?.inserted ?? 0;
            const notices = payload.new_mails ?? [];
            if (
              notices.length > 0 &&
              decisionPrefsRef.current.totpPopup &&
              perimeterOf(notifyEnvs.current.perimeters, payload.account_id).mails
            ) {
              const totpNotice = notices.find(
                (entry) => typeof entry.totp_code === "string" && entry.totp_code.trim() !== "",
              );
              if (totpNotice?.totp_code) {
                setTotpAlert({
                  code: totpNotice.totp_code,
                  service: totpNotice.totp_service || totpNotice.from || "Vérification",
                  mailId: totpNotice.id,
                  receivedAt: Date.now(),
                });
              }
            }
            if (
              (payload.folder_path.toUpperCase() === "INBOX" || notices.length > 0) &&
              perimeterOf(notifyEnvs.current.perimeters, payload.account_id).mails &&
              notificationsForAccount(notifyPrefs.current, payload.account_id) &&
              shouldNotifyAccountInEnvironment(
                notifyEnvs.current.config,
                notifyEnvs.current.activeId,
                payload.account_id,
              )
            ) {
              for (const notice of notices) {
                const category = notice.category ?? notice.decision_category;
                if (!notice.unread || notice.should_notify === false || category === "spam") continue;
                if (
                  notifyPrefs.current.importantOnly &&
                  !notice.totp_code?.trim() &&
                  category !== "auth_totp" &&
                  category !== "login_alert" &&
                  (notice.urgency ?? notice.decision_urgency ?? 0) < 2
                ) continue;
                if (notice.totp_code && notice.totp_code.trim() !== "") {
                  void notifyTotpCode?.(
                    notice.totp_service || notice.from || "Vérification",
                    notice.totp_code.trim(),
                  );
                  continue;
                }
                const target = notificationTargetFromLiveMail(
                  notice,
                  payload.account_id,
                  payload.folder_path,
                );
                void notifyNewMail(notice.from, notice.subject, target ?? undefined);
              }
              // Repli : un démon antérieur à la notification par mail ne pousse
              // pas `new_mails`, et l'arrivée resterait muette.
              if (
                payload.folder_path.toUpperCase() === "INBOX" &&
                payload.new_mails == null &&
                !notifyPrefs.current.importantOnly &&
                inserted > 0
              ) {
                const label = notifyAccounts.current.find(
                  (entry) => entry.id === payload.account_id,
                )?.label;
                void notifyNewMail(
                  label ? `Nouveau message · ${label}` : "Nouveau message",
                  inserted === 1
                    ? "Tu as reçu un nouveau message."
                    : `${inserted} nouveaux messages dans la boîte de réception.`,
                );
              }
            }
            if (inserted > 0 || notices.length > 0) {
              void mailApi
                .listDecisions({ accountId: payload.account_id, limit: 200 })
                .then((items) => {
                  if (!Array.isArray(items) || items.length === 0) return;
                  const converted = items.map(fromApiDecision);
                  void decisionDb().putDecisions(converted).catch(() => {});
                  mergeDecisions(converted);
                })
                .catch(() => {});
            }
            if (account === ALL_ACCOUNTS || !account || payload.account_id === account) {
              bumpRevision();
            }
          } catch {
            bumpRevision();
          }
        },
      },
    });
    return () => {
      if (pendingRevisionTimer !== null) clearTimeout(pendingRevisionTimer);
      stream.close();
    };
  }, [account, mailSyncOn, mergeDecisions, mode, refreshAccounts, requestListRefresh]);

  const retryBackend = useCallback(() => {
    if (mode === "api") void bootstrap();
  }, [bootstrap, mode]);

  const { commit, commitAll } = useMailWrites({ mode, phase, accounts, notify, setOpenMail, setRevision });

  const {
    resetPaging, threadsLoading, offlineAt, pages, hasMore, loadMore, targets,
    aiSourceMails, beginFlag, endFlag, beginRemoval, endRemoval,
  } = useMailList({
    mode, phase, account, mailAccounts, folder, folderPath, folderStructure, folderRecords,
    folderRecordIndex, liveMails, setMails, revision, finishListRefresh, notify,
  });

  const useDemo = useCallback(() => {
    setMode("demo");
    setAccounts(ACCOUNTS);
    setFolderRecords([]);
    setMails(MAILS);
    setAccountState(ALL_ACCOUNTS);
    setFolderState("unified");
    setFolderPath(null);
    setOpenMail(null);
    resetPaging();
    setPhase("ready");
    setBackendError(null);
    setConnectOpen(false);
    setRemoveTarget(null);
  }, [resetPaging, setFolderRecords]);

  const folderOptions = useMemo<FolderOption[]>(() => {
    const all = account === ALL_ACCOUNTS;
    const unified: FolderOption = {
      id: "unified",
      label: folderLabel("inbox"),
      path: "unified",
      delimiter: null,
    };
    if (mode !== "api") {
      const demo: FolderOption[] = [
        { id: "inbox", label: folderLabel("inbox"), path: "inbox" },
        { id: "sent", label: folderLabel("sent"), path: "sent" },
        { id: "drafts", label: folderLabel("drafts"), path: "drafts" },
        { id: "archive", label: folderLabel("archive"), path: "archive" },
        { id: "spam", label: folderLabel("spam"), path: "spam" },
        { id: "trash", label: folderLabel("trash"), path: "trash" },
      ];
      if (!all) return demo;
      return [unified, ...demo.filter((option) => option.id !== "inbox")];
    }
    const visible = folderRecords.filter(
      (record) =>
        record.role !== "other" ||
        !isFolderHidden(prefs.hiddenFolders, record.accountId, record.path),
    );
    if (!all) {
      const own = optionsOf(visible, account);
      const merged = activeMergedFolder(prefs.mergedFolders, account);
      if (!merged) return own;
      const mergedOption: FolderOption = {
        id: "merged",
        label: merged.label,
        path: "merged",
        delimiter: null,
      };
      return [mergedOption, ...own];
    }
    const options = folderOptionsForAll(visible, mailAccounts.map((entry) => entry.id)).filter(
      (option) => option.id !== "inbox",
    );
    return [unified, ...options];
  }, [mode, folderRecords, account, mailAccounts, prefs.hiddenFolders, prefs.mergedFolders]);

  const folderOrder = useMemo<string[]>(() => {
    if (mode !== "api" || !account || account === ALL_ACCOUNTS) return NO_FOLDER_ORDER;
    return prefs.folderOrder[account] ?? NO_FOLDER_ORDER;
  }, [mode, account, prefs.folderOrder]);

  const hiddenFolderOptions = useMemo<FolderOption[]>(() => {
    if (mode !== "api" || !account || account === ALL_ACCOUNTS) return [];
    const hidden = prefs.hiddenFolders[account] ?? [];
    if (hidden.length === 0) return [];
    return optionsOf(folderRecords, account).filter(
      (option) => option.id === "other" && hidden.includes(option.path),
    );
  }, [mode, account, folderRecords, prefs.hiddenFolders]);

  const setAccount = useCallback(
    (value: string) => {
      setAccountState(value);
      setFolderPath(null);
      if (value === ALL_ACCOUNTS) {
        setFolderState("unified");
        return;
      }
      const hasMerged = mode === "api" && activeMergedFolder(prefs.mergedFolders, value) !== null;
      setFolderState((current) => {
        if (current === "unified") return hasMerged ? "merged" : "inbox";
        if (current === "merged") return hasMerged ? "merged" : "inbox";
        if (current === "inbox" && hasMerged) return "merged";
        if (mode !== "api") return current;
        return folderPathOf(folderRecords, value, current) ? current : hasMerged ? "merged" : "inbox";
      });
    },
    [folderRecords, mode, prefs.mergedFolders],
  );

  /** Repli si le dossier fusionné actif vient d'être désactivé dans les réglages. */
  useEffect(() => {
    if (mode !== "api" || folder !== "merged") return;
    if (!account || account === ALL_ACCOUNTS || !activeMergedFolder(prefs.mergedFolders, account)) {
      setFolderState("inbox");
      setFolderPath(null);
    }
  }, [account, folder, mode, prefs.mergedFolders]);

  /**
   * Repli de sélection : un compte coupé pendant qu'il était ouvert ramène la
   * boîte sur le seul compte visible, ou sur « Tous les comptes ».
   */
  useEffect(() => {
    if (account === ALL_ACCOUNTS && mailAccounts.length === 1) {
      setAccount(mailAccounts[0].id);
      return;
    }
    if (!account || account === ALL_ACCOUNTS) return;
    if (mailAccounts.some((entry) => entry.id === account)) return;
    setAccount(ALL_ACCOUNTS);
  }, [account, mailAccounts, setAccount]);

  useEffect(() => {
    if (!openMail || accounts.length === 0) return;
    if (mailAccounts.some((entry) => entry.id === openMail.account)) return;
    setOpenMail(null);
    setFullThread(null);
  }, [accounts.length, mailAccounts, openMail]);

  useEffect(() => {
    if (mode !== "api" || phase !== "ready" || isComposeWindow()) return;
    let cancelled = false;
    Promise.allSettled(mailAccounts.map((entry) => mailApi.folderCounts(entry.id))).then((results) => {
      if (cancelled) return;
      const next: Record<string, { total: number; unread: number }> = {};
      results.forEach((result, index) => {
        if (result.status !== "fulfilled") return;
        const accountId = mailAccounts[index]?.id;
        if (!accountId) return;
        for (const count of result.value) {
          next[`${accountId}:${count.path}`] = { total: count.total, unread: count.unread };
        }
      });
      setFolderCounts((current) => ({ ...current, ...next }));
    });
    return () => {
      cancelled = true;
    };
  }, [mode, phase, mailAccounts, revision]);

  useEffect(() => {
    if (mode !== "api") return;
    const visible = new Set(mailAccounts.map((entry) => entry.id));
    let unread = 0;
    for (const record of folderRecords) {
      if (record.role === "inbox" && visible.has(record.accountId)) {
        unread += folderCounts[`${record.accountId}:${record.path}`]?.unread ?? 0;
      }
    }
    setUnreadBadge(unread);
  }, [mode, folderCounts, folderRecords, mailAccounts]);

  const { markAutoSynced, syncing, syncFolder, syncFolderAt } = useMailSync({
    mode, phase, account, accounts, mailAccounts, folder, folderRecords, targets, mailSyncOn,
    mailsInPerimeter, setRevision, notify, readOnlyBlocked,
  });

  const demoCounts = useMemo(() => {
    const next: Record<string, { total: number; unread: number }> = {};
    if (mode !== "demo") return next;
    for (const mail of mails) {
      const key = `${mail.account}:${mail.folder}`;
      const entry = next[key] ?? { total: 0, unread: 0 };
      entry.total += 1;
      if (mail.unread) entry.unread += 1;
      next[key] = entry;
    }
    return next;
  }, [mode, mails]);

  const statsFor = useCallback(
    (id: FolderId, path: string | undefined, scopeAccounts: string[]) => {
      const counts = mode === "demo" ? demoCounts : folderCounts;
      const roles: FolderId[] = id === "unified" ? UNIFIED_FOLDERS : [id];
      let total = 0;
      let unread = 0;
      for (const accountId of scopeAccounts) {
        let paths: string[];
        if (mode === "demo") {
          paths = roles.map(String);
        } else if (id === "merged") {
          const merged = activeMergedFolder(prefs.mergedFolders, accountId);
          const wanted = new Set(merged?.folders ?? []);
          paths = folderRecords
            .filter((record) => record.accountId === accountId && wanted.has(record.path))
            .map((record) => record.path);
        } else {
          paths = folderRecords
            .filter(
              (record) => record.accountId === accountId && roles.includes(record.role),
            )
            .filter((record) =>
              id === "unified"
                ? !isFolderHidden(prefs.hiddenFolders, record.accountId, record.path)
                : record.role !== "other" || record.path === path,
            )
            .map((record) => record.path);
        }
        for (const folderPath of paths) {
          const entry = counts[`${accountId}:${folderPath}`];
          if (entry) {
            total += entry.total;
            unread += entry.unread;
          }
        }
      }
      return { total, unread };
    },
    [demoCounts, folderCounts, folderRecords, mode, prefs.hiddenFolders, prefs.mergedFolders],
  );

  const folderStats = useCallback(
    (id: FolderId, path?: string) =>
      statsFor(
        id,
        path,
        account === ALL_ACCOUNTS ? mailAccounts.map((entry) => entry.id) : account ? [account] : [],
      ),
    [account, mailAccounts, statsFor],
  );

  const accountUnread = useCallback(
    (accountId: string) => {
      if (accountId === ALL_ACCOUNTS) {
        return mailAccounts.reduce(
          (sum, entry) =>
            sum +
            statsFor(
              activeMergedFolder(prefs.mergedFolders, entry.id) ? "merged" : "inbox",
              undefined,
              [entry.id],
            ).unread,
          0,
        );
      }
      const role: FolderId = activeMergedFolder(prefs.mergedFolders, accountId)
        ? "merged"
        : "inbox";
      return statsFor(role, undefined, [accountId]).unread;
    },
    [mailAccounts, prefs.mergedFolders, statsFor],
  );

  const adjustCounts = useCallback(
    (accountId: string, path: string, total: number, unread: number) => {
      if (mode !== "api") return;
      setFolderCounts((current) => {
        const key = `${accountId}:${path}`;
        const entry = current[key] ?? { total: 0, unread: 0 };
        return {
          ...current,
          [key]: {
            total: Math.max(0, entry.total + total),
            unread: Math.max(0, entry.unread + unread),
          },
        };
      });
    },
    [mode],
  );

  const setFolder = useCallback(
    (value: FolderId, path?: string | null) => {
      if (value === "unified" && account !== ALL_ACCOUNTS) return;
      if (
        value === "merged" &&
        (account === ALL_ACCOUNTS || !activeMergedFolder(prefs.mergedFolders, account))
      ) {
        return;
      }
      setFolderState(value);
      setFolderPath(path ?? null);
    },
    [account, prefs.mergedFolders],
  );

  const {
    mapSearchResults, searchResults, searchMails, loadMoreSearch, searchHasMore,
  } = useMailSearch({ mode, mailAccounts, folderRecords, notify, liveMails, offline: phase === "offline" || offlineAt !== null });

  const flagsFor = useCallback(
    (mail: Mail, next: { unread: boolean; starred: boolean }) => {
      if (!mail.source) return;
      const source = mail.source;
      const key = mutationKey(mail);
      beginFlag([key], next);
      commit(
        {
          kind: "flags",
          accountId: source.accountId,
          payload: {
            folder_path: source.folderPath,
            uidvalidity: source.uidValidity,
            uid: source.uid,
            unread: next.unread,
            starred: next.starred,
          },
        },
        undefined,
        () => endFlag([key]),
      );
    },
    [beginFlag, commit, endFlag],
  );

  /** Tous les messages du même fil dans le même dossier (inclut toujours `mail`). */
  const sameFolderThreadMails = useCallback((mail: Mail, pool: Mail[]): Mail[] => {
    if (!mail.threadId) return [mail];
    const folderKey = mail.source?.folderPath ?? mail.folder;
    const found = pool.filter(
      (entry) =>
        entry.account === mail.account &&
        entry.threadId === mail.threadId &&
        entry.source?.uidValidity === mail.source?.uidValidity &&
        (entry.source?.folderPath ?? entry.folder) === folderKey,
    );
    if (found.some((entry) => entry.id === mail.id)) return found;
    return [mail, ...found];
  }, []);

  /**
   * Applique un changement lu/non-lu sur un ou plusieurs messages (état local,
   * résultats de recherche, fil ouvert, compteurs et persistance IMAP/SQLite).
   */
  const dispatchUnreadChange = useCallback(
    (targets: Mail[], nextUnread: boolean) => {
      const changed = targets.filter((entry) => entry.unread !== nextUnread);
      if (changed.length === 0) return;
      const ids = new Set(changed.map(mutationKey));
      const flag = (entry: Mail) => ids.has(mutationKey(entry)) ? { ...entry, unread: nextUnread } : entry;
      setMails((current) => current.map(flag));
      mapSearchResults(flag);
      setFullThread((current) => current?.map(flag) ?? null);
      setOpenMail((current) => current && flag(current));
      if (mode !== "api") return;

      const withSource = changed.filter((entry): entry is Mail & { source: MailSource } =>
        Boolean(entry.source),
      );
      if (withSource.length === 0) return;

      const delta = nextUnread ? 1 : -1;
      const countDeltas = new Map<string, { accountId: string; folderPath: string; count: number }>();
      type Group = { accountId: string; folderPath: string; starred: boolean; items: (Mail & { source: MailSource })[] };
      const groups = new Map<string, Group>();
      for (const entry of withSource) {
        const countKey = `${entry.source.accountId}\u0000${entry.source.folderPath}`;
        const existingCount = countDeltas.get(countKey) ?? {
          accountId: entry.source.accountId,
          folderPath: entry.source.folderPath,
          count: 0,
        };
        existingCount.count += 1;
        countDeltas.set(countKey, existingCount);

        const groupKey = `${countKey}\u0000${entry.source.uidValidity}\u0000${entry.starred}`;
        const group = groups.get(groupKey) ?? {
          accountId: entry.source.accountId,
          folderPath: entry.source.folderPath,
          starred: entry.starred,
          items: [],
        };
        group.items.push(entry);
        groups.set(groupKey, group);
      }

      for (const entry of countDeltas.values()) {
        adjustCounts(entry.accountId, entry.folderPath, 0, delta * entry.count);
      }

      const trackedIds = withSource.map(mutationKey);
      beginFlag(trackedIds, { unread: nextUnread });

      const jobs: OutboxJob[] = [];
      for (const group of groups.values()) {
        if (group.items.length === 1) {
          const only = group.items[0];
          jobs.push({
            kind: "flags",
            accountId: group.accountId,
            payload: {
              folder_path: group.folderPath,
              uidvalidity: only.source.uidValidity,
              uid: only.source.uid,
              unread: nextUnread,
              starred: group.starred,
            },
          });
        } else {
          for (const part of foldChunks(group.items)) {
            jobs.push({
              kind: "bulkFlags",
              accountId: group.accountId,
              payload: {
                folder_path: group.folderPath,
                uidvalidity: part[0].source.uidValidity,
                uids: part.map((item) => item.source.uid),
                unread: nextUnread,
                starred: group.starred,
              },
            });
          }
        }
      }

      void commitAll(jobs, undefined, () => endFlag(trackedIds));
    },
    [adjustCounts, beginFlag, commitAll, endFlag, mapSearchResults, mode],
  );

  const toggleStar = useCallback(
    (target: Mail | string) => {
      if (readOnlyBlocked()) return;
      const matches = (entry: Mail) => typeof target === "string" ? entry.id === target : sameMessage(entry, target);
      const mail = mails.find(matches) ?? searchResults.find(matches) ?? fullThread?.find(matches) ??
        (openMail && matches(openMail) ? openMail : undefined);
      if (!mail) return;
      const toggle = (entry: Mail) => sameMessage(entry, mail) ? { ...entry, starred: !entry.starred } : entry;
      setMails((current) => current.map(toggle));
      mapSearchResults(toggle);
      setOpenMail((current) => current && toggle(current));
      setFullThread((current) => current?.map(toggle) ?? null);
      const cached = bodyCacheRef.current.get(mail.id);
      if (cached) bodyCacheRef.current.set(mail.id, toggle(cached));
      if (mode !== "api") return;
      flagsFor(mail, { unread: mail.unread, starred: !mail.starred });
    },
    [flagsFor, fullThread, mails, mapSearchResults, mode, openMail, readOnlyBlocked, searchResults],
  );

  const applyMove = useCallback(
    (mail: Mail, targetPath: string, doneMessage: string) => {
      if (!mail.source) return;
      const source = mail.source;
      const key = mutationKey(mail);
      beginRemoval([key]);
      setMails((current) => current.filter((entry) => !sameMessage(entry, mail)));
      setOpenMail((current) => (current && sameMessage(current, mail) ? null : current));
      advanceOpenMail(mail);
      adjustCounts(source.accountId, source.folderPath, -1, mail.unread ? -1 : 0);
      adjustCounts(source.accountId, targetPath, 1, mail.unread ? 1 : 0);
      commit(
        {
          kind: "move",
          accountId: source.accountId,
          payload: { from_path: source.folderPath, uidvalidity: source.uidValidity, uid: source.uid, to_path: targetPath },
        },
        () => {
          notify(doneMessage);
          setRevision((value) => value + 1);
        },
        () => endRemoval([key]),
      );
    },
    [adjustCounts, advanceOpenMail, beginRemoval, commit, endRemoval, notify],
  );

  const moveTo = useCallback(
    (mail: Mail, role: FolderId, message?: string) => {
      if (readOnlyBlocked()) return;
      if (!mail.source) return;
      const target = folderPathOf(folderRecords, mail.source.accountId, role);
      if (!target) {
        notify(`Dossier « ${folderLabel(role)} » introuvable sur ce compte.`);
        return;
      }
      if (target === mail.source.folderPath) {
        notify(`Le message est déjà dans « ${folderLabel(role)} ».`);
        return;
      }
      applyMove(mail, target, message ?? `Message déplacé vers ${folderLabel(role)}`);
    },
    [applyMove, folderRecords, notify, readOnlyBlocked],
  );

  const mailAction = useCallback(
    (kind: "delete" | "archive" | "read", mail: Mail) => {
      if (readOnlyBlocked()) return;
      if (kind !== "read") haptic(kind === "delete" ? "medium" : "light");
      if (kind === "read") {
        const siblings = sameFolderThreadMails(mail, liveMails.current);
        const hasUnread = siblings.some((entry) => entry.unread);
        if (hasUnread) {
          dispatchUnreadChange(
            siblings.filter((entry) => entry.unread),
            false,
          );
        } else {
          dispatchUnreadChange([mail], true);
        }
        return;
      }

      if (mode === "api") {
        if (kind === "delete" && mail.folder === "trash" && mail.source) {
          const source = mail.source;
          const key = mutationKey(mail);
          beginRemoval([key]);
          setMails((current) => current.filter((entry) => !sameMessage(entry, mail)));
          setOpenMail((current) => (current && sameMessage(current, mail) ? null : current));
          advanceOpenMail(mail);
          adjustCounts(source.accountId, source.folderPath, -1, mail.unread ? -1 : 0);
          commit(
            {
              kind: "delete",
              accountId: source.accountId,
              payload: { folder_path: source.folderPath, uidvalidity: source.uidValidity, uid: source.uid },
            },
            () => {
              notify("Message supprimé définitivement");
              setRevision((value) => value + 1);
            },
            () => endRemoval([key]),
          );
          return;
        }

        moveTo(
          mail,
          kind === "delete" ? "trash" : "archive",
          kind === "delete" ? "Message déplacé vers la corbeille" : "Message archivé",
        );
        return;
      }

      const index = mails.findIndex((entry) => entry.id === mail.id);

      if (kind === "delete" && mail.folder === "trash") {
        setMails((current) => current.filter((entry) => entry.id !== mail.id));
        setOpenMail((current) => (current && current.id === mail.id ? null : current));
        advanceOpenMail(mail);
        notify("Message supprimé", {
          label: "Annuler",
          run: () =>
            setMails((current) =>
              current.some((entry) => entry.id === mail.id) ? current : insertAt(current, index, mail),
            ),
        });
        return;
      }

      const target: FolderId = kind === "delete" ? "trash" : "archive";
      const previous = mail.folder;
      setMails((current) =>
        current.map((entry) =>
          entry.id === mail.id ? { ...entry, folder: target, previousFolder: previous } : entry,
        ),
      );
      setOpenMail((current) => (current && current.id === mail.id ? null : current));
      advanceOpenMail(mail);
      notify(target === "trash" ? "Message déplacé vers la corbeille" : "Message archivé", {
        label: "Annuler",
        run: () =>
          setMails((current) =>
            current.map((entry) =>
              entry.id === mail.id ? { ...entry, folder: previous, previousFolder: mail.previousFolder } : entry,
            ),
          ),
      });
    },
    [adjustCounts, advanceOpenMail, beginRemoval, commit, dispatchUnreadChange, endRemoval, mails, mode, moveTo, notify, readOnlyBlocked, sameFolderThreadMails],
  );

  const fetchBody = useCallback(
    (mail: Mail) => {
      if (mode !== "api" || !mail.source || mail.bodyFetched) return;
      if (mail.pgp === "encrypted" && !resolvePgp(pgpPrefs, mail.account).enabled) {
        return;
      }
      const cached = bodyCacheRef.current.get(mail.id);
      const applyBody = (body: Mail) => {
        const merge = (entry: Mail) => withBody(entry, body);
        setMails((current) => current.map(merge));
        setOpenMail((current) => current && merge(current));
        setFullThread((current) => current?.map(merge) ?? null);
      };
      if (cached && sameMessage(mail, cached) && cached.pgp !== "encrypted") {
        bodyCacheRef.current.delete(mail.id);
        bodyCacheRef.current.set(mail.id, cached);
        applyBody(cached);
        return;
      }
      const source = mail.source;
      const generation = outboxGeneration();
      const owner = accountById(source.accountId);
      const fallback = () => {
        const [saved] = hydrateBodies([mail]);
        if (saved.bodyFetched) applyBody(saved);
        else notify("Ce message n’est pas disponible hors ligne. Reconnecte-toi pour le charger.");
      };
      if (phase === "offline" || offlineAt !== null || !navigator.onLine) {
        fallback();
        return;
      }
      setBodyFetching(mail.id);
      mailApi
        .message(source.accountId, source.folderPath, source.uid)
        .then((message) => {
          if (generation !== outboxGeneration() || !mailAccountsLive.current.some((a) =>
            a.id === source.accountId && a.email === owner?.email && a.provider === owner?.provider)) return;
          const fetched = messageToMail(message, folderRecords, folderRecordIndex);
          if (!sameMessage(mail, fetched)) {
            notify("Le dossier a changé. Actualise-le avant de rouvrir le message.");
            return;
          }
          if (fetched.bodyFetched && fetched.pgp !== "encrypted" && mail.pgp !== "encrypted") {
            rememberBodies([fetched]);
            const cache = bodyCacheRef.current;
            cache.delete(fetched.id);
            cache.set(fetched.id, fetched);
            if (cache.size > 60) {
              const oldest = cache.keys().next().value;
              if (oldest !== undefined) cache.delete(oldest);
            }
          }
          applyBody(fetched);
        })
        .catch((error: unknown) => {
          if (generation !== outboxGeneration()) return;
          if (isTransientBackendFailure(error)) fallback();
          else notify(`Corps du message indisponible · ${errorText(error)}`);
        })
        .finally(() => setBodyFetching((current) => (current === mail.id ? null : current)));
    },
    [accountById, folderRecordIndex, folderRecords, mode, notify, offlineAt, pgpPrefs, phase],
  );

  const openMessage = useCallback(
    (target: Mail | string) => {
      const mail = typeof target === "string" ? liveMails.current.find((entry) => entry.id === target) : target;
      if (!mail) {
        if (typeof target === "string") notify("Mail d'origine introuvable");
        return;
      }
      if (mail.folder === "drafts") {
        resumeDraftRef.current(mail);
        return;
      }
      const cached = !mail.bodyFetched && mail.pgp !== "encrypted" ? bodyCacheRef.current.get(mail.id) : undefined;
      const hydrated = { ...(cached ? withBody(mail, cached) : mail), unread: false };
      setOpenMail(hydrated);
      setMessageOpenSeq((value) => value + 1);
      if (!demoReadOnly) {
        const unreadInThread = sameFolderThreadMails(mail, liveMails.current).filter(
          (entry) => entry.unread,
        );
        dispatchUnreadChange(unreadInThread, false);
      }
      if (mode !== "api" || !mail.source) return;
      fetchBody(mail);
    },
    [dispatchUnreadChange, fetchBody, mode, notify, sameFolderThreadMails],
  );

  const closeMessage = useCallback(() => setOpenMail(null), []);

  /** Cherche le mail exact puis, à défaut, actualise la réception du compte autorisé. */
  const openNotificationTarget = useCallback(
    async (target: NotificationOpenTarget, signal?: AbortSignal): Promise<boolean> => {
      if (target.kind !== "mail") return false;
      const accountId = target.account;
      let denied = false;
      const allowed = () =>
        !denied &&
        !signal?.aborted &&
        modeLive.current === "api" &&
        mailAccountsLive.current.some((entry) => entry.id === accountId);
      if (!allowed()) return false;
      const locator = notificationLocator(target);
      if (!target.messageId && !target.threadId && !locator) return false;
      // Un UID précis ne doit jamais être remplacé par le dernier mail du fil.
      const identity = locator && !target.messageId ? { ...target, threadId: undefined } : target;
      const local = () => findNotificationMail(liveMails.current, identity);
      const inboxPath = () =>
        folderRecordsLive.current.find(
          (record) => record.accountId === accountId && record.role === "inbox",
        )?.path ?? "INBOX";
      const attempt = async <T,>(load: () => Promise<T>): Promise<T | undefined> => {
        if (!allowed()) return;
        try {
          const value = await load();
          if (allowed()) return value;
        } catch (error) {
          denied = accessDenied(error);
        }
      };
      const convert = (message: ApiMessage | null) =>
        message?.account_id === accountId ? messageToMail(message, folderRecordsLive.current) : null;
      const lookup = async (includeInbox: boolean) => {
        const cached = local();
        if (cached) return cached;
        if (locator) {
          const exact = await attempt(async () => {
            const message = await mailApi.message(accountId, locator.folderPath, locator.uid);
            if (message.uid !== locator.uid || message.folder_path?.toUpperCase() !== "INBOX") return null;
            if (target.messageId && message.message_id?.trim() !== target.messageId) return null;
            return convert(message);
          });
          if (exact) return exact;
        }
        const threadId = target.threadId;
        if (threadId) {
          const fromThread = await attempt(async () => {
            const thread = await mailApi.thread(accountId, threadId);
            return convert(pickThreadMessage(thread, identity));
          });
          if (fromThread) return fromThread;
        }
        if (!includeInbox) return null;
        const fromInbox = await attempt(async () => {
          const threads = await mailApi.threads(accountId, inboxPath(), 200, 0);
          return convert(pickNotificationMessage(threads, identity));
        });
        return fromInbox ?? local();
      };

      let mail = await lookup(false);
      let syncedPath: string | undefined;
      if (!mail && allowed()) {
        const path = inboxPath();
        if (await attempt(() => mailApi.sync(accountId, path))) syncedPath = path;
        if (!allowed()) return false;
        mail = await lookup(true);
        // La liste et le fil peuvent devenir visibles après la réponse de synchro.
        if (!mail && allowed()) {
          await new Promise((resolve) => window.setTimeout(resolve, 400));
          if (!allowed()) return false;
          // Sans UID ni fil, la liste est le seul moyen de retrouver le Message-ID.
          mail = await lookup(!locator && !target.threadId);
        }
      }
      if (!allowed() || (mail && mail.account !== accountId)) return false;
      if (!mail || (accountRef.current !== ALL_ACCOUNTS && accountRef.current !== accountId)) {
        // Ne pas relancer la même synchro à la sélection du compte.
        if (syncedPath) markAutoSynced(accountId, syncedPath);
        setAccount(accountId);
        setFolder("inbox");
      }
      if (!mail) {
        closeMessage();
        refreshInbox();
        return false;
      }
      openMessage(mail);
      requestListRefresh(true);
      return true;
    },
    [closeMessage, markAutoSynced, openMessage, refreshInbox, requestListRefresh, setAccount, setFolder],
  );

  // Un mail ouvert qui quitte le dossier ne laisse pas le lecteur vide : le
  // corps sort et le fil suivant de la liste affichée se charge (s'il en reste
  // un). Même dérivation que les listes PC et mobile (`threadsInFolder`).
  advanceOpenMailRef.current = (removed) => {
    if (openMail?.id !== removed.id) return;
    const threads = threadsInFolder(mails, folder, account);
    const index = threads.findIndex((thread) =>
      thread.messages.some((message) => message.id === removed.id),
    );
    if (index < 0) return;
    const remaining = threads.filter(
      (thread) => !thread.messages.some((message) => message.id === removed.id),
    );
    const next = remaining.length === 0 ? null : remaining[Math.min(index, remaining.length - 1)];
    if (next) openMessage(next.primary);
  };

  // Vitrine : la démo desktop s'ouvre sur un fil lu, pas sur un panneau vide.
  const demoOpened = useRef(false);
  useEffect(() => {
    if (!demoReadOnly || demoOpened.current || shellLayout() !== "desktop") return;
    const first = mails.find((entry) => entry.folder === "inbox");
    if (!first) return;
    demoOpened.current = true;
    openMessage(first);
  }, [mails, openMessage]);

  const moveToInbox = useCallback(
    (mail: Mail) => {
      if (readOnlyBlocked()) return;
      if (mode === "api") {
        moveTo(mail, "inbox", "Message déplacé vers la boîte de réception");
        return;
      }
      const previous = mail.folder;
      setMails((current) =>
        current.map((entry) =>
          entry.id === mail.id ? { ...entry, folder: "inbox", previousFolder: undefined } : entry,
        ),
      );
      setOpenMail((current) => (current && current.id === mail.id ? null : current));
      advanceOpenMail(mail);
      notify("Message déplacé vers la boîte de réception", {
        label: "Annuler",
        run: () =>
          setMails((current) =>
            current.map((entry) => (entry.id === mail.id ? { ...entry, folder: previous } : entry)),
          ),
      });
    },
    [advanceOpenMail, mode, moveTo, notify, readOnlyBlocked],
  );

  const moveToFolder = useCallback(
    (mail: Mail, targetPath: string) => {
      if (readOnlyBlocked()) return;
      const targetLabel =
        folderRecords.find(
          (record) => record.accountId === (mail.source?.accountId ?? mail.account) && record.path === targetPath,
        )?.name ??
        (targetPath.split(/[/.]/).filter(Boolean).pop() || targetPath);
      if (mode !== "api") {
        setMails((current) =>
          current.map((entry) =>
            entry.id === mail.id
              ? { ...entry, folder: "other", folderName: targetLabel, previousFolder: entry.folder }
              : entry,
          ),
        );
        setOpenMail((current) => (current && current.id === mail.id ? null : current));
        advanceOpenMail(mail);
        notify(`Message rangé dans ${targetLabel}`);
        return;
      }
      if (!mail.source) return;
      if (targetPath === mail.source.folderPath) {
        notify(`Le message est déjà dans « ${targetLabel} ».`);
        return;
      }
      applyMove(mail, targetPath, `Message rangé dans ${targetLabel}`);
    },
    [advanceOpenMail, applyMove, folderRecords, mode, notify, readOnlyBlocked],
  );

  const restoreMail = useCallback(
    (mail: Mail) => {
      if (readOnlyBlocked()) return;
      if (mode === "api") {
        moveTo(mail, "inbox", "Message restauré dans la boîte de réception");
        return;
      }
      const from = mail.folder;
      const target: FolderId = mail.previousFolder ?? "inbox";
      setMails((current) =>
        current.map((entry) =>
          entry.id === mail.id ? { ...entry, folder: target, previousFolder: undefined } : entry,
        ),
      );
      setOpenMail((current) => (current && current.id === mail.id ? null : current));
      advanceOpenMail(mail);
      notify(`Message restauré · ${folderLabel(target)}`, {
        label: "Annuler",
        run: () =>
          setMails((current) =>
            current.map((entry) =>
              entry.id === mail.id
                ? { ...entry, folder: from, previousFolder: mail.previousFolder }
                : entry,
            ),
          ),
      });
    },
    [advanceOpenMail, mode, moveTo, notify, readOnlyBlocked],
  );

  const bulkMailAction = useCallback(
    (kind: BulkKind, selection: Mail[], context?: "cleanup") => {
      if (readOnlyBlocked()) {
        if (context === "cleanup") throw new Error("Boîte en lecture seule.");
        return;
      }
      if (context === "cleanup" && selection.some((mail) => mail.folder === "trash" || mail.starred)) {
        throw new Error("Le nettoyage ne peut pas déplacer ces messages.");
      }
      if (selection.length === 0) return;

      if (kind === "read" || kind === "unread" || kind === "star" || kind === "unstar") {
        const field = kind === "read" || kind === "unread" ? "unread" : "starred";
        const value = kind === "unread" || kind === "star";
        const expanded =
          kind === "read"
            ? (() => {
                const byId = new Map<string, Mail>();
                for (const mail of selection) {
                  for (const sibling of sameFolderThreadMails(mail, liveMails.current)) {
                    byId.set(mutationKey(sibling), sibling);
                  }
                }
                return [...byId.values()];
              })()
            : selection;
        const touched = expanded.filter(
          (mail) => mail[field] !== value && (mode !== "api" || mail.source !== undefined),
        );
        if (touched.length === 0) return;
        const touchedIds = new Set(touched.map(mutationKey));
        const flag = (entry: Mail) =>
          touchedIds.has(mutationKey(entry)) ? { ...entry, [field]: value } : entry;
        setMails((current) => current.map(flag));
        mapSearchResults(flag);
        setFullThread((current) => current?.map(flag) ?? null);
        setOpenMail((current) => (current ? flag(current) : current));
        if (mode !== "api") return;

        const kept = field === "unread" ? "starred" : "unread";
        type FlagItem = { mail: Mail; source: MailSource };
        type FlagGroup = {
          accountId: string;
          folderPath: string;
          kept: boolean;
          mails: FlagItem[];
        };
        const groups = new Map<string, FlagGroup>();
        for (const mail of touched) {
          const source = mail.source;
          if (!source) continue;
          const preserved = mail[kept];
          const key = `${source.accountId}\u0000${source.folderPath}\u0000${source.uidValidity}\u0000${preserved}`;
          const group = groups.get(key) ?? {
            accountId: source.accountId,
            folderPath: source.folderPath,
            kept: preserved,
            mails: [],
          };
          group.mails.push({ mail, source });
          groups.set(key, group);
        }

        const unreadDelta = field === "unread" ? (value ? 1 : -1) : 0;
        const counts = new Map<string, { accountId: string; folderPath: string; count: number }>();
        for (const group of groups.values()) {
          for (const { source } of group.mails) {
            const key = `${source.accountId}\u0000${source.folderPath}`;
            const entry = counts.get(key) ?? {
              accountId: source.accountId,
              folderPath: source.folderPath,
              count: 0,
            };
            entry.count += 1;
            counts.set(key, entry);
          }
        }
        if (unreadDelta) {
          for (const entry of counts.values()) {
            adjustCounts(entry.accountId, entry.folderPath, 0, unreadDelta * entry.count);
          }
        }

        beginFlag(touchedIds, { [field]: value });
        const jobs: OutboxJob[] = [...groups.values()].flatMap((group) =>
          foldChunks(group.mails).map(
            (part): OutboxJob => ({
              kind: "bulkFlags",
              accountId: group.accountId,
              payload: {
                folder_path: group.folderPath,
                uidvalidity: part[0].source.uidValidity,
                uids: part.map(({ source }) => source.uid),
                unread: field === "unread" ? value : group.kept,
                starred: field === "starred" ? value : group.kept,
              },
            }),
          ),
        );
        void commitAll(jobs, undefined, () => endFlag(touchedIds));
        return;
      }

      const removed =
        kind === "delete" ? selection.filter((mail) => mail.folder === "trash") : [];
      const removedIds = new Set(removed.map((mail) => mail.id));

      if (mode !== "api") {
        const roles = new Map(selection.map((mail) => [mail.id,
          context === "cleanup" && kind === "restore" ? mail.folder : bulkTargetRole(kind, mail),
        ]));
        const originals = new Map(selection.map((mail) => [mail.id, mail]));
        setMails((current) =>
          current
            .filter((entry) => !removedIds.has(entry.id))
            .map((entry) => {
              const role = roles.get(entry.id);
              if (!role) return entry;
              return {
                ...entry,
                folder: role,
                previousFolder:
                  kind === "restore" || kind === "inbox" ? undefined : entry.folder,
              };
            }),
        );
        notify(bulkSummary(kind, selection.length, removed.length), {
          label: "Annuler",
          run: () =>
            setMails((current) => [
              ...current.map((entry) => {
                const original = originals.get(entry.id);
                return original
                  ? { ...entry, folder: original.folder, previousFolder: original.previousFolder }
                  : entry;
              }),
              ...removed.filter((mail) => !current.some((entry) => entry.id === mail.id)),
            ]),
        });
        return;
      }

      const plan = selection.flatMap((mail) => {
        const source = mail.source;
        if (!source) return [];
        const role = bulkTargetRole(kind, mail);
        const target =
          role === undefined ? undefined : folderPathOf(folderRecords, source.accountId, role);
        if (role !== undefined && target === undefined) return [];
        if (target === source.folderPath) return [];
        return [{ mail, source, target }];
      });
      if (context === "cleanup" && plan.length !== selection.length) {
        throw new Error("Destination indisponible pour certains messages. Aucun déplacement effectué.");
      }
      if (plan.length === 0) return;

      const planIds = new Set(plan.map(({ mail }) => mutationKey(mail)));
      beginRemoval(planIds);
      setMails((current) => current.filter((entry) => !planIds.has(mutationKey(entry))));
      setOpenMail((current) => (current && planIds.has(mutationKey(current)) ? null : current));

      const deltas = new Map<
        string,
        { accountId: string; path: string; total: number; unread: number }
      >();
      const bump = (accountId: string, path: string, total: number, unread: number) => {
        const key = `${accountId}\u0000${path}`;
        const entry = deltas.get(key) ?? { accountId, path, total: 0, unread: 0 };
        entry.total += total;
        entry.unread += unread;
        deltas.set(key, entry);
      };
      const moves = new Map<
        string,
        { source: MailSource; to: string; uids: number[] }
      >();
      const deletes = new Map<string, { source: MailSource; uids: number[] }>();
      for (const { mail, source, target } of plan) {
        bump(source.accountId, source.folderPath, -1, mail.unread ? -1 : 0);
        const key = `${source.accountId}\u0000${source.folderPath}\u0000${source.uidValidity}`;
        if (target === undefined) {
          const group = deletes.get(key) ?? { source, uids: [] };
          group.uids.push(source.uid);
          deletes.set(key, group);
          continue;
        }
        bump(source.accountId, target, 1, mail.unread ? 1 : 0);
        const moveKey = `${key}\u0000${target}`;
        const group = moves.get(moveKey) ?? { source, to: target, uids: [] };
        group.uids.push(source.uid);
        moves.set(moveKey, group);
      }
      const applyCounts = (sign: number) => {
        for (const entry of deltas.values()) {
          adjustCounts(entry.accountId, entry.path, sign * entry.total, sign * entry.unread);
        }
      };
      applyCounts(1);

      const jobs: OutboxJob[] = [
        ...[...moves.values()].flatMap((group) =>
          foldChunks(group.uids).map(
            (uids): OutboxJob => ({
              kind: "bulkMove",
              accountId: group.source.accountId,
              payload: { from_path: group.source.folderPath, uidvalidity: group.source.uidValidity, uids, to_path: group.to },
            }),
          ),
        ),
        ...[...deletes.values()].flatMap((group) =>
          foldChunks(group.uids).map(
            (uids): OutboxJob => ({
              kind: "bulkDelete",
              accountId: group.source.accountId,
              payload: { folder_path: group.source.folderPath, uidvalidity: group.source.uidValidity, uids },
            }),
          ),
        ),
      ];
      const completion = commitAll(
        jobs,
        () => {
          setRevision((value) => value + 1);
          notify(bulkSummary(kind, plan.length, plan.filter(({ target }) => !target).length), "brief");
        },
        () => endRemoval(planIds),
      );
      if (context === "cleanup") {
        return completion.then((sent) => {
          if (!sent) throw new Error("Déplacement non confirmé pour tout ou partie du lot. Vérifie la synchronisation.");
        });
      }
    },
    [adjustCounts, beginFlag, beginRemoval, commitAll, endFlag, endRemoval, folderRecords, mapSearchResults, mode, notify, readOnlyBlocked, sameFolderThreadMails],
  );

  const emptyTrash = useCallback(() => {
    if (readOnlyBlocked()) return;
    const inTrash = (entry: Mail) =>
      entry.folder === "trash" && (account === ALL_ACCOUNTS || entry.account === account);

    if (mode === "api") {
      const purges = folderTargets(
        folderRecords,
        account === ALL_ACCOUNTS ? mailAccounts.map((entry) => entry.id) : [account],
        "trash",
      );
      if (purges.length === 0) {
        notify("Ce compte n'a pas de dossier corbeille.");
        return;
      }
      if (mails.some((mail) => inTrash(mail) && (!mail.source?.uidValidity ||
        mail.source.uidValidity !== folderRecordIndex.get(`${mail.account}\u0000${mail.source.folderPath}`)?.uidValidity))) {
        notify("La corbeille a changé. Actualise-la avant de confirmer le vidage.");
        return;
      }
      // Une purge rejouée supprimerait aussi les messages arrivés depuis la confirmation.
      const generation = outboxGeneration();
      void Promise.allSettled(
        purges.map(({ accountId, path }) => mailApi.purgeFolder(accountId, {
          folder_path: path,
          uidvalidity: folderRecordIndex.get(`${accountId}\u0000${path}`)?.uidValidity,
        })),
      ).then((results) => {
        if (generation !== outboxGeneration()) return;
        const confirmed = new Set(purges.filter((_, index) => results[index].status === "fulfilled")
          .map((purge) => purge.accountId));
        if (confirmed.size > 0) {
          setOpenMail((current) => current?.folder === "trash" && confirmed.has(current.account) ? null : current);
          setRevision((value) => value + 1);
        }
        if (confirmed.size !== purges.length) {
          notify("Vidage non confirmé. Vérifie la corbeille avant de réessayer.");
          return;
        }
        const removed = results.reduce(
          (sum, result) => sum + (result.status === "fulfilled" ? result.value.removed : 0),
          0,
        );
        notify(
          removed > 0
            ? `Corbeille vidée · ${removed} message${removed > 1 ? "s" : ""}`
            : "La corbeille est déjà vide.",
          "brief",
        );
      });
      return;
    }

    const removed = mails.filter(inTrash);
    setMails((current) => current.filter((entry) => !inTrash(entry)));
    setOpenMail((current) => (current && inTrash(current) ? null : current));
    notify("Corbeille vidée", {
      label: "Annuler",
      run: () =>
        setMails((current) => [
          ...current,
          ...removed.filter((entry) => !current.some((item) => item.id === entry.id)),
        ]),
    });
  }, [account, folderRecordIndex, folderRecords, mailAccounts, mails, mode, notify, readOnlyBlocked]);

  const {
    setComposeDraft, composeOpen, composeDraft, composeTitle, composeDetached,
    composeSending, composeSendError, composeForwardLoadingIds, composeForwardScanning,
    cancelForwardAttachment, draftSource, setComposeTitle, startBlankDraft, resumeDraft,
    openComposer, resumeCompose, minimizeCompose, closeCompose, detachCompose, dockCompose,
    detachClosed, replyTo, setReplyTarget, forwardMail, openReplyWithBody, sendDraft, saveToDrafts,
  } = useMailCompose({
    mode, account, accounts, accountById, pgpPrefs, mails, fullThread, folderRecords, setMails,
    setRevision, notify, readOnlyBlocked,
  });
  resumeDraftRef.current = resumeDraft;

  const openConnect = useCallback(() => {
    if (readOnlyBlocked()) return;
    setConnectOpen(true);
  }, [readOnlyBlocked]);
  const closeConnect = useCallback(() => setConnectOpen(false), []);

  const createAccount = useCallback(
    async (input: NewAccount) => {
      if (readOnlyBlocked()) return "";
      const summary = await mailApi.createAccount(input);
      try {
        const { accounts: loaded, folders: records } = await loadMailbox();
        setAccounts(loaded);
        setFolderRecords(records);
      } catch (error) {
        notify(`Compte connecté · rechargement impossible · ${errorText(error)}`);
        setAccountState(summary.id);
        setConnectOpen(false);
        setPhase("ready");
        return summary.id;
      }
      setAccountState(summary.id);
      setFolderState("inbox");
      setFolderPath(null);
      setConnectOpen(false);
      setPhase("ready");
      setBackendError(null);
      if (!mailSyncOn || !mailsInPerimeter(summary.id)) {
        notify("Compte connecté · synchronisation des mails coupée");
        return summary.id;
      }
      try {
        const result = await mailApi.sync(summary.id);
        const inserted = result.reports.reduce((total, report) => total + report.inserted, 0);
        notify(
          inserted > 0
            ? `Compte connecté · ${inserted} message${inserted > 1 ? "s" : ""} synchronisé${inserted > 1 ? "s" : ""}`
            : "Compte connecté",
        );
      } catch (error) {
        notify(`Compte connecté, mais synchro impossible · ${errorText(error)}`);
      }
      setRevision((value) => value + 1);
      return summary.id;
    },
    [mailSyncOn, mailsInPerimeter, notify, readOnlyBlocked],
  );

  const renameAccount = useCallback(
    async (id: string, label: string) => {
      if (readOnlyBlocked()) return;
      const clean = label.trim();
      if (!clean) return;
      try {
        await mailApi.renameAccount(id, clean);
        setAccounts((current) =>
          current.map((entry) => (entry.id === id ? { ...entry, label: clean } : entry)),
        );
        notify(`Compte renommé · ${clean}`);
      } catch (error) {
        notify(errorText(error));
      }
    },
    [notify, readOnlyBlocked],
  );

  const updateAccountPassword = useCallback(
    async (id: string, password: string) => {
      if (readOnlyBlocked()) {
        throw new Error("Mode lecture seule actif");
      }
      if (!password) {
        throw new Error("Mot de passe requis");
      }
      const summary = await mailApi.updateAccountPassword(id, password);
      setAccounts((current) =>
        current.map((entry) =>
          entry.id === id
            ? { ...entry, label: summary.label, needsReauth: false }
            : entry,
        ),
      );
      setReauthAlert((current) => (current?.accountId === id ? null : current));
      notify(`Mot de passe mis à jour · ${summary.label}`);
      setRevision((value) => value + 1);
    },
    [notify, readOnlyBlocked],
  );

  /** Sélection IA d'un compte, tenue localement : la portée du résumé suit le réglage. */
  const applyAiFolders = useCallback((accountId: string, folders: string[] | null) => {
    setAccounts((current) =>
      current.map((entry) => (entry.id === accountId ? { ...entry, aiFolders: folders } : entry)),
    );
  }, []);

  const askRemoveAccount = useCallback(
    (target: Account) => {
      if (readOnlyBlocked()) return;
      setRemoveTarget(target);
    },
    [readOnlyBlocked],
  );

  const cancelRemoveAccount = useCallback(() => setRemoveTarget(null), []);

  const confirmRemoveAccount = useCallback(() => {
    if (readOnlyBlocked()) return;
    const target = removeTarget;
    setRemoveTarget(null);
    if (!target) return;
    mailApi
      .deleteAccount(target.id)
      .then(async () => {
        clearListCache();
        bodyCacheRef.current.clear();
        setAccounts((current) => current.filter((entry) => entry.id !== target.id));
        notify(`Compte « ${target.label} » retiré`);
        setOpenMail(null);
        closeCompose();
        const remaining = accounts.filter((entry) => entry.id !== target.id);
        const nextAccount =
          account && account !== ALL_ACCOUNTS && account !== target.id
            ? account
            : remaining.length > 1
              ? ALL_ACCOUNTS
              : (remaining[0]?.id ?? "");
        setFolderState(nextAccount === ALL_ACCOUNTS ? "unified" : "inbox");
        setFolderPath(null);
        await bootstrap();
      })
      .catch((error: unknown) => {
        setRemoveTarget(target);
        notify(errorText(error));
      });
  }, [account, accounts, bootstrap, closeCompose, notify, readOnlyBlocked, removeTarget]);

  /** Rejoue le consentement OAuth2 (flux appareil pour Microsoft, Authorization Code sinon). */
  const reconnectAccount = useCallback(
    async (target: Pick<Account, "id" | "label">) => {
      if (readOnlyBlocked()) return;
      const apiAccount = accounts.find((entry) => entry.id === target.id);
      if (isMicrosoftAccount(apiAccount)) {
        const run = ++reauthRunRef.current;
        try {
          const started = await mailApi.oauthDeviceReconnect(target.id);
          if (reauthRunRef.current !== run) return;
          const expiresAt = Date.now() + started.expires_in * 1000;
          setReauthAlert({
            accountId: target.id,
            label: target.label,
            email: apiAccount?.email ?? "",
            deviceCode: {
              userCode: started.user_code,
              verificationUri: started.verification_uri,
              expiresAt,
            },
          });
          openExternal(started.verification_uri);
          const intervalMs = Math.max(1000, started.interval * 1000);
          for (;;) {
            await new Promise((resolve) => setTimeout(resolve, intervalMs));
            if (reauthRunRef.current !== run) return;
            if (Date.now() > expiresAt) {
              setReauthAlert(null);
              notify(`Code expiré · relance la reconnexion de « ${target.label} »`);
              return;
            }
            const status = await mailApi.oauthDevicePoll(started.session);
            if (reauthRunRef.current !== run) return;
            if (status.status === "pending") continue;
            if (status.status === "done") {
              dismissReauthAlert();
              notify(`Compte « ${target.label} » reconnecté`);
              await bootstrap();
              return;
            }
            setReauthAlert(null);
            notify(status.error?.trim() || `Reconnexion de « ${target.label} » interrompue`);
            return;
          }
        } catch (error: unknown) {
          if (reauthRunRef.current !== run) return;
          setReauthAlert(null);
          notify(errorText(error));
        }
        return;
      }

      const tab = isTauriShell() ? null : window.open("", "_blank");
      try {
        const started = await mailApi.oauthReconnect(target.id);
        if (tab) {
          tab.location.replace(started.auth_url);
        } else {
          openExternal(started.auth_url);
        }
        const outcome = await waitForOAuthSession(started.session);
        if (outcome.status === "done") {
          dismissReauthAlert();
          notify(`Compte « ${target.label} » reconnecté`);
          await bootstrap();
          return;
        }
        tab?.close();
        notify(outcome.error ?? `Reconnexion de « ${target.label} » interrompue`);
      } catch (error: unknown) {
        tab?.close();
        notify(errorText(error));
      }
    },
    [bootstrap, dismissReauthAlert, accounts, notify, readOnlyBlocked],
  );

  /** Supprime un dossier personnalisé (serveur d'abord, puis cache local). */
  const deleteFolder = useCallback(
    async (path: string, label: string, accountId?: string) => {
      if (readOnlyBlocked()) return false;
      if (mode !== "api") return false;
      const ids = accountId
        ? [accountId]
        : account === ALL_ACCOUNTS
          ? mailAccounts.map((entry) => entry.id)
          : account
            ? [account]
            : [];
      const scope = folderTargets(folderRecords, ids, "other", path);
      if (scope.length === 0) {
        notify(`Dossier « ${label} » introuvable sur ce compte.`);
        return false;
      }
      let failure: string | null = null;
      for (const target of scope) {
        try {
          await mailApi.deleteFolder(target.accountId, target.path);
        } catch (error) {
          failure = errorText(error);
          break;
        }
      }
      try {
        const { folders: records } = await loadMailbox();
        setFolderRecords(records);
        if (folder === "other" && folderPath === path) setFolder("inbox", null);
      } catch (error) {
        failure = failure ?? errorText(error);
      }
      setRevision((value) => value + 1);
      notify(
        failure === null
          ? `Dossier « ${label} » supprimé`
          : `Dossier « ${label} » non supprimé · ${failure}`,
      );
      return failure === null;
    },
    [account, folder, folderPath, folderRecords, mailAccounts, mode, notify, readOnlyBlocked, setFolder],
  );

  /** Masque un dossier localement sans toucher au serveur. */
  const hideFolder = useCallback(
    (path: string) => {
      if (readOnlyBlocked()) return;
      if (mode !== "api" || !account || account === ALL_ACCOUNTS) return;
      prefs.setFolderHidden(account, path, true);
      if (folder === "other" && folderPath === path) setFolder("inbox", null);
    },
    [prefs, account, folder, folderPath, mode, readOnlyBlocked, setFolder],
  );

  const unhideFolder = useCallback(
    (path: string) => {
      if (readOnlyBlocked()) return;
      if (mode !== "api" || !account || account === ALL_ACCOUNTS) return;
      prefs.setFolderHidden(account, path, false);
    },
    [prefs, account, mode, readOnlyBlocked],
  );

  /** Ordre d'affichage des dossiers : local à l'appareil, rien ne part au serveur. */
  const setFolderOrder = useCallback(
    (paths: string[]) => {
      if (readOnlyBlocked()) return;
      if (mode !== "api" || !account || account === ALL_ACCOUNTS) return;
      prefs.setFolderOrder(account, paths);
    },
    [prefs, account, mode, readOnlyBlocked],
  );

  const {
    suggestions, summary, summaryLoading, summaryMails, receptionMails, refreshSummary,
    proposeSummaryAction, proposeSummaryEvent, analyse, runAnalyse, closeAnalyse, acceptAnalyseTask,
    acceptAnalyseEvent, addSuggestion, dismissSuggestion,
  } = useMailIntelligence({
    mode, phase, account, accountById, aiSourceMails, mails, folderRecords, events, decisionState,
    notify, readOnlyBlocked,
  });

  const openMailId = openMail?.id ?? null;
  const openMailThreadId = openMail?.threadId ?? null;
  const openMailAccount = openMail?.source?.accountId ?? null;
  const openMailFolderPath = openMail?.source?.folderPath ?? null;
  const openMailGeneration = openMail?.source?.uidValidity;
  useEffect(() => {
    setFullThread(null);
    if (mode !== "api" || phase !== "ready" || offlineAt !== null || !openMailId || !openMailThreadId || !openMailAccount) return;
    let cancelled = false;
    threadMails(openMailAccount, openMailThreadId, folderRecords)
      .then((mails) => {
        if (cancelled) return;
        const local = new Map(liveMails.current.map((entry) => [entry.id, entry]));
        const merged = mails.map((entry) => {
          const known = local.get(entry.id);
          return known && sameMessage(known, entry) ? known : entry;
        });
        const unreadSameFolder = !demoReadOnly && openMailFolderPath
          ? merged.filter(
              (entry) => entry.unread && entry.source?.folderPath === openMailFolderPath &&
                entry.source.uidValidity === openMailGeneration,
            )
          : [];
        if (unreadSameFolder.length > 0) {
          const readIds = new Set(unreadSameFolder.map((entry) => entry.id));
          setFullThread(
            merged.map((entry) => (readIds.has(entry.id) ? { ...entry, unread: false } : entry)),
          );
          dispatchUnreadChange(unreadSameFolder, false);
        } else {
          setFullThread(merged);
        }
      })
      .catch(() => {
        if (!cancelled) setFullThread(null);
      });
    return () => {
      cancelled = true;
    };
  }, [dispatchUnreadChange, folderRecords, mode, offlineAt, phase, openMailAccount, openMailFolderPath, openMailGeneration, openMailId, openMailThreadId, revision]);

  const visibleMails = useMemo(() => {
    if (mode !== "demo") return mails;
    const allowed = new Set(mailAccounts.map((entry) => entry.id));
    return mails.filter((entry) => allowed.has(entry.account));
  }, [mailAccounts, mails, mode]);

  const resolvedOpenMail = useMemo(() => {
    if (!openMail) return null;
    const listed = visibleMails.find((entry) => sameMessage(entry, openMail));
    if (!listed) return openMail;
    if (listed.bodyFetched || !openMail.bodyFetched || listed.pgp === "encrypted" || openMail.pgp === "encrypted") {
      return listed;
    }
    return { ...listed, body: openMail.body, html: openMail.html, bodyFetched: true };
  }, [visibleMails, openMail]);
  const openThread = useMemo(() => {
    if (!resolvedOpenMail) return undefined;
    const enriched = fullThread ? threadOf(fullThread, resolvedOpenMail) : undefined;
    const thread = enriched ?? threadOf(visibleMails, resolvedOpenMail);
    if (!thread) return undefined;
    /* Le fil rafraîchi arrive dans l'ordre chronologique : le message ouvert
       reste celui qu'on affiche, la réponse envoyée passe dans les antérieurs. */
    const opened = thread.messages.find((message) => message.id === resolvedOpenMail.id);
    if (!opened) return thread;
    const primary = resolvedOpenMail.bodyFetched ? resolvedOpenMail : opened;
    if (primary === thread.primary) return thread;
    return { ...thread, primary, messages: thread.messages.map((entry) => entry === opened ? primary : entry) };
  }, [fullThread, visibleMails, resolvedOpenMail]);

  const value = useMemo<MailStoreValue>(
    () => ({
      mails: visibleMails,
      account,
      accountById,
      accounts,
      mailAccounts,
      folder,
      folderPath,
      folderOptions,
      folderRecords,
      folderStructure,
      mode,
      readOnly: demoReadOnly,
      phase,
      backendError,
      threadsLoading,
      offlineAt,
      pages,
      hasMore,
      syncing,
      folderStats,
      accountUnread,
      connectOpen,
      removeTarget,
      tasks,
      suggestions,
      summary,
      summaryLoading,
      summaryMails,
      receptionMails,
      refreshSummary,
      proposeSummaryAction,
      proposeSummaryEvent,
      analyse,
      runAnalyse,
      closeAnalyse,
      acceptAnalyseTask,
      acceptAnalyseEvent,
      events,
      selectedDate,
      openMail: resolvedOpenMail,
      messageOpenSeq,
      openThread,
      bodyFetching,
      fetchBody,
      notices,
      composeOpen,
      composeDraft,
      composeTitle,
      composeDetached,
      composeSending,
      composeSendError,
      composeForwardLoadingIds,
      composeForwardScanning,
      cancelForwardAttachment,
      draftSource,
      setAccount,
      setFolder,
      loadMore,
      setTasks,
      setEvents,
      setSelectedDate,
      setComposeDraft,
      setComposeTitle,
      notify,
      dismissNotice,
      toggleStar,
      mailAction,
      bulkMailAction,
      moveToInbox,
      moveToFolder,
      restoreMail,
      emptyTrash,
      addSuggestion,
      dismissSuggestion,
      openMessage,
      closeMessage,
      startBlankDraft,
      resumeDraft,
      openComposer,
      resumeCompose,
      minimizeCompose,
      closeCompose,
      detachCompose,
      dockCompose,
      detachClosed,
      replyTo,
      setReplyTarget,
      forwardMail,
      openReplyWithBody,
      sendDraft,
      saveToDrafts,
      retryBackend,
      refreshMailbox: bootstrap,
      refreshInbox,
      openNotificationTarget,
      useDemo,
      syncFolder,
      syncFolderAt,
      searchMails,
      loadMoreSearch,
      searchHasMore,
      openConnect,
      closeConnect,
      createAccount,
      renameAccount,
      updateAccountPassword,
      applyAiFolders,
      askRemoveAccount,
      cancelRemoveAccount,
      confirmRemoveAccount,
      deleteFolder,
      hiddenFolderOptions,
      hideFolder,
      unhideFolder,
      folderOrder,
      setFolderOrder,
      decisions,
      isDecisionReady,
      triagePendingKeys,
      inboxActive,
      setInboxActive,
      trustSender,
      trustDomain,
      totpAlert,
      dismissTotpAlert,
      reauthAlert,
      dismissReauthAlert,
      reconnectAccount,
      triageMails,
    }),
    [
      visibleMails,
      account,
      accountById,
      accounts,
      mailAccounts,
      folder,
      folderPath,
      folderOptions,
      folderRecords,
      folderStructure,
      mode,
      phase,
      backendError,
      threadsLoading,
      offlineAt,
      pages,
      hasMore,
      syncing,
      folderStats,
      accountUnread,
      connectOpen,
      removeTarget,
      tasks,
      suggestions,
      summary,
      summaryLoading,
      summaryMails,
      receptionMails,
      refreshSummary,
      proposeSummaryAction,
      proposeSummaryEvent,
      analyse,
      runAnalyse,
      closeAnalyse,
      acceptAnalyseTask,
      acceptAnalyseEvent,
      events,
      selectedDate,
      resolvedOpenMail,
      messageOpenSeq,
      openThread,
      bodyFetching,
      fetchBody,
      notices,
      composeOpen,
      composeDraft,
      composeTitle,
      composeDetached,
      composeSending,
      composeSendError,
      composeForwardLoadingIds,
      composeForwardScanning,
      cancelForwardAttachment,
      draftSource,
      setAccount,
      setFolder,
      loadMore,
      notify,
      dismissNotice,
      toggleStar,
      mailAction,
      bulkMailAction,
      moveToInbox,
      moveToFolder,
      restoreMail,
      emptyTrash,
      addSuggestion,
      dismissSuggestion,
      openMessage,
      closeMessage,
      startBlankDraft,
      resumeDraft,
      openComposer,
      resumeCompose,
      minimizeCompose,
      closeCompose,
      detachCompose,
      dockCompose,
      detachClosed,
      replyTo,
      setReplyTarget,
      forwardMail,
      openReplyWithBody,
      sendDraft,
      saveToDrafts,
      retryBackend,
      useDemo,
      syncFolder,
      syncFolderAt,
      searchMails,
      loadMoreSearch,
      searchHasMore,
      openConnect,
      closeConnect,
      createAccount,
      renameAccount,
      updateAccountPassword,
      applyAiFolders,
      askRemoveAccount,
      cancelRemoveAccount,
      confirmRemoveAccount,
      deleteFolder,
      hiddenFolderOptions,
      hideFolder,
      unhideFolder,
      folderOrder,
      setFolderOrder,
      decisions,
      isDecisionReady,
      triagePendingKeys,
      inboxActive,
      setInboxActive,
      trustSender,
      trustDomain,
      totpAlert,
      dismissTotpAlert,
      reauthAlert,
      dismissReauthAlert,
      reconnectAccount,
      triageMails,
      bootstrap,
      refreshInbox,
      openNotificationTarget,
    ],
  );

  const { serverConfig } = decisionState;
  const advice = useMemo(() => aliasAdvice(serverConfig && { mails: visibleMails, decisions, config: serverConfig }),
    [visibleMails, decisions, serverConfig]);
  return (
    <MailStoreContext.Provider value={value}>
      <AliasDecisionContext.Provider value={advice}>{children}</AliasDecisionContext.Provider>
    </MailStoreContext.Provider>
  );
}

export function useMailStore() {
  const context = useContext(MailStoreContext);
  if (!context) throw new Error("useMailStore must be used inside <MailStoreProvider>");
  return context;
}
