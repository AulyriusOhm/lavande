import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ComposeDraft, DraftAttachment } from "@/lib/draft";
import {
  MAX_ATTACHMENT_BYTES,
  attachmentsSize,
  base64Size,
  baseDraft,
  emptyDraft,
  firstRecipient,
  formatBytes,
  insertAt,
  mimeOf,
  persistedDraft,
  readBase64,
  retargetDraft,
} from "@/lib/draft";
import {
  clearForwardAttachmentCache,
  extractForwardAttachments,
  loadForwardAttachment,
  mergeForwardAttachments,
} from "@/lib/forward-attachments";
import { buildQuotedHtml, htmlToText, splitQuotedBody, textToHtml } from "@/lib/rich-text";
import { notifyNewMail, notifyTotpCode, setUnreadBadge } from "@/lib/notify";
import { NOTICE_EVENT, isTauriShell, openExternal } from "@/lib/open-external";
import type { NoticeData } from "@/components/ui/notice";
import { ACCOUNTS, ALL_ACCOUNTS } from "@/lib/accounts";
import type { Account } from "@/lib/accounts";
import { MAILS, UNIFIED_FOLDERS, folderLabel, mailMatches, normalize } from "@/lib/mail";
import type { FolderId, Mail, MailSource } from "@/lib/mail";
import { hasCriteria, mergeCriteria, parseSearchQuery } from "@/lib/search-query";
import type { SearchCriteria, SearchFilter } from "@/lib/search-query";
import { threadOf, threadsInFolder } from "@/lib/threads";
import type { Thread } from "@/lib/threads";
import { poolMap } from "@/lib/utils";
import type { MailSuggestion, Task, TaskState } from "@/lib/tasks";
import { dueToneFor, formatDueDate, isoToday, sortTasks } from "@/lib/tasks";
import {
  currentPeriod,
  generateSummary,
  readSummaryCache,
  recentMails,
  summaryScope,
  summarySignature,
  suggestEvents,
  suggestTasks,
  writeSummaryCache,
} from "@/lib/summary";
import type { SummaryEvent, SummaryMailInput, SummaryRef, SummaryResult, SummaryTask } from "@/lib/summary";
import { analyseMail } from "@/lib/analyse";
import type { AnalyseResult, AnalyseTask } from "@/lib/analyse";
import { sentSamples, styleProfile, threadConversation } from "@/lib/assist";
import { EMPTY_LLM, llmReady } from "@/lib/llm";
import { llmDescription } from "@/lib/description-llm";
import { TODAY_ISO } from "@/lib/calendar";
import type { CalendarEvent } from "@/lib/calendar";
import { calendarAccountId, useCalendarDefinitions } from "@/lib/calendars";
import {
  ALL_ENVIRONMENTS,
  accountInEnvironment,
  calendarInEnvironment,
  shouldNotifyAccountInEnvironment,
  soleEnvironmentOfAccount,
  suggestionInEnvironment,
  taskInEnvironment,
} from "@/lib/environments";
import {
  activeMergedFolder,
  activeSignature,
  isFolderHidden,
  notificationsForAccount,
  perimeterOf,
  resolvePgp,
  usePrefs,
} from "@/lib/prefs";
import { suggestionsInWindow, usePlanning } from "@/lib/planning-store";
import { allTeamMembers, teamContextOf, teamPromptBlock } from "@/lib/team";
import { decisionMailDocId, syncedDecisionDocs } from "@/lib/ai-sync";
import {
  decisionDomain,
  decisionReady,
  withoutSpamCategory,
  type MailDecision,
} from "@/lib/decision";
import { decisionDb, decisionMailKey } from "@/lib/decision-db";
import {
  DEMO_DECISIONS_ON,
  DEMO_EXTRA_MAILS,
  DEMO_TOTP_ALERT,
  buildDemoDecisions,
} from "@/lib/demo-decisions";
import {
  extractAuthLink,
  filterMailsForLlm,
  fromApiDecision,
  indexDecisions,
  normalizeTrustedDomain,
  normalizeTrustedSender,
  senderDomain,
  stableDecisionKey,
  toApiDecision,
  fromApiDecisionConfig,
  toApiDecisionConfig,
  triageDecisionFor,
  triageRecentMails,
} from "@/lib/triage";
import { ApiError, mailApi, errorText, waitForOAuthSession } from "@/lib/api";
import type { ApiMessage, LiveEvent } from "@/lib/api";
import type { NewAccount } from "@/lib/api";
import { isPendingRemoval, outboxGeneration, pendingFlagsOf, sendOrQueue, sourcePath, startOutbox, type OutboxJob } from "@/lib/outbox";
import { listCacheKey, readListCache, scheduleWriteListCache } from "@/lib/offline-cache";
import { createRefreshGate } from "@/lib/mailbox-refresh";
import { useMailboxRecovery } from "@/lib/use-mailbox-recovery";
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
  READ_ONLY_NOTICE,
  accountDecrypts,
  buildFolderRecordIndex,
  demoReadOnly,
  folderOptions as optionsOf,
  folderOptionsForAll,
  folderPathOf,
  folderTargets,
  loadMailbox,
  mailMode,
  messageToMail,
  PREVIEW_PENDING,
  RECEPTION_ROLES,
  sendInputOf,
  setAccountDecryptPolicy,
  syncNotice,
  threadMails,
  threadToMails,
  toAccount,
} from "@/lib/mail-backend";
import type { FolderOption, FolderRecord, MailMode } from "@/lib/mail-backend";
import {
  isComposeWindow,
  loadPersistedCompose,
  openComposeBus,
  persistCompose,
} from "@/lib/compose-bus";
import type { ComposeBus, ComposeState } from "@/lib/compose-bus";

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

const PAGE_SIZE = 50;
const SUMMARY_TICK_MS = 5 * 60_000;
/** Mails décrits par le LLM par passage : la liste reste réactive. */
const LLM_DESCRIPTION_BATCH = 6;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** La borne de la route des aperçus, par dossier et par requête. */
const PREVIEW_BATCH = 50;

/** Ce qu'annonce une mutation que le réseau n'a pas pu transmettre. */
const OUTBOX_NOTICE = "En attente de synchronisation";

function mutationKey(mail: Mail): string {
  return `${mail.id}\u0000${mail.source?.uidValidity ?? ""}`;
}

function sameMessage(a: Mail, b: Mail): boolean {
  return a.id === b.id && a.source?.uidValidity === b.source?.uidValidity;
}

function withBody(entry: Mail, fetched: Mail): Mail {
  if (!sameMessage(entry, fetched)) return entry;
  const { folder, unread, starred, answered } = entry;
  return { ...fetched, folder, unread, starred, answered };
}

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

const NO_FOLDER_ORDER: string[] = [];

/** Heure lisible de la dernière synchro servie depuis le cache hors-ligne. */
function clockOf(at: number): string {
  return new Date(at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

/** Stockage du cache de résumé : absent (SSR, stockage bloqué) = pas de cache. */
function summaryStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Une tâche proposée par le résumé devient une suggestion EN ATTENTE, jamais une tâche. */
function summarySuggestion(task: SummaryTask, mail: Mail | undefined, period: string): MailSuggestion {
  const day = ISO_DAY.test(task.due) ? task.due : "";
  const suggestion: MailSuggestion = {
    id: `summary:${task.mailId ?? "sans-mail"}:${normalize(task.title)}`,
    mailId: task.mailId ?? "",
    account: mail?.account ?? "",
    ai: true,
    from: task.from || mail?.name || "Résumé",
    subject: mail?.subject ?? "",
    proposal: task.title,
    due: day ? formatDueDate(day) : "",
    dueTone: day ? dueToneFor(day) : "none",
    tone: mail?.tone ?? 0,
    description: day ? `${period} · échéance ${formatDueDate(day)}` : period,
  };
  if (task.assignee) suggestion.assignee = task.assignee;
  if (typeof mail?.timestamp === "number") suggestion.timestamp = mail.timestamp;
  return suggestion;
}

type DuplicateCandidate = { mailId: string; title: string; when: string };

const tokensOf = (value: string): string[] =>
  normalize(value)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1);

/** Même mail, même échéance et intitulé proche (égal, contenu ou >= 60 % de mots communs). */
function nearDuplicate(existing: DuplicateCandidate[], candidate: DuplicateCandidate): boolean {
  if (!candidate.mailId) return false;
  const title = normalize(candidate.title);
  if (!title) return false;
  const tokens = new Set(tokensOf(candidate.title));
  return existing.some((entry) => {
    if (entry.mailId !== candidate.mailId || entry.when !== candidate.when) return false;
    const other = normalize(entry.title);
    if (!other) return false;
    if (other === title || other.includes(title) || title.includes(other)) return true;
    const others = new Set(tokensOf(entry.title));
    if (tokens.size === 0 || others.size === 0) return false;
    const shared = [...tokens].filter((token) => others.has(token)).length;
    return shared / new Set([...tokens, ...others]).size >= 0.6;
  });
}

/** Mail auquel l'utilisateur a déjà répondu : plus rien à en tirer. */
const alreadyReplied = (mail: Mail | undefined): boolean => mail?.answered === true;

const AI_RUNS_KEY = "lavande.ai.runs.v1";
const AI_RUNS_MAX = 16;
type AiRunKind = "tasks" | "events";
type AiRuns = Record<AiRunKind, Record<string, number>>;

function numberMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [key, at] of Object.entries(value as Record<string, unknown>)) {
    if (typeof at === "number" && Number.isFinite(at)) out[key] = at;
  }
  return out;
}

/** Passages IA déjà payés sur ce poste : un remontage ne rappelle pas le modèle. */
function readAiRuns(): AiRuns {
  try {
    const raw = window.localStorage.getItem(AI_RUNS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return { tasks: {}, events: {} };
    const stored = parsed as Record<string, unknown>;
    return { tasks: numberMap(stored.tasks), events: numberMap(stored.events) };
  } catch {
    return { tasks: {}, events: {} };
  }
}

function aiRunDone(kind: AiRunKind, runKey: string): boolean {
  return readAiRuns()[kind][runKey] !== undefined;
}

function markAiRun(kind: AiRunKind, runKey: string): void {
  try {
    const runs = readAiRuns();
    const entries = { ...runs[kind], [runKey]: Date.now() };
    const keys = Object.keys(entries);
    if (keys.length > AI_RUNS_MAX) {
      keys
        .sort((left, right) => entries[left] - entries[right])
        .slice(0, keys.length - AI_RUNS_MAX)
        .forEach((key) => delete entries[key]);
    }
    window.localStorage.setItem(AI_RUNS_KEY, JSON.stringify({ ...runs, [kind]: entries }));
  } catch {
    // stockage plein ou indisponible : la mémoire de session suffit
  }
}

/** Un rendez-vous extrait devient une suggestion d'AGENDA en attente, jamais un événement. */
function eventSuggestion(event: SummaryEvent, mail: Mail | undefined, label: string): MailSuggestion {
  const day = ISO_DAY.test(event.date) ? event.date : "";
  const hours = event.start ? (event.end ? `${event.start}–${event.end}` : event.start) : "";
  const when = [day ? formatDueDate(day) : "", hours].filter(Boolean).join(" ");
  const suggestion: MailSuggestion = {
    id: `event:${event.mailId ?? "sans-mail"}:${event.date}:${normalize(event.title)}`,
    kind: "event",
    mailId: event.mailId ?? "",
    account: mail?.account ?? "",
    ai: true,
    from: event.from || mail?.name || "Résumé",
    subject: mail?.subject ?? "",
    proposal: event.title,
    due: day ? formatDueDate(day) : "",
    dueTone: day ? dueToneFor(day) : "none",
    tone: mail?.tone ?? 0,
    description: [label, when, event.location].filter(Boolean).join(" · "),
    date: event.date,
    start: event.start,
    end: event.end,
  };
  if (event.location) suggestion.location = event.location;
  if (typeof mail?.timestamp === "number") suggestion.timestamp = mail.timestamp;
  return suggestion;
}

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

/** Une page de recherche par compte : le démon plafonne à 200. */
const SEARCH_PAGE = 50;

/** Tri global des résultats, tous comptes confondus, dédoublonnés par messageId. */
function orderSearchResults(mails: Mail[]): Mail[] {
  const seen = new Set<string>();
  return mails
    .filter((mail) => {
      const key = mail.messageId ?? mail.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
}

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
  const { tasks: allTasks, suggestions: storedSuggestions, setTasks, events: allEvents, setEvents } = planning;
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
  /** Mails des dossiers analysés par l'IA : lus pour eux-mêmes, hors du dossier consulté. */
  const [aiSourceMails, setAiSourceMails] = useState<Mail[]>([]);
  const [account, setAccountState] = useState<string>(() => (mode === "demo" ? ALL_ACCOUNTS : ""));
  const [folder, setFolderState] = useState<FolderId>(() => (mode === "demo" ? "unified" : "inbox"));
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [threadsLoading, setThreadsLoading] = useState(false);
  /** Dernière synchro servie depuis le cache de lecture (`null` : liste venue du serveur). */
  const [offlineAt, setOfflineAt] = useState<number | null>(null);
  /** UIDs d'aperçu déjà demandés au démon : jamais deux fois le même. */
  const previewAttempts = useRef(new Set<string>());
  const [pages, setPages] = useState(1);
  const loadedPage = useRef<{ key: string; pages: number } | null>(null);
  const lastCacheKeyRef = useRef<string | null>(null);
  const bodyCacheRef = useRef<Map<string, Mail>>(new Map());
  const [hasMore, setHasMore] = useState(false);
  const [pendingSyncs, setPendingSyncs] = useState(0);
  const syncing = pendingSyncs > 0;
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
  const [searchResults, setSearchResults] = useState<Mail[]>([]);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const searchResultsRef = useRef<Mail[]>([]);
  /** Jeton de la recherche courante : une réponse antérieure ne s'affiche pas. */
  const searchSeq = useRef(0);
  const searchCriteria = useRef<SearchCriteria | null>(null);
  const searchOffset = useRef(0);
  const [notices, setNotices] = useState<NoticeData[]>([]);
  const [composeOpen, setComposeOpen] = useState(false);
  const [persistedCompose] = useState(loadPersistedCompose);
  const [composeDraft, setComposeDraftState] = useState<ComposeDraft | null>(
    persistedCompose?.draft ?? null,
  );
  const [composeTitle, setComposeTitle] = useState(persistedCompose?.title ?? "Nouveau message");
  const [composeDetached, setComposeDetached] = useState(false);
  const [composeSending, setComposeSending] = useState(false);
  const [composeSendError, setComposeSendError] = useState<string | null>(null);
  const [composeForwardLoadingIds, setComposeForwardLoadingIds] = useState<string[]>([]);
  const [composeForwardScanning, setComposeForwardScanning] = useState(false);
  const forwardRunRef = useRef(0);
  const dismissedForwardIdsRef = useRef(new Set<string>());
  const [draftSource, setDraftSource] = useState<MailSource | null>(
    persistedCompose?.draftSource ?? null,
  );
  const resumedDraftId = useRef<string | null>(null);
  const [summary, setSummary] = useState<SummaryResult | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const summaryRun = useRef<string | null>(null);
  const summaryRunning = useRef(false);
  const [decisions, setDecisions] = useState<Record<string, MailDecision>>(() =>
    mode === "demo" && DEMO_DECISIONS_ON ? buildDemoDecisions() : {},
  );
  const decisionsRef = useRef(decisions);
  decisionsRef.current = decisions;
  const [daemonDecisionReady, setDaemonDecisionReady] = useState(false);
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
  const decisionIndex = useMemo(() => indexDecisions(decisions), [decisions]);
  const decisionPrefsRef = useRef(prefs.decision);
  decisionPrefsRef.current = prefs.decision;
  const autoTriagedKeys = useRef(new Set<string>());
  const llmDescribedKeys = useRef(new Set<string>());
  const importedSyncKeys = useRef(new Set<string>());
  const [triagePendingKeys, setTriagePendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [analyse, setAnalyse] = useState<MailAnalyse | null>(null);
  const analyseRun = useRef<string | null>(null);
  const analyseRunning = useRef(false);
  const taskRun = useRef<string | null>(null);
  const taskRunning = useRef(false);
  const eventRun = useRef<string | null>(null);
  const eventRunning = useRef(false);
  // Empêche un GET /threads ou SSE de réafficher un mail dont la suppression est en vol ou en outbox.
  const inFlightRemovalsRef = useRef<Map<string, number>>(new Map());
  const mutationEpochRef = useRef(0);
  const removedAtEpochRef = useRef<Map<string, number>>(new Map());
  // Empêche un GET /threads ou cache antérieur d'écraser un changement de drapeau encore en vol.
  type FlagPatch = { unread?: boolean; starred?: boolean };
  const inFlightFlagsRef = useRef<Map<string, { count: number; patch: FlagPatch }>>(new Map());
  const flagsAtEpochRef = useRef<Map<string, { epoch: number; patch: FlagPatch }>>(new Map());

  const beginRemoval = useCallback((ids: Iterable<string>) => {
    const epoch = ++mutationEpochRef.current;
    for (const id of ids) {
      inFlightRemovalsRef.current.set(id, (inFlightRemovalsRef.current.get(id) ?? 0) + 1);
      removedAtEpochRef.current.set(id, epoch);
    }
  }, []);

  const endRemoval = useCallback((ids: Iterable<string>) => {
    const epoch = ++mutationEpochRef.current;
    for (const id of ids) {
      const next = (inFlightRemovalsRef.current.get(id) ?? 0) - 1;
      if (next <= 0) inFlightRemovalsRef.current.delete(id);
      else inFlightRemovalsRef.current.set(id, next);
      removedAtEpochRef.current.set(id, epoch);
    }
  }, []);

  const beginFlag = useCallback((ids: Iterable<string>, patch: FlagPatch) => {
    const epoch = ++mutationEpochRef.current;
    for (const id of ids) {
      const current = inFlightFlagsRef.current.get(id);
      const merged: FlagPatch = { ...(current?.patch ?? {}), ...patch };
      inFlightFlagsRef.current.set(id, { count: (current?.count ?? 0) + 1, patch: merged });
      const prevEpoch = flagsAtEpochRef.current.get(id);
      flagsAtEpochRef.current.set(id, {
        epoch,
        patch: { ...(prevEpoch?.patch ?? {}), ...patch },
      });
    }
  }, []);

  const endFlag = useCallback((ids: Iterable<string>) => {
    const epoch = ++mutationEpochRef.current;
    for (const id of ids) {
      const current = inFlightFlagsRef.current.get(id);
      if (current) {
        if (current.count <= 1) inFlightFlagsRef.current.delete(id);
        else inFlightFlagsRef.current.set(id, { ...current, count: current.count - 1 });
      }
      const prevEpoch = flagsAtEpochRef.current.get(id);
      if (prevEpoch) {
        flagsAtEpochRef.current.set(id, { epoch, patch: prevEpoch.patch });
      }
    }
  }, []);

  const filterPendingRemovals = useCallback((list: Mail[], fetchEpoch: number): Mail[] => {
    const out: Mail[] = [];
    for (const mail of list) {
      const key = mutationKey(mail);
      if (inFlightRemovalsRef.current.has(key)) continue;
      const removedAt = removedAtEpochRef.current.get(key);
      if (removedAt !== undefined && removedAt > fetchEpoch) continue;
      if (
        mail.source &&
        isPendingRemoval(mail.source.accountId, mail.source.folderPath, mail.source.uid, mail.source.uidValidity)
      ) {
        continue;
      }
      let next = mail;
      const queued = mail.source
        ? pendingFlagsOf(mail.source.accountId, mail.source.folderPath, mail.source.uid, mail.source.uidValidity)
        : null;
      if (queued && (next.unread !== queued.unread || next.starred !== queued.starred)) {
        next = { ...next, unread: queued.unread, starred: queued.starred };
      }
      const recent = flagsAtEpochRef.current.get(key);
      if (recent && recent.epoch > fetchEpoch) {
        const u = recent.patch.unread ?? next.unread;
        const s = recent.patch.starred ?? next.starred;
        if (u !== next.unread || s !== next.starred) {
          next = { ...next, unread: u, starred: s };
        }
      }
      const inFlight = inFlightFlagsRef.current.get(key);
      if (inFlight) {
        const u = inFlight.patch.unread ?? next.unread;
        const s = inFlight.patch.starred ?? next.starred;
        if (u !== next.unread || s !== next.starred) {
          next = { ...next, unread: u, starred: s };
        }
      }
      out.push(next);
    }
    return out;
  }, []);
  const composeBus = useRef<ComposeBus | null>(null);
  const composeStateRef = useRef<ComposeState>({ draft: null, title: "Nouveau message", detached: false });
  const lastPostedCompose = useRef("");
  const sendDraftRef = useRef<(draft: ComposeDraft) => void>(() => {});
  const composeSendingRef = useRef(false);
  const resumeDraftRef = useRef<(mail: Mail) => void>(() => {});
  const advanceOpenMailRef = useRef<(removed: Mail) => void>(() => {});
  const advanceOpenMail = useCallback((removed: Mail) => advanceOpenMailRef.current(removed), []);
  const noticeId = useRef(0);

  const setComposeDraft = useCallback((value: ComposeDraft | null) => {
    setComposeDraftState((previous) => {
      if (!value) {
        dismissedForwardIdsRef.current.clear();
        return null;
      }
      const prevIds = new Set(
        (previous?.attachments ?? [])
          .map((file) => file.sourceId)
          .filter((id): id is string => Boolean(id)),
      );
      const nextIds = new Set(
        (value.attachments ?? [])
          .map((file) => file.sourceId)
          .filter((id): id is string => Boolean(id)),
      );
      for (const id of prevIds) {
        if (!nextIds.has(id)) dismissedForwardIdsRef.current.add(id);
      }
      for (const id of nextIds) {
        dismissedForwardIdsRef.current.delete(id);
      }
      return value;
    });
    setComposeSendError(null);
  }, []);

  const resetForwardState = useCallback(() => {
    forwardRunRef.current += 1;
    dismissedForwardIdsRef.current.clear();
    clearForwardAttachmentCache();
    setComposeForwardLoadingIds([]);
    setComposeForwardScanning(false);
  }, []);

  const cancelForwardAttachment = useCallback((sourceId: string) => {
    dismissedForwardIdsRef.current.add(sourceId);
    setComposeForwardLoadingIds((current) => current.filter((id) => id !== sourceId));
  }, []);

  const notify = useCallback((message: string, option?: { label: string; run: () => void } | "brief") => {
    const action = option === "brief" ? undefined : option;
    setNotices((current) => {
      const existingIndex = current.findIndex(
        (item) => item.message === message && item.actionLabel === action?.label,
      );
      if (existingIndex !== -1) {
        const existing = current[existingIndex];
        const next = [...current];
        next[existingIndex] = {
          ...existing,
          count: (existing.count ?? 1) + 1,
          onAction: action?.run ?? existing.onAction,
        };
        return next;
      }
      noticeId.current += 1;
      const entry: NoticeData = {
        id: noticeId.current,
        message,
        brief: option === "brief",
        actionLabel: action?.label,
        onAction: action?.run,
      };
      if (current.length >= 3) {
        return [...current.slice(current.length - 2), entry];
      }
      return [...current, entry];
    });
  }, []);

  const dismissNotice = useCallback(() => setNotices((current) => current.slice(1)), []);

  /** Démo vitrine : la mutation est refusée et l'utilisateur est prévenu. */
  const readOnlyBlocked = useCallback(() => {
    if (!demoReadOnly) return false;
    notify(READ_ONLY_NOTICE);
    return true;
  }, [notify]);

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

  const bootstrap = useCallback(async () => {
    setPhase("loading");
    setBackendError(null);
    try {
      const { accounts: loaded, folders: records } = await loadMailbox();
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
      setBackendError(error);
      setPhase("offline");
    }
  }, []);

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
      if (requestListRefresh()) void refreshAccounts();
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

  // Un lien confié au navigateur système peut échouer côté coquille : l'erreur
  // remonte en notice au lieu de disparaître dans la console de la webview.
  useEffect(() => {
    const onNotice = (event: Event) => notify(String((event as CustomEvent).detail));
    window.addEventListener(NOTICE_EVENT, onNotice);
    return () => window.removeEventListener(NOTICE_EVENT, onNotice);
  }, [notify]);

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

  const mergeDecisions = useCallback((items: MailDecision[]) => {
    if (items.length === 0) return;
    const spamEnabled = decisionPrefsRef.current.spamEnabled;
    const rspamdEnabled = Boolean(decisionPrefsRef.current.rspamdEnabled);
    const incoming = items.map((item) => withoutSpamCategory(item, spamEnabled, rspamdEnabled));
    setDecisions((current) => {
      let changed = false;
      const next = { ...current };
      for (const item of incoming) {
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

  // Couper la catégorisation spam en session doit neutraliser les décisions
  // déjà en mémoire, pas seulement les prochaines : sans cela les badges Spam
  // et le filtre pub resteraient affichés jusqu'au rechargement.
  useEffect(() => {
    if (prefs.decision.spamEnabled) return;
    setDecisions((current) => {
      let changed = false;
      const next = { ...current };
      for (const [key, item] of Object.entries(next)) {
        const normalized = withoutSpamCategory(item, false, Boolean(prefs.decision.rspamdEnabled));
        if (normalized !== item) {
          next[key] = normalized;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [prefs.decision.spamEnabled]);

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
    let cancelled = false;
    void mailApi
      .decisionConfig()
      .then((cfg) => {
        if (!cancelled && cfg && typeof cfg.ready === "boolean") {
          setDaemonDecisionReady(cfg.ready);
        }
      })
      .catch(() => {});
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
                if (notice.should_notify === false) continue;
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
                notices.length === 0 &&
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

  const useDemo = useCallback(() => {
    setMode("demo");
    setAccounts(ACCOUNTS);
    setFolderRecords([]);
    setMails(MAILS);
    setAccountState(ALL_ACCOUNTS);
    setFolderState("unified");
    setFolderPath(null);
    setOpenMail(null);
    setPages(1);
    setHasMore(false);
    setPhase("ready");
    setBackendError(null);
    setConnectOpen(false);
    setRemoveTarget(null);
  }, []);

  const targets = useMemo(() => {
    if (mode !== "api") return [];
    const loaded = folderTargets(
      folderRecords,
      account === ALL_ACCOUNTS
        ? mailAccounts.map((entry) => entry.id)
        : account
          ? [account]
          : [],
      folder,
      folderPath ?? undefined,
      prefs.mergedFolders,
    );
    return folder === "unified"
      ? loaded.filter((target) => !isFolderHidden(prefs.hiddenFolders, target.accountId, target.path))
      : loaded;
  }, [mode, folderRecords, account, mailAccounts, folder, folderPath, prefs.hiddenFolders, prefs.mergedFolders]);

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
    if (mode !== "api" || phase !== "ready" || isComposeWindow()) {
      finishListRefresh(false);
      return;
    }
    if (targets.length === 0) {
      setMails([]);
      setHasMore(false);
      finishListRefresh(true);
      return;
    }
    let cancelled = false;
    let succeeded = false;
    const fetchEpoch = mutationEpochRef.current;
    const previewRuns: { keys: string[]; done: boolean }[] = [];
    setThreadsLoading(true);
    const cacheKey = listCacheKey(
      prefs.environments.enabled ? `${activeEnvId}:${account}` : account,
      folder,
      folderPath,
    );
    // La clé « tous les comptes » reste la même quand un compte est désactivé.
    const readScopedCache = () => {
      const cached = readListCache(cacheKey);
      if (!cached) return null;
      const allowed = new Set(targets.map(({ accountId, path }) => `${accountId}\u0000${path}`));
      const mails = cached.mails.filter(({ source }) => {
        if (!source) return false;
        const path = `${source.accountId}\u0000${source.folderPath}`;
        const generation = folderRecordIndex.get(path)?.uidValidity;
        return allowed.has(path) && (!generation || source.uidValidity === generation);
      });
      if (mails.length === 0) return null;
      return { at: cached.at, mails: filterPendingRemovals(mails, fetchEpoch) };
    };
    const listKey = JSON.stringify([cacheKey, targets]);
    const key = `${revision}:${listKey}`;
    const previous = loadedPage.current;
    const append = previous?.key === key && previous.pages + 1 === pages;
    if (!append && lastCacheKeyRef.current !== listKey) {
      lastCacheKeyRef.current = listKey;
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
        if (cancelled) return;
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
          const cached = readScopedCache();
          setMails(cached?.mails ?? []);
          setHasMore(false);
          setOfflineAt(cached?.at ?? null);
          notify(cached ? `Hors-ligne · dernière synchro ${clockOf(cached.at)}` : errorText(failed.reason));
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
        // Nettoie les entrées expirées de removedAtEpochRef / flagsAtEpochRef une fois un chargement
        // postérieur terminé.
        for (const [id, epoch] of removedAtEpochRef.current) {
          if (epoch <= fetchEpoch && !inFlightRemovalsRef.current.has(id)) {
            removedAtEpochRef.current.delete(id);
          }
        }
        for (const [id, entry] of flagsAtEpochRef.current) {
          if (entry.epoch <= fetchEpoch && !inFlightFlagsRef.current.has(id)) {
            flagsAtEpochRef.current.delete(id);
          }
        }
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
  }, [mode, phase, targets, pages, account, folder, folderPath, folderRecords, folderRecordIndex, revision, notify, filterPendingRemovals, finishListRefresh]);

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

  // Auto-sync à la première visite d'un dossier (uniquement réception en boîte unifiée).
  const autoSyncedRef = useRef<Set<string>>(new Set());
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
  }, [mailsInPerimeter, mailSyncOn, mode, phase, targets, folder, folderRecords]);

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

  const scope = JSON.stringify([account, folder, folderPath]);
  const [scopeKey, setScopeKey] = useState(scope);
  if (scope !== scopeKey) {
    setScopeKey(scope);
    setPages(1);
    setHasMore(false);
  }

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

  const loadMore = useCallback(() => {
    if (!hasMore || threadsLoading) return;
    setPages(pages + 1);
  }, [hasMore, threadsLoading, pages]);

  // Un fil encore ouvert relancerait automatiquement le marquage lu refusé.
  const closeStaleThread = useCallback((jobs: OutboxJob[]) => {
    setOpenMail((current) => {
      const source = current?.source;
      if (!source) return current;
      const stale = jobs.some((job) => job.accountId === source.accountId &&
        job.payload.uidvalidity === source.uidValidity && sourcePath(job) === source.folderPath);
      return stale ? null : current;
    });
  }, []);

  /** Rejeu des mutations en outbox : rafraîchit liste et compteurs sans écraser l'UI optimiste. */
  useEffect(() => {
    if (mode !== "api") return;
    return startOutbox(
      (job, outcome) => {
        if (outcome === "stale") closeStaleThread([job]);
        if (outcome !== "sent") notify("Une action en attente n’a pas pu être appliquée. Vérifie le dossier.");
        setRevision((value) => value + 1);
      },
      () => notify("Certaines anciennes actions en attente ont été annulées. Vérifie tes dossiers avant de les refaire."),
    );
  }, [closeStaleThread, mode, notify]);

  /** Mutation optimiste : un refus réseau met l'opération en outbox sans annuler l'UI. */
  const flagWrites = useRef(new Map<string, Promise<unknown>>());
  /** Sérialise les écritures de drapeaux (simples et groupées) d'un même dossier. */
  const serializedWrite = useCallback(
    <T,>(generation: number, job: OutboxJob, send: () => Promise<T>): Promise<T> => {
      const key = JSON.stringify([generation, job.accountId, sourcePath(job), job.payload.uidvalidity]);
      const writes = flagWrites.current;
      const previous = writes.get(key);
      const pending = previous ? previous.catch(() => undefined).then(send) : send();
      if (job.kind !== "flags" && job.kind !== "bulkFlags") return pending;
      writes.set(key, pending);
      const cleanup = () => {
        if (writes.get(key) === pending) writes.delete(key);
      };
      void pending.then(cleanup, cleanup);
      return pending;
    },
    [],
  );
  const commitAll = useCallback(
    async (jobs: OutboxJob[], onSent?: () => void, onSettled?: () => void) => {
      const generation = outboxGeneration();
      const results = await Promise.all(
        jobs.map((job) => serializedWrite(generation, job, () => sendOrQueue(job, generation))),
      );
      onSettled?.();
      if (generation !== outboxGeneration()) return false;
      if (results.includes("stale")) {
        closeStaleThread(jobs.filter((_, index) => results[index] === "stale"));
        notify("Le dossier a changé. Actualise-le avant de refaire l’action.");
        setRevision((value) => value + 1);
        return false;
      }
      if (results.includes("queued")) {
        notify(OUTBOX_NOTICE);
        return false;
      }
      onSent?.();
      return true;
    },
    [closeStaleThread, notify, serializedWrite],
  );

  const commit = useCallback(
    (job: OutboxJob, onSent?: () => void, onSettled?: () => void) => {
      void commitAll([job], onSent, onSettled);
    },
    [commitAll],
  );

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
      setSearchResults((current) => current.map(flag));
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
    [adjustCounts, beginFlag, commitAll, endFlag, mode],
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
      setSearchResults((current) => current.map(toggle));
      setOpenMail((current) => current && toggle(current));
      setFullThread((current) => current?.map(toggle) ?? null);
      const cached = bodyCacheRef.current.get(mail.id);
      if (cached) bodyCacheRef.current.set(mail.id, toggle(cached));
      if (mode !== "api") return;
      flagsFor(mail, { unread: mail.unread, starred: !mail.starred });
    },
    [flagsFor, fullThread, mails, mode, openMail, readOnlyBlocked, searchResults],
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

  const addSuggestion = useCallback(
    (suggestion: MailSuggestion) => {
      if (readOnlyBlocked()) return;
      const envId =
        soleEnvironmentOfAccount(prefs.environments, suggestion.account) ??
        (prefs.environments.enabled && activeEnvId !== ALL_ENVIRONMENTS ? activeEnvId : undefined);
      planning.addSuggestion(suggestion, envId);
      notify("Tâche ajoutée à la planification", {
        label: "Annuler",
        run: () => planning.unpromote(suggestion),
      });
    },
    [activeEnvId, notify, planning, prefs.environments, readOnlyBlocked],
  );

  const dismissSuggestion = useCallback(
    (suggestion: MailSuggestion) => {
      if (readOnlyBlocked()) return;
      planning.dismissSuggestion(suggestion);
      notify("Suggestion masquée");
    },
    [notify, planning, readOnlyBlocked],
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
      setBodyFetching(mail.id);
      mailApi
        .message(source.accountId, source.folderPath, source.uid)
        .then((message) => {
          const fetched = messageToMail(message, folderRecords, folderRecordIndex);
          if (!sameMessage(mail, fetched)) {
            notify("Le dossier a changé. Actualise-le avant de rouvrir le message.");
            return;
          }
          if (fetched.bodyFetched && fetched.pgp !== "encrypted") {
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
        .catch((error: unknown) => notify(`Corps du message indisponible · ${errorText(error)}`))
        .finally(() => setBodyFetching((current) => (current === mail.id ? null : current)));
    },
    [folderRecordIndex, folderRecords, mode, notify, pgpPrefs],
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
      const rejected = (error: unknown): boolean => {
        if (!error || typeof error !== "object") return false;
        const { status, kind } = error as { status?: unknown; kind?: unknown };
        return (
          status === 401 ||
          status === 403 ||
          kind === "auth" ||
          kind === "oauth" ||
          kind === "oauth_revoked"
        );
      };
      const attempt = async <T,>(load: () => Promise<T>): Promise<T | undefined> => {
        if (!allowed()) return;
        try {
          const value = await load();
          if (allowed()) return value;
        } catch (error) {
          denied = rejected(error);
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
        if (syncedPath) autoSyncedRef.current.add(`${accountId}:${syncedPath}`);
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
    [closeMessage, openMessage, refreshInbox, requestListRefresh, setAccount, setFolder],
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
        setSearchResults((current) => current.map(flag));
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
    [adjustCounts, beginFlag, beginRemoval, commitAll, endFlag, endRemoval, folderRecords, mode, notify, readOnlyBlocked, sameFolderThreadMails],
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

  /** Reprise remplacée ou abandonnée : plus rien à supprimer côté serveur. */
  const resetDraftSource = useCallback(() => {
    resumedDraftId.current = null;
    setDraftSource(null);
  }, []);

  /** Supprime l'ancien brouillon serveur uniquement après réenregistrement ou envoi. */
  const forgetDraftSource = useCallback(
    (source: MailSource | null) => {
      const demoId = resumedDraftId.current;
      resumedDraftId.current = null;
      setDraftSource(null);
      if (demoId) setMails((current) => current.filter((entry) => entry.id !== demoId));
      if (!source) return;
      if (!source.uidValidity) {
        notify("Ancien brouillon conservé : l’identité du dossier n’est pas connue.");
        return;
      }
      mailApi
        .deleteMessage(source.accountId, { folder_path: source.folderPath, uidvalidity: source.uidValidity, uid: source.uid })
        .catch((error: unknown) => notify(`Ancien brouillon conservé · ${errorText(error)}`));
    },
    [notify],
  );

  const minimizeCompose = useCallback(() => setComposeOpen(false), []);

  const closeCompose = useCallback(() => {
    setComposeOpen(false);
    setComposeDraft(null);
    resetDraftSource();
    resetForwardState();
  }, [resetDraftSource, resetForwardState, setComposeDraft]);

  /** Reprise d'un brouillon : signature déjà présente (`includeSignature: false`). */
  const resumeDraft = useCallback(
    (mail: Mail) => {
      if (readOnlyBlocked()) return;
      const open = (draft: ComposeDraft, source: MailSource | null) => {
        resetForwardState();
        resumedDraftId.current = source ? null : mail.id;
        setDraftSource(source);
        setComposeDraft(draft);
        setComposeTitle("Brouillon");
        setComposeOpen(true);
        if (composeDetached) composeBus.current?.post({ kind: "focus" });
        notify("Brouillon repris");
      };

      const start = () => {
        const source = mode === "api" ? mail.source : undefined;
        if (!source) {
          const pgp = resolvePgp(pgpPrefs, mail.account);
          const attachments = (mail.attachments ?? []).flatMap((file) =>
            file.data
              ? [
                  {
                    filename: file.name,
                    mime: file.mime || mimeOf(file.name),
                    data_base64: file.data,
                    size: base64Size(file.data),
                  },
                ]
              : [],
          );
          open(
            {
              ...baseDraft(mail.account, pgp.encrypt, pgp.sign, mail.threadId),
              to: mail.to ?? "",
              subject: mail.subject === "(sans objet)" ? "" : mail.subject,
              body: mail.body.join("\n"),
              includeSignature: false,
              attachments: attachments.length ? attachments : undefined,
            },
            null,
          );
          return;
        }

        void (async () => {
          try {
            const message = await mailApi.message(source.accountId, source.folderPath, source.uid);
            if (message.uidvalidity !== source.uidValidity) {
              notify("Le dossier a changé. Actualise-le avant de reprendre ce brouillon.");
              return;
            }
            const pgp = resolvePgp(pgpPrefs, source.accountId);
            const full = message.body_html ?? textToHtml(message.body_text ?? "");
            const { body, quoted } = splitQuotedBody(full);
            const attachments: DraftAttachment[] = [];
            for (const [index, file] of message.attachments.entries()) {
              if (file.inline) continue;
              if (file.size > MAX_ATTACHMENT_BYTES) {
                notify(
                  `« ${file.filename} » non reprise · ${formatBytes(MAX_ATTACHMENT_BYTES)} maximum par fichier.`,
                );
                continue;
              }
              try {
                const blob = await mailApi.attachment(
                  source.accountId,
                  source.folderPath,
                  source.uid,
                  index,
                );
                attachments.push({
                  filename: file.filename,
                  mime: file.mime || mimeOf(file.filename),
                  data_base64: await readBase64(blob),
                  size: file.size,
                });
              } catch (error) {
                notify(`« ${file.filename} » non reprise · ${errorText(error)}`);
              }
            }
            open(
              {
                ...baseDraft(source.accountId, pgp.encrypt, pgp.sign, message.thread_id),
                to: message.to.map((address) => address.email).join(", "),
                cc: message.cc.map((address) => address.email).join(", "),
                subject: message.subject === "(sans objet)" ? "" : message.subject,
                body,
                ...(quoted ? { quoted } : {}),
                includeSignature: false,
                attachments: attachments.length ? attachments : undefined,
                inReplyTo: message.in_reply_to ?? undefined,
                references: message.references,
              },
              source,
            );
          } catch (error) {
            notify(`Brouillon non repris · ${errorText(error)}`);
          }
        })();
      };

      if (composeDraft && !emptyDraft(composeDraft)) {
        notify("Abandonner le brouillon actuel ?", { label: "Abandonner", run: start });
        return;
      }
      start();
    },
    [composeDetached, composeDraft, mode, notify, pgpPrefs, readOnlyBlocked],
  );
  resumeDraftRef.current = resumeDraft;

  const saveToDrafts = useCallback(
    async (draft: ComposeDraft): Promise<boolean> => {
      if (readOnlyBlocked()) return false;
      const source = draftSource;
      if (mode !== "api") {
        forgetDraftSource(null);
        notify("Brouillon enregistré (démo)");
        return true;
      }
      try {
        await mailApi.saveDraft(draft.account, sendInputOf(draft));
        if (source) forgetDraftSource(source);
        notify("Brouillon enregistré");
        setRevision((value) => value + 1);
        return true;
      } catch (error) {
        notify(`Brouillon non enregistré · ${errorText(error)}`);
        return false;
      }
    },
    [draftSource, forgetDraftSource, mode, notify, readOnlyBlocked],
  );

  const detachCompose = useCallback(() => {
    setComposeDetached(true);
    setComposeOpen(false);
  }, []);

  const dockCompose = useCallback(() => {
    setComposeDetached(false);
    setComposeOpen(true);
  }, []);

  const detachClosed = useCallback(() => setComposeDetached(false), []);

  useEffect(() => {
    if (isComposeWindow()) return;
    const bus = openComposeBus((message) => {
      switch (message.kind) {
        case "hello":
          composeBus.current?.post({ kind: "state", state: composeStateRef.current });
          break;
        case "edit":
          if (!composeStateRef.current.draft) break;
          setComposeDraft(message.draft);
          if (message.title) setComposeTitle(message.title);
          break;
        case "send":
          if (composeStateRef.current.draft) sendDraftRef.current(message.draft);
          else composeBus.current?.post({ kind: "send-failed", message: "Brouillon absent de la fenêtre principale" });
          break;
        case "closed":
          setComposeDetached(false);
          if (message.discard) {
            setComposeOpen(false);
            setComposeDraft(null);
            setDraftSource(null);
          }
          break;
        case "dock":
          setComposeDetached(false);
          setComposeOpen(true);
          break;
      }
    });
    composeBus.current = bus;
    return () => {
      bus?.close();
      composeBus.current = null;
    };
  }, []);

  useEffect(() => {
    if (isComposeWindow()) return;
    const state: ComposeState = {
      draft: composeDraft,
      title: composeTitle,
      detached: composeDetached,
      draftSource,
    };
    composeStateRef.current = state;
    persistCompose(
      composeDraft ? persistedDraft(composeDraft) : null,
      composeTitle,
      composeDraft ? draftSource : null,
    );
    const json = JSON.stringify(state);
    if (json !== lastPostedCompose.current) {
      lastPostedCompose.current = json;
      composeBus.current?.post({ kind: "state", state });
    }
  }, [composeDraft, composeTitle, composeDetached, draftSource]);

  const blankDraft = useCallback(() => {
    const sender = account === ALL_ACCOUNTS || !account ? accounts[0]?.id ?? "" : account;
    const pgp = resolvePgp(pgpPrefs, sender);
    return baseDraft(sender, pgp.encrypt, pgp.sign);
  }, [account, accounts, pgpPrefs]);

  const startBlankDraft = useCallback(() => {
    if (readOnlyBlocked()) return;
    resetForwardState();
    setComposeDraft(blankDraft());
    setComposeTitle("Nouveau message");
    setComposeOpen(true);
    resetDraftSource();
  }, [blankDraft, readOnlyBlocked, resetDraftSource, resetForwardState, setComposeDraft]);

  const openComposer = useCallback(() => {
    if (readOnlyBlocked()) return;
    if (composeDetached) {
      composeBus.current?.post({ kind: "focus" });
      if (!composeDraft || emptyDraft(composeDraft)) startBlankDraft();
      return;
    }
    if (composeOpen) return;
    if (composeDraft && !emptyDraft(composeDraft)) {
      notify("Abandonner le brouillon actuel ?", { label: "Abandonner", run: startBlankDraft });
      return;
    }
    startBlankDraft();
  }, [composeDetached, composeDraft, composeOpen, notify, readOnlyBlocked, startBlankDraft]);

  const resumeCompose = useCallback(() => {
    if (readOnlyBlocked()) return;
    setComposeOpen(true);
  }, [readOnlyBlocked]);

  const replyTo = useCallback(
    (mail: Mail, all = false, body?: string) => {
      if (readOnlyBlocked()) return;
      const start = () => {
        resetDraftSource();
        resetForwardState();
        const pgp = resolvePgp(pgpPrefs, mail.account);
        setComposeDraft({
          ...retargetDraft(
            baseDraft(mail.account, pgp.encrypt, pgp.sign),
            mail,
            all,
            accountById(mail.account)?.email,
          ),
          body: body ? textToHtml(body) : "",
        });
        setComposeTitle(all ? "Répondre à tous" : "Répondre");
        setComposeOpen(true);
        if (composeDetached) composeBus.current?.post({ kind: "focus" });
      };
      if (composeDraft && !emptyDraft(composeDraft)) {
        notify("Abandonner le brouillon actuel ?", { label: "Abandonner", run: start });
        return;
      }
      start();
    },
    [accountById, composeDetached, composeDraft, notify, pgpPrefs, readOnlyBlocked, resetDraftSource],
  );

  /** Change la cible de réponse d'un brouillon en conservant corps, PJ et compte. */
  const setReplyTarget = useCallback(
    (mail: Mail, all = false) => {
      if (readOnlyBlocked()) return;
      const current = composeDraft;
      if (!current) {
        replyTo(mail, all);
        return;
      }
      const account = current.account || mail.account;
      setComposeDraft(retargetDraft(current, mail, all, accountById(account)?.email));
      setComposeTitle(all ? "Répondre à tous" : "Répondre");
      setComposeOpen(true);
      if (composeDetached) composeBus.current?.post({ kind: "focus" });
    },
    [accountById, composeDetached, composeDraft, readOnlyBlocked, replyTo],
  );

  /** Réponse pré-remplie par l'IA : sauvegarde d'abord un éventuel brouillon non vide. */
  const openReplyWithBody = useCallback(
    (mail: Mail, body: string, all = false) => {
      if (readOnlyBlocked()) return;
      const start = () => {
        resetDraftSource();
        resetForwardState();
        const pgp = resolvePgp(pgpPrefs, mail.account);
        setComposeDraft({
          ...retargetDraft(
            baseDraft(mail.account, pgp.encrypt, pgp.sign),
            mail,
            all,
            accountById(mail.account)?.email,
          ),
          body: body ? textToHtml(body) : "",
        });
        setComposeTitle(all ? "Répondre à tous" : "Répondre");
        setComposeOpen(true);
        if (composeDetached) composeBus.current?.post({ kind: "focus" });
      };

      if (!composeDraft || emptyDraft(composeDraft)) {
        start();
        return;
      }

      const previous = composeDraft;
      const previousSource = draftSource;
      if (mode !== "api") {
        forgetDraftSource(null);
        start();
        notify("Brouillon précédent enregistré dans Brouillons (démo)");
        return;
      }

      const targetAccount = previous.account || accounts[0]?.id || mail.account;
      void (async () => {
        try {
          await mailApi.saveDraft(targetAccount, sendInputOf(previous));
          if (previousSource) forgetDraftSource(previousSource);
          setRevision((value) => value + 1);
          start();
          notify("Brouillon précédent enregistré dans Brouillons");
        } catch (error) {
          notify(`Brouillon précédent non enregistré · ${errorText(error)}`, {
            label: "Remplacer quand même",
            run: start,
          });
        }
      })();
    },
    [
      accountById,
      accounts,
      composeDetached,
      composeDraft,
      draftSource,
      forgetDraftSource,
      mode,
      notify,
      pgpPrefs,
      readOnlyBlocked,
      resetDraftSource,
      resetForwardState,
      setComposeDraft,
    ],
  );

  const forwardMail = useCallback(
    (mail: Mail) => {
      if (readOnlyBlocked()) return;
      const buildQuoted = (target: Mail) =>
        buildQuotedHtml(
          "Message transféré",
          textToHtml(
            `De : ${target.name} <${target.email}>\nDate : ${target.date ?? target.time}\nObjet : ${
              target.subject
            }\n\n${target.body.join("\n")}`,
          ),
        );

      const start = () => {
        resetDraftSource();
        resetForwardState();
        const run = forwardRunRef.current;
        const pgp = resolvePgp(pgpPrefs, mail.account);
        const knownThread = mail.threadId
          ? [
              ...(fullThread ?? []),
              ...mails.filter(
                (entry) => entry.account === mail.account && entry.threadId === mail.threadId,
              ),
            ]
          : [];
        const initialCandidates = extractForwardAttachments(mail, knownThread);

        if (mode !== "api" || !mail.source) {
          const initialAttachments: DraftAttachment[] = [];
          let totalBytes = 0;
          for (const item of initialCandidates) {
            if (!item.fromTarget) continue;
            if (item.size > MAX_ATTACHMENT_BYTES || totalBytes + item.size > MAX_ATTACHMENT_BYTES) {
              notify(`« ${item.filename} » non jointe · ${formatBytes(MAX_ATTACHMENT_BYTES)} maximum.`);
              continue;
            }
            initialAttachments.push({
              filename: item.filename,
              mime: item.mime,
              data_base64: item.data_base64 ?? "",
              size: item.size,
              sourceId: item.id,
            });
            totalBytes += item.size;
          }
          setComposeDraft({
            ...baseDraft(mail.account, pgp.encrypt, pgp.sign),
            subject: /^tr\s*:/i.test(mail.subject.trim()) ? mail.subject : `Tr: ${mail.subject}`,
            body: "",
            quoted: buildQuoted(mail),
            ...(initialAttachments.length ? { attachments: initialAttachments } : {}),
            ...(initialCandidates.length ? { forwardAttachments: initialCandidates } : {}),
          });
          setComposeTitle("Transférer");
          setComposeOpen(true);
          if (composeDetached) composeBus.current?.post({ kind: "focus" });
          return;
        }

        const initialTargetIds = initialCandidates
          .filter((item) => item.fromTarget)
          .map((item) => item.id);
        setComposeDraft({
          ...baseDraft(mail.account, pgp.encrypt, pgp.sign),
          subject: /^tr\s*:/i.test(mail.subject.trim()) ? mail.subject : `Tr: ${mail.subject}`,
          body: "",
          quoted: buildQuoted(mail),
          ...(initialCandidates.length ? { forwardAttachments: initialCandidates } : {}),
        });
        setComposeTitle("Transférer");
        setComposeOpen(true);
        if (composeDetached) composeBus.current?.post({ kind: "focus" });
        if (initialTargetIds.length) setComposeForwardLoadingIds(initialTargetIds);
        setComposeForwardScanning(true);

        const source = mail.source;
        void (async () => {
          try {
            let resolvedTarget = mail;
            if (
              !mail.bodyFetched &&
              !(mail.pgp === "encrypted" && !accountDecrypts(mail.account))
            ) {
              try {
                const fetched = await mailApi.message(
                  source.accountId,
                  source.folderPath,
                  source.uid,
                );
                if (forwardRunRef.current !== run) return;
                resolvedTarget = messageToMail(fetched, folderRecords);
                if (mail.body.length === 0 && resolvedTarget.body.length > 0) {
                  const refreshedQuoted = buildQuoted(resolvedTarget);
                  setComposeDraftState((current) =>
                    current ? { ...current, quoted: refreshedQuoted } : current,
                  );
                }
              } catch {
                // Corps indisponible : on continue avec les métadonnées déjà chargées.
              }
            }

            const targetCandidates = extractForwardAttachments(resolvedTarget, knownThread);
            if (forwardRunRef.current !== run) return;
            if (targetCandidates.length > 0) {
              setComposeDraftState((current) =>
                current
                  ? {
                      ...current,
                      forwardAttachments: mergeForwardAttachments(
                        current.forwardAttachments,
                        targetCandidates,
                      ),
                    }
                  : current,
              );
            }

            const toAutoAttach = targetCandidates.filter(
              (item) => item.fromTarget && !dismissedForwardIdsRef.current.has(item.id),
            );
            setComposeForwardLoadingIds(toAutoAttach.map((item) => item.id));

            for (const item of toAutoAttach) {
              if (forwardRunRef.current !== run) return;
              if (dismissedForwardIdsRef.current.has(item.id)) {
                setComposeForwardLoadingIds((current) => current.filter((id) => id !== item.id));
                continue;
              }
              try {
                const loaded = await loadForwardAttachment(item);
                if (forwardRunRef.current !== run) return;
                if (dismissedForwardIdsRef.current.has(item.id)) continue;
                let exceeded = false;
                setComposeDraftState((current) => {
                  if (!current) return current;
                  const existing = current.attachments ?? [];
                  if (existing.some((file) => file.sourceId === item.id)) return current;
                  if (attachmentsSize(existing) + loaded.size > MAX_ATTACHMENT_BYTES) {
                    exceeded = true;
                    return current;
                  }
                  return { ...current, attachments: [...existing, loaded] };
                });
                if (exceeded) {
                  notify(
                    `« ${item.filename} » non jointe · ${formatBytes(MAX_ATTACHMENT_BYTES)} au total maximum.`,
                  );
                }
              } catch (error) {
                if (forwardRunRef.current !== run) return;
                notify(`« ${item.filename} » non jointe · ${errorText(error)}`);
              } finally {
                if (forwardRunRef.current === run) {
                  setComposeForwardLoadingIds((current) => current.filter((id) => id !== item.id));
                }
              }
            }

            if (resolvedTarget.source && resolvedTarget.threadId) {
              let threadMessages = knownThread;
              try {
                threadMessages = await threadMails(
                  resolvedTarget.source.accountId,
                  resolvedTarget.threadId,
                  folderRecords,
                );
              } catch {
                // Repli sur les messages déjà chargés en mémoire.
              }
              if (forwardRunRef.current !== run) return;

              const unfetchedPrevious = threadMessages
                .filter((entry) => {
                  if (!entry.source || entry.bodyFetched) return false;
                  if (entry.id === resolvedTarget.id) return false;
                  if (entry.folder === "drafts") return false;
                  if (entry.pgp === "encrypted" && !accountDecrypts(entry.account)) return false;
                  if (
                    resolvedTarget.timestamp !== undefined &&
                    entry.timestamp !== undefined &&
                    entry.timestamp > resolvedTarget.timestamp
                  ) {
                    return false;
                  }
                  return true;
                })
                .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
                .slice(0, 10);

              if (unfetchedPrevious.length > 0) {
                const fetched = await poolMap(unfetchedPrevious, 2, async (entry) => {
                  try {
                    const full = await mailApi.message(
                      entry.source!.accountId,
                      entry.source!.folderPath,
                      entry.source!.uid,
                    );
                    return messageToMail(full, folderRecords);
                  } catch {
                    return entry;
                  }
                });
                if (forwardRunRef.current !== run) return;
                const byId = new Map(fetched.map((entry) => [entry.id, entry]));
                threadMessages = threadMessages.map((entry) => byId.get(entry.id) ?? entry);
              }

              const allCandidates = extractForwardAttachments(resolvedTarget, threadMessages);
              if (forwardRunRef.current !== run) return;
              if (allCandidates.length > 0) {
                setComposeDraftState((current) =>
                  current
                    ? {
                        ...current,
                        forwardAttachments: mergeForwardAttachments(
                          current.forwardAttachments,
                          allCandidates,
                        ),
                      }
                    : current,
                );
              }
            }
          } finally {
            if (forwardRunRef.current === run) {
              setComposeForwardScanning(false);
              setComposeForwardLoadingIds([]);
            }
          }
        })();
      };
      if (composeDraft && !emptyDraft(composeDraft)) {
        notify("Abandonner le brouillon actuel ?", { label: "Abandonner", run: start });
        return;
      }
      start();
    },
    [
      composeDetached,
      composeDraft,
      folderRecords,
      fullThread,
      mails,
      mode,
      notify,
      pgpPrefs,
      readOnlyBlocked,
      resetDraftSource,
      resetForwardState,
      setComposeDraft,
    ],
  );

  const sendDraft = useCallback(
    (draft: ComposeDraft) => {
      if (readOnlyBlocked() || composeSendingRef.current) return;
      const source = draftSource;
      if (mode === "api") {
        composeSendingRef.current = true;
        setComposeSending(true);
        setComposeSendError(null);
        mailApi
          .send(draft.account, sendInputOf(draft, activeSignature(prefs.signatures, draft.account)))
          .then(() => {
            composeSendingRef.current = false;
            setComposeSending(false);
            setComposeOpen(false);
            setComposeDraft(null);
            resetForwardState();
            if (source) forgetDraftSource(source);
            haptic("success");
            notify("Message envoyé");
            setRevision((value) => value + 1);
            composeBus.current?.post({ kind: "sent" });
          })
          .catch((error: unknown) => {
            const message = `Envoi impossible · ${errorText(error)}`;
            composeSendingRef.current = false;
            setComposeSending(false);
            setComposeSendError(message);
            haptic("error");
            notify(message);
            composeBus.current?.post({ kind: "send-failed", message });
          });
        return;
      }

      const sender = accounts.find((entry) => entry.id === draft.account) ?? accounts[0];
      if (!sender) return;
      const now = new Date();
      const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      const body = htmlToText(draft.body).split("\n").filter((line) => line.trim() !== "");
      const preview = body.find((line) => line.trim() !== "---" && !line.startsWith(">")) ?? "";
      const mail: Mail = {
        id: `sent-${now.getTime()}`,
        account: sender.id,
        folder: "sent",
        threadId: draft.threadId,
        name: sender.label,
        email: sender.email,
        subject: draft.subject.trim() || "(sans objet)",
        to: firstRecipient([draft.to, draft.cc, draft.cci].filter(Boolean).join(",")) || undefined,
        preview,
        body,
        time,
        date: `${new Intl.DateTimeFormat("fr-FR", {
          weekday: "long",
          day: "numeric",
          month: "long",
          year: "numeric",
        }).format(now)} · ${time}`,
        unread: false,
        starred: false,
        pgp: draft.pgpEncrypt ? "encrypted" : draft.pgpSign ? "signed" : "none",
        attachments: draft.attachments?.map((file) => ({
          name: file.filename,
          size: formatBytes(file.size),
          mime: file.mime,
        })),
        tone: sender.tone,
      };
      setMails((current) => [mail, ...current]);
      setComposeOpen(false);
      setComposeDraft(null);
      resetForwardState();
      forgetDraftSource(null);
      haptic("success");
      notify("Message envoyé");
      composeBus.current?.post({ kind: "sent" });
    },
    [
      accounts,
      draftSource,
      forgetDraftSource,
      mode,
      notify,
      prefs.signatures,
      readOnlyBlocked,
      setComposeDraft,
    ],
  );
  sendDraftRef.current = sendDraft;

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
    [notify],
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

  const openConnect = useCallback(() => {
    if (readOnlyBlocked()) return;
    setConnectOpen(true);
  }, [readOnlyBlocked]);
  const closeConnect = useCallback(() => setConnectOpen(false), []);

  const applySearchResults = useCallback((next: Mail[]) => {
    searchResultsRef.current = next;
    setSearchResults(next);
  }, []);

  const searchPage = useCallback(
    async (criteria: SearchCriteria, offset: number): Promise<{ mails: Mail[]; full: boolean }> => {
      const { text, ...filters } = criteria;
      const results = await Promise.allSettled(
        mailAccounts.map((entry) =>
          mailApi.search(entry.id, text ?? "", SEARCH_PAGE, { ...filters, offset }),
        ),
      );
      const mails: Mail[] = [];
      let full = false;

      results.forEach((result, index) => {
        if (result.status === "rejected") {
          const entry = mailAccounts[index];
          notify(`Recherche incomplète : le compte ${entry.label || entry.id} n'a pas répondu`);
          return;
        }
        if (result.value.length >= SEARCH_PAGE) full = true;
        mails.push(...result.value.map((message) => messageToMail(message, folderRecords)));
      });

      return { mails, full };
    },
    [folderRecords, mailAccounts, notify],
  );

  const searchMails = useCallback(
    async (input: string | SearchCriteria, filters: SearchFilter = {}): Promise<Mail[]> => {
      const criteria = mergeCriteria(
        typeof input === "string" ? parseSearchQuery(input) : input,
        filters,
      );
      searchSeq.current += 1;
      const seq = searchSeq.current;
      searchOffset.current = 0;
      searchCriteria.current = hasCriteria(criteria) ? criteria : null;

      if (!searchCriteria.current) {
        applySearchResults([]);
        setSearchHasMore(false);
        return [];
      }

      if (mode !== "api") {
        const visible = new Set(mailAccounts.map((entry) => entry.id));
        const found = MAILS.filter(
          (mail) => visible.has(mail.account) && mailMatches(mail, criteria),
        );
        setSearchHasMore(false);
        applySearchResults(orderSearchResults(found));
        return searchResultsRef.current;
      }

      const page = await searchPage(criteria, 0);
      if (seq !== searchSeq.current) return [];
      searchOffset.current = SEARCH_PAGE;
      setSearchHasMore(page.full);
      applySearchResults(orderSearchResults(page.mails));
      return searchResultsRef.current;
    },
    [applySearchResults, mailAccounts, mode, searchPage],
  );

  const loadMoreSearch = useCallback(async (): Promise<Mail[]> => {
    const criteria = searchCriteria.current;
    if (!criteria || mode !== "api") return searchResultsRef.current;
    const seq = searchSeq.current;
    const page = await searchPage(criteria, searchOffset.current);
    if (seq !== searchSeq.current) return searchResultsRef.current;
    searchOffset.current += SEARCH_PAGE;
    setSearchHasMore(page.full);
    applySearchResults(orderSearchResults([...searchResultsRef.current, ...page.mails]));
    return searchResultsRef.current;
  }, [applySearchResults, mode, searchPage]);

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
        notify(`Compte « ${target.label} » retiré`);
        setOpenMail(null);
        setComposeDraft(null);
        setComposeOpen(false);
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
  }, [account, accounts, bootstrap, mode, notify, readOnlyBlocked, removeTarget]);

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

  /**
   * Mails de la réception d'un compte : les dossiers analysés par l'IA en mode
   * API, la boîte de réception des fixtures en démo.
   */
  const receptionMails = useMemo(
    () => (mode === "api" ? aiSourceMails : mails.filter((mail) => mail.folder === "inbox")),
    [mode, aiSourceMails, mails],
  );

  const inboxIndex = useMemo(
    () => new Map(receptionMails.map((mail) => [mail.id, mail])),
    [receptionMails],
  );

  /** Mails réellement analysés par le résumé affiché : base de l'aperçu des pièces jointes. */
  const summaryMails = useMemo(() => {
    if (!summary || summary.mailIds.length === 0) return [];
    // La liste affichée prime : elle porte les drapeaux et pièces jointes à jour.
    const byId = new Map([...receptionMails, ...mails].map((mail) => [mail.id, mail]));
    return summary.mailIds.flatMap((id) => {
      const mail = byId.get(id);
      return mail ? [mail] : [];
    });
  }, [mails, receptionMails, summary]);

  /** Comptes coupés des suggestions : leurs mails ne sont ni analysés ni proposés. */
  const excludedAccounts = useMemo(
    () => new Set(prefs.aiTasks.excludedAccounts),
    [prefs.aiTasks.excludedAccounts],
  );

  const aiMails = useMemo(
    () =>
      excludedAccounts.size === 0
        ? receptionMails
        : receptionMails.filter((mail) => !excludedAccounts.has(mail.account)),
    [excludedAccounts, receptionMails],
  );

  /** Suggestions affichées : celles de la fenêtre, hors comptes exclus, environnement actif et mails déjà traités, sauf proposition explicite. */
  const suggestions = useMemo(() => {
    const visible = suggestionsInWindow(storedSuggestions, prefs.aiTasks.windowHours).filter(
      (suggestion) => suggestionInEnvironment(prefs.environments, activeEnvId, suggestion),
    );
    const kept =
      excludedAccounts.size === 0
        ? visible
        : visible.filter(
            (suggestion) => suggestion.explicit === true || !excludedAccounts.has(suggestion.account),
          );
    return kept.filter(
      (suggestion) => suggestion.explicit === true || !alreadyReplied(inboxIndex.get(suggestion.mailId)),
    );
  }, [activeEnvId, excludedAccounts, inboxIndex, prefs.aiTasks.windowHours, prefs.environments, storedSuggestions]);

  /** Entrée minimale du moteur : expéditeur, destinataires, objet, aperçu et horodatage. */
  const summaryInputs = useCallback(
    (list: Mail[]): SummaryMailInput[] =>
      list.flatMap((mail) => {
        if (typeof mail.timestamp !== "number") return [];
        const acct = accountById(mail.account);
        const shared = teamContextOf(prefs, mail.account).sharedMailbox === true;
        return [
          {
            id: mail.id,
            from: mail.name,
            email: mail.email,
            subject: mail.subject,
            snippet: mail.preview,
            timestamp: mail.timestamp,
            unread: mail.unread,
            ...(mail.messageId ? { messageId: mail.messageId } : {}),
            ...(mail.source ? { source: mail.source } : {}),
            ...(extractAuthLink(mail) ? { hasAuthLink: true } : {}),
            ...(mail.to ? { to: mail.to } : {}),
            ...(mail.cc ? { cc: mail.cc } : {}),
            ...(acct?.email ? { accountEmail: acct.email } : {}),
            ...(shared ? { sharedMailbox: true } : {}),
          },
        ];
      }),
    [accountById, prefs],
  );

  /** Dédup par mail + intitulé puis proximité d'intitulé à échéance égale. */
  const proposeTasks = useCallback(
    (proposed: SummaryTask[], byId: Map<string, Mail>, label: string): number => {
      const known = new Set([
        ...planning.suggestions.map((entry) => `${entry.mailId}:${normalize(entry.proposal)}`),
        ...planning.tasks.map((entry) => `${entry.mailId ?? ""}:${normalize(entry.title)}`),
      ]);
      const existing: DuplicateCandidate[] = [
        ...planning.suggestions.map((entry) => ({
          mailId: entry.mailId,
          title: entry.proposal,
          when: entry.due,
        })),
        ...planning.tasks.map((entry) => ({
          mailId: entry.mailId ?? "",
          title: entry.title,
          when: entry.due,
        })),
      ];
      let added = 0;
      for (const task of proposed) {
        const mail = task.mailId ? byId.get(task.mailId) : undefined;
        if (alreadyReplied(mail)) continue;
        const suggestion = summarySuggestion(task, mail, label);
        const key = `${suggestion.mailId}:${normalize(suggestion.proposal)}`;
        if (known.has(key)) continue;
        const candidate = { mailId: suggestion.mailId, title: suggestion.proposal, when: suggestion.due };
        if (nearDuplicate(existing, candidate)) continue;
        known.add(key);
        existing.push(candidate);
        if (planning.proposeSuggestion(suggestion)) added += 1;
      }
      return added;
    },
    [planning],
  );

  /** Une action du briefing : une suggestion à valider, passée par le même circuit de dédup. */
  const proposeSummaryAction = useCallback(
    (ref: SummaryRef): "added" | "existing" => {
      const mail = inboxIndex.get(ref.mailId);
      const added = proposeTasks(
        [
          {
            title: ref.reason.trim() || mail?.subject || "Action à traiter",
            due: ref.due && ref.due !== "aucune" ? ref.due : "aucune",
            from: mail?.name ?? "",
            mailId: ref.mailId,
          },
        ],
        inboxIndex,
        summary?.period.label ?? "Résumé",
      );
      return added > 0 ? "added" : "existing";
    },
    [inboxIndex, proposeTasks, summary?.period.label],
  );

  /** Contexte d'équipe fiable envoyé au modèle : la boîte visée, ou l'union des boîtes. */
  const teamContextFor = useCallback(
    (scope: string = ALL_ACCOUNTS): string => {
      const accounts = scope === ALL_ACCOUNTS ? Object.keys(prefs.teamContext) : [scope];
      return accounts
        .map((id) => teamPromptBlock(teamContextOf(prefs, id)))
        .filter(Boolean)
        .join("\n\n");
    },
    [prefs.teamContext],
  );


  const refreshSummary = useCallback(
    async (force = false) => {
      if (!prefs.summary.enabled) {
        setSummary(null);
        return;
      }
      if (summaryRunning.current) return;
      const now = new Date();
      const period = currentPeriod(prefs.summary, now);
      const scope = summaryScope(account && account !== ALL_ACCOUNTS ? account : null);
      const scoped =
        scope === ALL_ACCOUNTS
          ? receptionMails
          : receptionMails.filter((mail) => mail.account === scope);
      const inputs = summaryInputs(scoped);
      const decisionCount = Object.keys(decisions).length;
      const baseSig = summarySignature(inputs, prefs.summary);
      const signature = hasDecisionLayer ? `${baseSig}:d${decisionCount}` : `${baseSig}:no-dec`;
      const runKey = `${scope}:${period.id}:${signature}`;
      if (!force && summaryRun.current === runKey) return;
      if (!force && (hasDecisionLayer || mode === "demo")) {
        const cached = readSummaryCache(
          summaryStorage(),
          scope,
          period.id,
          mode === "demo" ? baseSig : signature,
        );
        if (cached) {
          summaryRun.current = runKey;
          setSummary(cached);
          return;
        }
      }
      summaryRunning.current = true;
      setSummaryLoading(true);
      try {
        const result = await generateSummary(
          mode === "demo" ? { ...prefs.summary, llmConsent: false } : prefs.summary,
          prefs.llm,
          inputs,
          now,
          undefined,
          teamContextFor(scope),
          {
            hybrid: true,
            decisionReady: mode === "demo" ? false : hasDecisionLayer,
            decisions: decisionIndex,
            thresholds: prefs.decision.thresholds,
            customCategories: prefs.decision.customCategories,
            trustedSenders: prefs.decision.trustedSenders,
            trustedDomains: prefs.decision.trustedDomains,
            llmCache: decisionDb(),
            force,
            onPartial: (partial) => setSummary(partial),
          },
        );
        setSummary(result);
        if (result.mailCount > 0) summaryRun.current = runKey;
        if ((result.source === "hybrid" || result.source === "llm") && hasDecisionLayer) {
          writeSummaryCache(summaryStorage(), scope, result.period.id, signature, result);
        }
        proposeTasks(
          result.tasks.filter((task) => {
            const mail = task.mailId ? inboxIndex.get(task.mailId) : undefined;
            return !mail || !excludedAccounts.has(mail.account);
          }),
          inboxIndex,
          result.period.label,
        );
      } catch (error) {
        notify(`Résumé indisponible · ${errorText(error)}`);
      } finally {
        summaryRunning.current = false;
        setSummaryLoading(false);
      }
    },
    [
      account,
      decisionIndex,
      decisions,
      excludedAccounts,
      hasDecisionLayer,
      inboxIndex,
      mode,
      notify,
      prefs.decision.customCategories,
      prefs.decision.thresholds,
      prefs.decision.trustedDomains,
      prefs.decision.trustedSenders,
      prefs.llm,
      prefs.summary,
      proposeTasks,
      receptionMails,
      summaryInputs,
      teamContextFor,
    ],
  );

  const refreshSummaryRef = useRef(refreshSummary);
  useEffect(() => {
    refreshSummaryRef.current = refreshSummary;
  }, [refreshSummary]);

  /** Dédup par mail + intitulé + jour puis proximité d'intitulé (suggestions et événements existants). */
  const proposeEvents = useCallback(
    (proposed: SummaryEvent[], byId: Map<string, Mail>, label: string, explicit = false): number => {
      const key = (mailId: string, title: string, date: string) => `${mailId}:${normalize(title)}:${date}`;
      const known = new Set([
        ...planning.suggestions.map((entry) => key(entry.mailId, entry.proposal, entry.date ?? "")),
        ...planning.events.map((entry) => key(entry.mailId ?? "", entry.title, entry.date)),
      ]);
      const existing: DuplicateCandidate[] = [
        ...planning.suggestions.map((entry) => ({
          mailId: entry.mailId,
          title: entry.proposal,
          when: entry.date ?? "",
        })),
        ...planning.events.map((entry) => ({
          mailId: entry.mailId ?? "",
          title: entry.title,
          when: entry.date,
        })),
      ];
      let added = 0;
      for (const event of proposed) {
        const mail = event.mailId ? byId.get(event.mailId) : undefined;
        if (!explicit && alreadyReplied(mail)) continue;
        const dedup = key(event.mailId ?? "", event.title, event.date);
        if (known.has(dedup)) {
          if (!explicit) continue;
          const match = planning.suggestions.find(
            (entry) =>
              entry.kind === "event" &&
              entry.mailId === (event.mailId ?? "") &&
              normalize(entry.proposal) === normalize(event.title) &&
              (entry.date ?? "") === event.date,
          );
          if (
            match !== undefined &&
            planning.proposeSuggestion({ ...match, timestamp: Date.now(), explicit: true }, true)
          ) {
            added += 1;
          }
          continue;
        }
        const candidate = { mailId: event.mailId ?? "", title: event.title, when: event.date };
        if (nearDuplicate(existing, candidate)) continue;
        known.add(dedup);
        existing.push(candidate);
        const suggestion = eventSuggestion(event, mail, label);
        if (explicit) {
          suggestion.timestamp = Date.now();
          suggestion.explicit = true;
        }
        if (planning.proposeSuggestion(suggestion)) added += 1;
      }
      return added;
    },
    [planning],
  );

  const proposeSummaryEvent = useCallback(
    (ref: SummaryRef): "added" | "existing" => {
      const mail = inboxIndex.get(ref.mailId);
      const date = ref.due && ISO_DAY.test(ref.due) ? ref.due : isoToday(0);
      const subject = mail?.subject?.trim() ?? "";
      const reason = ref.reason.trim();
      const title =
        subject || (reason && reason !== "Rendez-vous proposé" ? reason : "Rendez-vous proposé");
      const added = proposeEvents(
        [
          {
            title,
            date,
            start: "",
            end: "",
            from: mail?.name ?? "",
            mailId: ref.mailId,
          },
        ],
        inboxIndex,
        summary?.period.label ?? "Résumé",
      );
      return added > 0 ? "added" : "existing";
    },
    [inboxIndex, proposeEvents, summary?.period.label],
  );

  const refreshAiSuggestions = useCallback(
    async (kind: AiRunKind) => {
      const config = prefs.aiTasks;
      const enabled =
        kind === "tasks"
          ? config.enabled && prefs.planningEnabled
          : config.enabled && config.events && prefs.calendarEnabled;
      const run = kind === "tasks" ? taskRun : eventRun;
      const running = kind === "tasks" ? taskRunning : eventRunning;
      if (!enabled) {
        run.current = null;
        return;
      }
      if (mode !== "api" || !hasDecisionLayer || !llmReady(prefs.llm) || running.current) return;
      const recent = recentMails(summaryInputs(aiMails), config.windowHours);
      if (recent.length === 0) return;
      const { kept } = filterMailsForLlm(
        recent,
        decisionIndex,
        prefs.decision.thresholds,
        kind,
        {
          trustedSenders: prefs.decision.trustedSenders,
          trustedDomains: prefs.decision.trustedDomains,
        },
      );
      const signature = `${config.windowHours}:${recent.map((mail) => mail.id).join(",")}:d${Object.keys(decisions).length}:k${kept.map((mail) => mail.id).join(",")}`;
      if (run.current === signature) return;
      if (kept.length > 0 && aiRunDone(kind, signature)) {
        run.current = signature;
        return;
      }
      running.current = true;
      try {
        const options = {
          hybrid: true,
          decisionReady: hasDecisionLayer,
          decisions: decisionIndex,
          thresholds: prefs.decision.thresholds,
          llmCache: decisionDb(),
        };
        if (kind === "tasks") {
          const proposed = await suggestTasks(
            { windowHours: config.windowHours },
            prefs.llm,
            recent,
            new Date(),
            undefined,
            teamContextFor(),
            options,
          );
          if (proposed === null) return;
          run.current = signature;
          if (kept.length > 0) markAiRun(kind, signature);
          if (proposed.length === 0) return;
          proposeTasks(proposed, inboxIndex, "Suggestion IA");
          return;
        }
        const proposed = await suggestEvents(
          { windowHours: config.windowHours },
          prefs.llm,
          recent,
          new Date(),
          undefined,
          teamContextFor(),
          options,
        );
        if (proposed === null) return;
        run.current = signature;
        if (kept.length > 0) markAiRun(kind, signature);
        if (proposed.length === 0) return;
        proposeEvents(proposed, inboxIndex, "Rendez-vous IA");
      } finally {
        running.current = false;
      }
    },
    [
      aiMails,
      decisionIndex,
      decisions,
      hasDecisionLayer,
      inboxIndex,
      mode,
      prefs.aiTasks,
      prefs.calendarEnabled,
      prefs.decision.thresholds,
      prefs.llm,
      prefs.planningEnabled,
      proposeEvents,
      proposeTasks,
      summaryInputs,
      teamContextFor,
    ],
  );
  const refreshTaskSuggestions = useCallback(
    () => refreshAiSuggestions("tasks"),
    [refreshAiSuggestions],
  );
  const refreshEventSuggestions = useCallback(
    () => refreshAiSuggestions("events"),
    [refreshAiSuggestions],
  );

  const refreshTaskSuggestionsRef = useRef(refreshTaskSuggestions);
  useEffect(() => {
    refreshTaskSuggestionsRef.current = refreshTaskSuggestions;
  }, [refreshTaskSuggestions]);

  const runAnalyse = useCallback(
    async (mail: Mail, force = false) => {
      if (analyseRunning.current) return;
      analyseRunning.current = true;
      const mailId = mail.id;
      analyseRun.current = mailId;
      setAnalyse({ mailId, status: "loading", result: null, error: null });
      const storage = summaryStorage();
      const llm = mode === "demo" ? EMPTY_LLM : prefs.llm;
      const decision = triageDecisionFor(mail, decisionIndex.byKey, decisionIndex.byMessageId);
      try {
        let body = mail.body.join("\n");
        const source = mail.source;
        if (!body.trim() && mode === "api" && source) {
          const message = await mailApi.message(source.accountId, source.folderPath, source.uid);
          body = messageToMail(message, folderRecords).body.join("\n");
        }
        const samples = mode === "demo" ? [] : await sentSamples(mail.account);
        const style = await styleProfile(llm, mail.account, samples, storage);
        const result = await analyseMail(
          llm,
          {
            mailId,
            from: mail.name,
            subject: mail.subject,
            body,
            conversation: threadConversation(undefined, mails, mail.threadId),
          },
          events,
          {
            team: teamContextFor(mail.account),
            style,
            force,
            storage,
            decision,
            thresholds: prefs.decision.thresholds,
          },
        );
        if (analyseRun.current !== mailId) return;
        if (result.source === "local" && llmReady(llm)) {
          setAnalyse({
            mailId,
            status: "error",
            result: null,
            error: "Le modèle n'a rien renvoyé d'exploitable.",
          });
          return;
        }
        setAnalyse({ mailId, status: "ready", result, error: null });
      } catch (error) {
        if (analyseRun.current !== mailId) return;
        setAnalyse({ mailId, status: "error", result: null, error: errorText(error) });
      } finally {
        analyseRunning.current = false;
      }
    },
    [decisionIndex, events, folderRecords, mails, mode, prefs.decision.thresholds, prefs.llm, teamContextFor],
  );

  /** Ajout explicite : le clic vaut validation, la tâche est créée directement dans l'état choisi. */
  const acceptAnalyseTask = useCallback(
    (task: AnalyseTask, state: TaskState): boolean => {
      if (readOnlyBlocked()) return false;
      const title = task.title.trim();
      if (!title) return false;
      const mailId = task.mailId ?? "";
      const duplicate = planning.tasks.some(
        (entry) => (entry.mailId ?? "") === mailId && normalize(entry.title) === normalize(title),
      );
      if (duplicate) {
        notify("Tâche déjà dans la planification");
        return false;
      }
      const mail = mailId ? inboxIndex.get(mailId) : undefined;
      const from = task.from || mail?.name || "";
      const day = ISO_DAY.test(task.due) ? task.due : "";
      const id = `t-${Date.now()}`;
      const envId =
        soleEnvironmentOfAccount(prefs.environments, mail?.account) ??
        (prefs.environments.enabled && activeEnvId !== ALL_ENVIRONMENTS ? activeEnvId : undefined);
      const created: Task = {
        id,
        title,
        meta: from ? `mail · ${from}` : "mail",
        state,
        due: day ? formatDueDate(day) : "sans échéance",
        dueTone: day ? dueToneFor(day) : "none",
        ...(day ? { dueDate: day } : {}),
        description: "Analyse IA",
        ...(mailId ? { mailId } : {}),
        ...(task.assignee ? { assignee: task.assignee } : {}),
        ...(envId ? { environment: envId } : {}),
      };
      setTasks((current) => sortTasks([created, ...current]));
      const matching = planning.suggestions.find(
        (entry) =>
          entry.kind !== "event" &&
          entry.mailId === mailId &&
          normalize(entry.proposal) === normalize(title),
      );
      if (matching) planning.dismissSuggestion(matching);
      notify("Tâche ajoutée à la planification", {
        label: "Annuler",
        run: () => setTasks((current) => current.filter((entry) => entry.id !== id)),
      });
      return true;
    },
    [activeEnvId, inboxIndex, notify, planning, prefs.environments, readOnlyBlocked, setTasks],
  );

  const acceptAnalyseEvent = useCallback(
    (event: SummaryEvent) => {
      const added = proposeEvents([event], inboxIndex, "Analyse IA", true);
      notify(added > 0 ? "Rendez-vous proposé dans l'agenda" : "Rendez-vous déjà proposé dans l'agenda");
    },
    [inboxIndex, notify, proposeEvents],
  );

  const closeAnalyse = useCallback(() => setAnalyse(null), []);

  const refreshEventSuggestionsRef = useRef(refreshEventSuggestions);
  useEffect(() => {
    refreshEventSuggestionsRef.current = refreshEventSuggestions;
  }, [refreshEventSuggestions]);

  useEffect(() => {
    if (mode !== "api" || phase !== "ready" || !isDecisionReady || isComposeWindow()) return;
    const pending = receptionMails
      .filter((mail) => {
        if (!mail.source) return false;
        const key = decisionMailKey(mail.source.accountId, mail.source.folderPath, mail.source.uid);
        if (autoTriagedKeys.current.has(key)) return false;
        return !triageDecisionFor(mail, decisionIndex.byKey, decisionIndex.byMessageId);
      })
      .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
      .slice(0, prefs.decision.recentMailCount);
    if (pending.length === 0) return;
    for (const mail of pending) {
      if (mail.source) {
        autoTriagedKeys.current.add(
          decisionMailKey(mail.source.accountId, mail.source.folderPath, mail.source.uid),
        );
      }
    }
    void triageMails(pending);
  }, [
    decisionIndex,
    prefs.decision.recentMailCount,
    receptionMails,
    isDecisionReady,
    mode,
    phase,
    triageMails,
  ]);

  // Description rapide : la phrase vient du LLM du front, une fois par mail.
  useEffect(() => {
    if (mode !== "api" || demoReadOnly || isComposeWindow()) return;
    if (prefs.mailPreviewStyle !== "phrase" || !llmReady(prefs.llm)) return;
    const batch: { key: string; mail: Mail; decision: MailDecision }[] = [];
    for (const mail of receptionMails) {
      if (batch.length >= LLM_DESCRIPTION_BATCH) break;
      if (!mail.source) continue;
      const key = decisionMailKey(mail.source.accountId, mail.source.folderPath, mail.source.uid);
      if (llmDescribedKeys.current.has(key)) continue;
      const decision = triageDecisionFor(mail, decisionIndex.byKey, decisionIndex.byMessageId);
      if (!decision || decision.description?.trim()) continue;
      batch.push({ key, mail, decision });
    }
    if (batch.length === 0) return;
    for (const entry of batch) llmDescribedKeys.current.add(entry.key);
    void (async () => {
      const phrases = await Promise.all(
        batch.map((entry) =>
          llmDescription(prefs.llm, {
            name: entry.mail.name,
            subject: entry.mail.subject,
            preview: entry.mail.preview,
          }),
        ),
      );
      for (const [index, phrase] of phrases.entries()) {
        if (!phrase) continue;
        const updated: MailDecision = { ...batch[index].decision, description: phrase };
        mergeDecisions([updated]);
        void decisionDb().putDecisions([updated]).catch(() => {});
        publishDecisionSync(updated);
        void mailApi.importDecisions([toApiDecision(updated)]).catch(() => {});
      }
    })();
  }, [
    decisionIndex,
    mergeDecisions,
    mode,
    prefs.mailPreviewStyle,
    prefs.llm,
    publishDecisionSync,
    receptionMails,
  ]);

  useEffect(() => {
    if (phase !== "ready" || isComposeWindow()) return;
    summaryRun.current = null;
    void refreshSummaryRef.current();
    const timer = window.setInterval(() => void refreshSummaryRef.current(), SUMMARY_TICK_MS);
    return () => window.clearInterval(timer);
  }, [account, mode, phase, prefs.summary]);

  useEffect(() => {
    if (phase !== "ready" || isComposeWindow()) return;
    void refreshSummaryRef.current();
  }, [decisions, hasDecisionLayer, receptionMails.length, phase]);

  useEffect(() => {
    taskRun.current = null;
    if (phase !== "ready" || isComposeWindow()) return;
    void refreshTaskSuggestionsRef.current();
    const timer = window.setInterval(() => void refreshTaskSuggestionsRef.current(), SUMMARY_TICK_MS);
    return () => window.clearInterval(timer);
  }, [mode, phase, prefs.aiTasks]);

  useEffect(() => {
    if (phase !== "ready" || isComposeWindow()) return;
    void refreshTaskSuggestionsRef.current();
  }, [decisions, hasDecisionLayer, receptionMails.length, phase]);

  useEffect(() => {
    eventRun.current = null;
    if (phase !== "ready" || isComposeWindow()) return;
    void refreshEventSuggestionsRef.current();
    const timer = window.setInterval(() => void refreshEventSuggestionsRef.current(), SUMMARY_TICK_MS);
    return () => window.clearInterval(timer);
  }, [mode, phase, prefs.aiTasks, prefs.calendarEnabled]);

  useEffect(() => {
    if (phase !== "ready" || isComposeWindow()) return;
    void refreshEventSuggestionsRef.current();
  }, [decisions, hasDecisionLayer, receptionMails.length, phase]);

  const openMailId = openMail?.id ?? null;
  const openMailThreadId = openMail?.threadId ?? null;
  const openMailAccount = openMail?.source?.accountId ?? null;
  const openMailFolderPath = openMail?.source?.folderPath ?? null;
  const openMailGeneration = openMail?.source?.uidValidity;
  useEffect(() => {
    setFullThread(null);
    if (mode !== "api" || !openMailId || !openMailThreadId || !openMailAccount) return;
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
  }, [dispatchUnreadChange, folderRecords, mode, openMailAccount, openMailFolderPath, openMailGeneration, openMailId, openMailThreadId, revision]);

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

  return <MailStoreContext.Provider value={value}>{children}</MailStoreContext.Provider>;
}

export function useMailStore() {
  const context = useContext(MailStoreContext);
  if (!context) throw new Error("useMailStore must be used inside <MailStoreProvider>");
  return context;
}
